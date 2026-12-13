use super::output::{Output, StreamReport};
use super::queue::OutputQueue;
use super::state::{CallError, ConnectError, ConnectionId, FailureReason, State};
use crate::v380::auth::frames::{
    AuthRejection, CredentialError, ReplyError, build_login_request, build_stream_login,
    build_stream_start, parse_login_reply, parse_stream_login,
};
use crate::v380::bytes::wipe;
use crate::v380::limits::{
    AUTH_REQUEST_LEN, AUTH_RESPONSE_LEN, CONNECT_TIMEOUT_MS, DEFAULT_STALL_TIMEOUT_MS,
    MAX_STALL_TIMEOUT_MS, MIN_STALL_TIMEOUT_MS, RESPONSE_TIMEOUT_MS, STREAM_LOGIN_IDLE_MS,
    STREAM_RESPONSE_LEN, STREAM_RESPONSE_MIN_LEN,
};
use crate::v380::stream::{Delivery, Demux, ReaderError};

const MAX_UNDECODABLE_VIDEO_FRAMES: u64 = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ConfigError {
    Credentials(CredentialError),
    InvalidAddress,
}

pub struct SessionConfig<'a> {
    pub ip: [u8; 4],
    pub port: u16,
    pub device_id: u32,
    pub username: &'a [u8],
    pub password: &'a [u8],
    pub random: [u8; 16],
    pub stall_timeout_ms: u32,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SessionStats {
    pub bytes_in: u64,
    pub video_frames: u64,
    pub key_frames: u64,
    pub audio_frames: u64,
    pub incomplete_frames: u64,
    pub rejected_frames: u64,
    pub dropped_before_key: u64,
    pub ignored_fragments: u64,
    pub skipped_bytes: u64,
    pub control_frames: u64,
    pub queue_overflows: u64,
}

pub struct Session {
    state: State,
    failure: Option<(FailureReason, i32)>,
    ip: [u8; 4],
    port: u16,
    device_id: u32,
    login_frame: Option<Box<[u8; AUTH_REQUEST_LEN]>>,
    ticket: u32,
    device_version: u8,
    stall_ms: f64,
    deadline: Option<f64>,
    now: f64,
    last_receive: f64,
    handshake: Vec<u8>,
    auth_requested: bool,
    stream_requested: bool,
    demux: Demux,
    queue: OutputQueue,
    bytes_in: u64,
}

fn valid_address(ip: [u8; 4], port: u16) -> bool {
    port != 0 && ip != [0; 4] && ip != [255; 4] && ip[0] < 224
}

fn failure_for_connect(error: ConnectError) -> FailureReason {
    match error {
        ConnectError::Timeout => FailureReason::ConnectTimeout,
        ConnectError::Refused => FailureReason::ConnectRefused,
        ConnectError::Unreachable => FailureReason::ConnectFailed,
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        self.terminate();
    }
}

impl Session {
    pub fn new(config: SessionConfig<'_>, now_ms: f64) -> Result<Self, ConfigError> {
        if !valid_address(config.ip, config.port) || !now_ms.is_finite() || now_ms < 0.0 {
            return Err(ConfigError::InvalidAddress);
        }
        let frame = build_login_request(
            config.device_id,
            config.username,
            config.password,
            &config.random,
        )
        .map_err(ConfigError::Credentials)?;
        let stall = match config.stall_timeout_ms {
            0 => DEFAULT_STALL_TIMEOUT_MS,
            value => value.clamp(MIN_STALL_TIMEOUT_MS, MAX_STALL_TIMEOUT_MS),
        };
        let mut session = Self {
            state: State::AuthConnecting,
            failure: None,
            ip: config.ip,
            port: config.port,
            device_id: config.device_id,
            login_frame: Some(Box::new(frame)),
            ticket: 0,
            device_version: 0,
            stall_ms: stall as f64,
            deadline: Some(now_ms + CONNECT_TIMEOUT_MS as f64),
            now: now_ms,
            last_receive: now_ms,
            handshake: Vec::with_capacity(STREAM_RESPONSE_LEN),
            auth_requested: true,
            stream_requested: false,
            demux: Demux::new(),
            queue: OutputQueue::new(),
            bytes_in: 0,
        };
        session.queue.push_control(Output::Open {
            conn: ConnectionId::Auth,
            ip: session.ip,
            port: session.port,
            timeout_ms: CONNECT_TIMEOUT_MS,
        });
        session.emit_state(None, 0);
        Ok(session)
    }

    pub fn state(&self) -> State {
        self.state
    }

    pub fn failure(&self) -> Option<(FailureReason, i32)> {
        self.failure
    }

    pub fn next_deadline(&self) -> Option<f64> {
        self.deadline
    }

    pub fn pending(&self) -> usize {
        self.queue.len()
    }

    pub fn peek(&self) -> Option<&Output> {
        self.queue.front()
    }

    pub fn poll(&mut self) -> Option<Output> {
        self.queue.pop()
    }

