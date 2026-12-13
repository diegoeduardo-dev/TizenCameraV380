#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum State {
    AuthConnecting = 1,
    AuthAwaitingResponse = 2,
    StreamConnecting = 3,
    StreamAwaitingLogin = 4,
    Streaming = 5,
    Failed = 6,
    Closed = 7,
}

impl State {
    pub fn is_terminal(self) -> bool {
        matches!(self, State::Failed | State::Closed)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum FailureReason {
    ConnectTimeout = 1,
    ConnectRefused = 2,
    ConnectFailed = 3,
    AuthTimeout = 4,
    InvalidUsername = 5,
    InvalidPassword = 6,
    InvalidDeviceId = 7,
    AuthRejected = 8,
    Protocol = 9,
    StreamLoginTimeout = 10,
    StreamRejected = 11,
    StreamStalled = 12,
    PeerClosed = 13,
    Desync = 14,
    NoDecodableVideo = 15,
}

impl FailureReason {
    pub fn is_credential_error(self) -> bool {
        matches!(
            self,
            FailureReason::InvalidUsername
                | FailureReason::InvalidPassword
                | FailureReason::InvalidDeviceId
        )
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum ConnectionId {
    Auth = 1,
    Stream = 2,
}

impl ConnectionId {
    pub fn from_code(code: u32) -> Option<Self> {
        match code {
            1 => Some(Self::Auth),
            2 => Some(Self::Stream),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum ConnectError {
    Timeout = 1,
    Refused = 2,
    Unreachable = 3,
}

impl ConnectError {
    pub fn from_code(code: u32) -> Self {
        match code {
            1 => Self::Timeout,
            2 => Self::Refused,
            _ => Self::Unreachable,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CallError {
    Stale,
    InvalidArgument,
}
