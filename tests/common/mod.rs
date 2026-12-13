#![allow(dead_code)]

use tizen_camera_v380::v380::session::{
    ConnectionId, FailureReason, Output, Session, SessionConfig, State, StreamReport,
};
use tizen_camera_v380::v380::stream::MediaFrame;

pub const DEVICE_ID: u32 = 1_234_567_890;
pub const USERNAME: &[u8] = b"owner";
pub const PASSWORD: &[u8] = b"synthetic-secret";
pub const IP: [u8; 4] = [192, 0, 2, 10];
pub const TICKET: u32 = 0xA1B2_C3D4;

pub fn config() -> SessionConfig<'static> {
    SessionConfig {
        ip: IP,
        port: 8800,
        device_id: DEVICE_ID,
        username: USERNAME,
        password: PASSWORD,
        random: core::array::from_fn(|index| (index * 7 + 3) as u8),
        stall_timeout_ms: 0,
    }
}

pub fn put_u32(buffer: &mut [u8], offset: usize, value: u32) {
    buffer[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
}

pub fn put_u16(buffer: &mut [u8], offset: usize, value: u16) {
    buffer[offset..offset + 2].copy_from_slice(&value.to_le_bytes());
}

pub fn auth_reply(result: u32) -> Vec<u8> {
    let mut reply = vec![0u8; 256];
    put_u32(&mut reply, 0, 1168);
    put_u32(&mut reply, 4, result);
    reply[12] = 31;
    put_u32(&mut reply, 13, TICKET);
    reply
}

pub fn stream_reply(result: i32) -> Vec<u8> {
    let mut reply = vec![0u8; 412];
    put_u32(&mut reply, 0, 401);
    put_u32(&mut reply, 4, result as u32);
    put_u16(&mut reply, 8, 21);
    put_u32(&mut reply, 10, 960);
    put_u32(&mut reply, 14, 960);
    put_u32(&mut reply, 18, 1400);
    reply[22] = 8;
    reply[23] = 16;
    reply[24] = 1;
    reply
}

pub fn fragment(packet_type: u8, total: u16, index: u16, payload: &[u8]) -> Vec<u8> {
    let mut bytes = vec![0x7F, packet_type, 0];
    bytes.extend_from_slice(&total.to_le_bytes());
    bytes.extend_from_slice(&index.to_le_bytes());
    bytes.extend_from_slice(&(payload.len() as u16).to_le_bytes());
    bytes.extend_from_slice(&[0, 0, 0]);
    bytes.extend_from_slice(payload);
    bytes
}

pub fn inner(frame_id: u32, kind: u16, rate: u16, timestamp: u64, body: &[u8]) -> Vec<u8> {
    let mut data = Vec::new();
    data.extend_from_slice(&frame_id.to_le_bytes());
    data.extend_from_slice(&kind.to_le_bytes());
    data.extend_from_slice(&rate.to_le_bytes());
    data.extend_from_slice(&timestamp.to_le_bytes());
    data.extend_from_slice(body);
    data
}

pub fn packets(packet_type: u8, frame: &[u8], piece: usize) -> Vec<u8> {
    let parts: Vec<&[u8]> = frame.chunks(piece).collect();
    let total = parts.len() as u16;
    let mut bytes = Vec::new();
    for (index, part) in parts.iter().enumerate() {
        bytes.extend(fragment(packet_type, total, index as u16, part));
    }
    bytes
}

pub fn key_body(fill: u8, len: usize) -> Vec<u8> {
    let mut body = vec![0, 0, 0, 1, 0x65];
    body.extend(std::iter::repeat_n(fill, len));
    body
}

pub fn delta_body(fill: u8, len: usize) -> Vec<u8> {
    let mut body = vec![0, 0, 0, 1, 0x41];
    body.extend(std::iter::repeat_n(fill, len));
    body
}

pub struct Script {
    pub bytes: Vec<u8>,
    pub video: Vec<(u32, bool, Vec<u8>)>,
    pub audio: Vec<(u32, Vec<u8>)>,
}

pub fn script() -> Script {
    let mut bytes = Vec::new();
    let mut video = Vec::new();
    let mut audio = Vec::new();
    let key = key_body(3, 90);
    bytes.extend(packets(0x32, &inner(1, 0, 25, 1000, &key), 31));
    video.push((1, true, key));
    let samples: Vec<u8> = (0..70u8).collect();
    bytes.extend(packets(0x16, &inner(2, 1, 8, 1001, &samples), 23));
    audio.push((2, samples));
    for index in 0..3u32 {
        let delta = delta_body(index as u8 + 5, 40 + index as usize);
        bytes.extend(packets(0x33, &inner(10 + index, 0, 25, 2000 + index as u64, &delta), 17));
        video.push((10 + index, false, delta));
    }
    Script { bytes, video, audio }
}

#[derive(Default)]
pub struct Recorder {
    pub opened: Vec<ConnectionId>,
    pub sent: Vec<(ConnectionId, Vec<u8>)>,
    pub closed: Vec<ConnectionId>,
    pub states: Vec<(State, Option<FailureReason>, i32)>,
    pub reports: Vec<StreamReport>,
    pub video: Vec<MediaFrame>,
    pub audio: Vec<MediaFrame>,
}

impl Recorder {
    pub fn drain(&mut self, session: &mut Session) {
        while let Some(output) = session.poll() {
            match output {
                Output::Open { conn, .. } => self.opened.push(conn),
                Output::Send { conn, data } => self.sent.push((conn, data)),
                Output::Close { conn } => self.closed.push(conn),
                Output::State { state, reason, detail } => self.states.push((state, reason, detail)),
                Output::Report(report) => self.reports.push(report),
                Output::Video(frame) => self.video.push(frame),
                Output::Audio(frame) => self.audio.push(frame),
            }
        }
    }

    pub fn last_state(&self) -> State {
        self.states.last().expect("a state").0
    }
}

pub fn chunked(session: &mut Session, conn: ConnectionId, data: &[u8], size: usize, now: f64, recorder: &mut Recorder) {
    for chunk in data.chunks(size.max(1)) {
        let _ = session.receive(conn, chunk, now);
        recorder.drain(session);
    }
}

pub fn streaming_session() -> (Session, Recorder) {
    let mut recorder = Recorder::default();
    let mut session = Session::new(config(), 0.0).unwrap();
    recorder.drain(&mut session);
    session.connected(ConnectionId::Auth, 1.0).unwrap();
    recorder.drain(&mut session);
    session.receive(ConnectionId::Auth, &auth_reply(1001), 2.0).unwrap();
    recorder.drain(&mut session);
    session.connected(ConnectionId::Stream, 3.0).unwrap();
    recorder.drain(&mut session);
    session.receive(ConnectionId::Stream, &stream_reply(402), 4.0).unwrap();
    recorder.drain(&mut session);
    assert_eq!(session.state(), State::Streaming);
    (session, recorder)
}