    pub fn stats(&self) -> SessionStats {
        let demux = self.demux.stats();
        SessionStats {
            bytes_in: self.bytes_in,
            video_frames: demux.video_frames,
            key_frames: demux.key_frames,
            audio_frames: demux.audio_frames,
            incomplete_frames: demux.incomplete_frames,
            rejected_frames: demux.rejected_frames,
            dropped_before_key: demux.dropped_before_key,
            ignored_fragments: demux.ignored_fragments,
            skipped_bytes: demux.reader.skipped_bytes,
            control_frames: demux.reader.control_frames,
            queue_overflows: self.queue.overflows(),
        }
    }

    pub fn connected(&mut self, conn: ConnectionId, now_ms: f64) -> Result<(), CallError> {
        let now = self.advance(now_ms)?;
        match (self.state, conn) {
            (State::AuthConnecting, ConnectionId::Auth) => {
                let mut frame = self.login_frame.take().ok_or(CallError::Stale)?;
                self.queue.push_control(Output::Send {
                    conn,
                    data: frame.to_vec(),
                });
                wipe(&mut frame[..]);
                self.enter(State::AuthAwaitingResponse, now + RESPONSE_TIMEOUT_MS as f64);
                Ok(())
            }
            (State::StreamConnecting, ConnectionId::Stream) => {
                self.queue.push_control(Output::Send {
                    conn,
                    data: build_stream_login(self.device_id, self.ticket).to_vec(),
                });
                self.handshake.clear();
                self.last_receive = now;
                self.enter(State::StreamAwaitingLogin, now + RESPONSE_TIMEOUT_MS as f64);
                Ok(())
            }
            _ => Err(CallError::Stale),
        }
    }

    pub fn connect_failed(
        &mut self,
        conn: ConnectionId,
        error: ConnectError,
        now_ms: f64,
    ) -> Result<(), CallError> {
        self.advance(now_ms)?;
        match (self.state, conn) {
            (State::AuthConnecting, ConnectionId::Auth) => {
                self.auth_requested = false;
                self.fail(failure_for_connect(error), error as i32);
                Ok(())
            }
            (State::StreamConnecting, ConnectionId::Stream) => {
                self.stream_requested = false;
                self.fail(failure_for_connect(error), error as i32);
                Ok(())
            }
            _ => Err(CallError::Stale),
        }
    }

    pub fn receive(
        &mut self,
        conn: ConnectionId,
        data: &[u8],
        now_ms: f64,
    ) -> Result<(), CallError> {
        let now = self.advance(now_ms)?;
        match (self.state, conn) {
            (State::AuthAwaitingResponse, ConnectionId::Auth) => {
                self.on_auth_bytes(data);
                Ok(())
            }
            (State::StreamAwaitingLogin, ConnectionId::Stream) => {
                self.last_receive = now;
                self.on_stream_login_bytes(data, now);
                Ok(())
            }
            (State::Streaming, ConnectionId::Stream) => {
                self.on_stream_bytes(data, now);
                Ok(())
            }
            _ => Err(CallError::Stale),
        }
    }

    pub fn closed(&mut self, conn: ConnectionId, now_ms: f64) -> Result<(), CallError> {
        self.advance(now_ms)?;
        let relevant = matches!(
            (self.state, conn),
            (State::AuthConnecting | State::AuthAwaitingResponse, ConnectionId::Auth)
                | (
                    State::StreamConnecting | State::StreamAwaitingLogin | State::Streaming,
                    ConnectionId::Stream
                )
        );
        if !relevant {
            return Err(CallError::Stale);
        }
        match conn {
            ConnectionId::Auth => self.auth_requested = false,
            ConnectionId::Stream => self.stream_requested = false,
        }
        self.fail(FailureReason::PeerClosed, 0);
        Ok(())
    }

    pub fn tick(&mut self, now_ms: f64) -> Result<(), CallError> {
        let now = self.advance(now_ms)?;
        if self.state == State::StreamAwaitingLogin
            && self.handshake.len() >= STREAM_RESPONSE_MIN_LEN
            && now - self.last_receive >= STREAM_LOGIN_IDLE_MS
        {
            self.finish_stream_login(now);
            return Ok(());
        }
        if let Some(deadline) = self.deadline {
            if now >= deadline {
                let reason = match self.state {
                    State::AuthConnecting | State::StreamConnecting => FailureReason::ConnectTimeout,
                    State::AuthAwaitingResponse => FailureReason::AuthTimeout,
                    State::StreamAwaitingLogin => FailureReason::StreamLoginTimeout,
                    State::Streaming => FailureReason::StreamStalled,
                    State::Failed | State::Closed => return Err(CallError::Stale),
                };
                self.fail(reason, 0);
            }
        }
        Ok(())
    }

    pub fn cancel(&mut self) {
        if self.state.is_terminal() {
            return;
        }
        self.close_connections();
        self.terminate();
        self.state = State::Closed;
        self.emit_state(None, 0);
    }

    fn advance(&mut self, now_ms: f64) -> Result<f64, CallError> {
        if !now_ms.is_finite() || now_ms < 0.0 {
            return Err(CallError::InvalidArgument);
        }
        if self.state.is_terminal() {
            return Err(CallError::Stale);
        }
        self.now = self.now.max(now_ms);
        Ok(self.now)
    }

