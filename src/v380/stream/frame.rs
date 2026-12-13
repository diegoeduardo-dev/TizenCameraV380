use crate::v380::bytes::{read_u16, read_u32, read_u64};
use crate::v380::limits::INNER_HEADER_LEN;

pub const VIDEO_TYPES: [u8; 6] = [0x00, 0x01, 0x28, 0x29, 0x32, 0x33];
pub const KEY_TYPES: [u8; 3] = [0x00, 0x28, 0x32];
pub const AUDIO_TYPES: [u8; 2] = [0x16, 0x1A];

pub fn is_video_type(packet_type: u8) -> bool {
    VIDEO_TYPES.contains(&packet_type)
}

pub fn is_key_type(packet_type: u8) -> bool {
    KEY_TYPES.contains(&packet_type)
}

pub fn is_audio_type(packet_type: u8) -> bool {
    AUDIO_TYPES.contains(&packet_type)
}

#[derive(Debug, Clone, PartialEq)]
pub struct MediaFrame {
    pub packet_type: u8,
    pub key: bool,
    pub frame_id: u32,
    pub frame_kind: u16,
    pub frame_rate: u16,
    pub timestamp: u64,
    pub arrival_ms: f64,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InnerHeader {
    pub frame_id: u32,
    pub frame_kind: u16,
    pub frame_rate: u16,
    pub timestamp: u64,
}

pub fn parse_inner_header(frame: &[u8]) -> Option<InnerHeader> {
    if frame.len() < INNER_HEADER_LEN {
        return None;
    }
    Some(InnerHeader {
        frame_id: read_u32(frame, 0)?,
        frame_kind: read_u16(frame, 4)?,
        frame_rate: read_u16(frame, 6)?,
        timestamp: read_u64(frame, 8)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_packet_types() {
        for packet_type in [0x00, 0x01, 0x28, 0x29, 0x32, 0x33] {
            assert!(is_video_type(packet_type));
            assert!(!is_audio_type(packet_type));
        }
        for packet_type in [0x16, 0x1A] {
            assert!(is_audio_type(packet_type));
            assert!(!is_video_type(packet_type));
        }
        assert!(is_key_type(0x00) && is_key_type(0x28) && is_key_type(0x32));
        assert!(!is_key_type(0x01) && !is_key_type(0x29) && !is_key_type(0x33));
        assert!(!is_video_type(0x7F) && !is_audio_type(0x7F));
    }

    #[test]
    fn parses_the_inner_header_fields() {
        let mut frame = vec![0u8; 20];
        frame[0..4].copy_from_slice(&7u32.to_le_bytes());
        frame[4..6].copy_from_slice(&3u16.to_le_bytes());
        frame[6..8].copy_from_slice(&25u16.to_le_bytes());
        frame[8..16].copy_from_slice(&123_456_789_012u64.to_le_bytes());
        let header = parse_inner_header(&frame).unwrap();
        assert_eq!(header.frame_id, 7);
        assert_eq!(header.frame_kind, 3);
        assert_eq!(header.frame_rate, 25);
        assert_eq!(header.timestamp, 123_456_789_012);
        assert_eq!(parse_inner_header(&frame[..15]), None);
    }
}
