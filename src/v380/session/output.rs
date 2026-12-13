use super::state::{ConnectionId, FailureReason, State};
use crate::v380::auth::frames::StreamInfo;
use crate::v380::bytes::wipe;
use crate::v380::stream::MediaFrame;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StreamReport {
    pub device_version: u8,
    pub communication_version: Option<u16>,
    pub login_result: i32,
    pub info: Option<StreamInfo>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Output {
    Open { conn: ConnectionId, ip: [u8; 4], port: u16, timeout_ms: u32 },
    Send { conn: ConnectionId, data: Vec<u8> },
    Close { conn: ConnectionId },
    State { state: State, reason: Option<FailureReason>, detail: i32 },
    Report(StreamReport),
    Video(MediaFrame),
    Audio(MediaFrame),
}

impl Output {
    pub fn is_media(&self) -> bool {
        matches!(self, Output::Video(_) | Output::Audio(_))
    }

    pub fn media_len(&self) -> usize {
        match self {
            Output::Video(frame) | Output::Audio(frame) => frame.data.len(),
            _ => 0,
        }
    }

    pub fn wipe(&mut self) {
        if let Output::Send { data, .. } = self {
            wipe(data);
        }
    }
}