    fn enter(&mut self, state: State, deadline: f64) {
        self.state = state;
        self.deadline = Some(deadline);
        self.emit_state(None, 0);
    }

    fn emit_state(&mut self, reason: Option<FailureReason>, detail: i32) {
        self.queue.push_control(Output::State { state: self.state, reason, detail });
    }

    fn close_connections(&mut self) {
        if self.auth_requested {
            self.auth_requested = false;
            self.queue.push_control(Output::Close { conn: ConnectionId::Auth });
        }
        if self.stream_requested {
            self.stream_requested = false;
            self.queue.push_control(Output::Close { conn: ConnectionId::Stream });
        }
    }

    fn terminate(&mut self) {
        self.deadline = None;
        if let Some(frame) = self.login_frame.as_mut() {
            wipe(&mut frame[..]);
        }
        self.login_frame = None;
        wipe(&mut self.handshake);
        self.handshake.clear();
        self.ticket = 0;
        self.demux.reset();
    }

    fn fail(&mut self, reason: FailureReason, detail: i32) {
        if self.state.is_terminal() {
            return;
        }
        self.close_connections();
        self.terminate();
        self.state = State::Failed;
        self.failure = Some((reason, detail));
        self.emit_state(Some(reason), detail);
    }

    fn on_auth_bytes(&mut self, data: &[u8]) {
        let room = AUTH_RESPONSE_LEN - self.handshake.len();
        self.handshake.extend_from_slice(&data[..data.len().min(room)]);
        if self.handshake.len() < AUTH_RESPONSE_LEN {
            return;
        }
        let parsed = parse_login_reply(&self.handshake);
        self.handshake.clear();
        match parsed {
            Err(ReplyError::UnexpectedCommand(command)) => {
                self.fail(FailureReason::Protocol, command as i32)
            }
            Err(ReplyError::Short) => self.fail(FailureReason::Protocol, -1),
            Ok(Err(AuthRejection::BadUsername)) => self.fail(FailureReason::InvalidUsername, 1011),
            Ok(Err(AuthRejection::BadPassword)) => self.fail(FailureReason::InvalidPassword, 1012),
            Ok(Err(AuthRejection::BadDeviceId)) => self.fail(FailureReason::InvalidDeviceId, 1018),
            Ok(Err(AuthRejection::Other(code))) => {
                self.fail(FailureReason::AuthRejected, code as i32)
            }
            Ok(Ok(ticket)) => {
                self.ticket = ticket.value;
                self.device_version = ticket.device_version;
                self.queue.push_control(Output::Close { conn: ConnectionId::Auth });
                self.auth_requested = false;
                self.queue.push_control(Output::Open {
                    conn: ConnectionId::Stream,
                    ip: self.ip,
                    port: self.port,
                    timeout_ms: CONNECT_TIMEOUT_MS,
                });
                self.stream_requested = true;
                let deadline = self.now + CONNECT_TIMEOUT_MS as f64;
                self.enter(State::StreamConnecting, deadline);
            }
        }
    }

    fn on_stream_login_bytes(&mut self, data: &[u8], now: f64) {
        let room = STREAM_RESPONSE_LEN - self.handshake.len();
        let take = data.len().min(room);
        self.handshake.extend_from_slice(&data[..take]);
        if self.handshake.len() < STREAM_RESPONSE_LEN {
            return;
        }
        self.finish_stream_login(now);
        if self.state == State::Streaming && take < data.len() {
            self.on_stream_bytes(&data[take..], now);
        }
    }

    fn finish_stream_login(&mut self, now: f64) {
        let parsed = parse_stream_login(&self.handshake);
        self.handshake.clear();
        match parsed {
            Err(ReplyError::UnexpectedCommand(command)) => {
                self.fail(FailureReason::Protocol, command as i32)
            }
            Err(ReplyError::Short) => self.fail(FailureReason::Protocol, -1),
            Ok(login) if login.result == -11 || login.result == -12 => {
                self.fail(FailureReason::StreamRejected, login.result)
            }
            Ok(login) => {
                self.queue.push_control(Output::Report(StreamReport {
                    device_version: self.device_version,
                    communication_version: login.communication_version,
                    login_result: login.result,
                    info: login.info,
                }));
                self.queue.push_control(Output::Send {
                    conn: ConnectionId::Stream,
                    data: build_stream_start().to_vec(),
                });
                self.demux.reset();
                self.enter(State::Streaming, now + self.stall_ms);
            }
        }
    }

    fn on_stream_bytes(&mut self, data: &[u8], now: f64) {
        self.bytes_in += data.len() as u64;
        self.deadline = Some(now + self.stall_ms);
        let queue = &mut self.queue;
        let result = self
            .demux
            .feed(data, now, &mut |delivery: Delivery| queue.push_media(delivery));
        if result == Err(ReaderError::Desync) {
            self.fail(FailureReason::Desync, 0);
            return;
        }
        let stats = self.demux.stats();
        if stats.rejected_video >= MAX_UNDECODABLE_VIDEO_FRAMES && stats.video_frames == 0 {
            self.fail(FailureReason::NoDecodableVideo, self.device_version as i32);
        }
    }
}
