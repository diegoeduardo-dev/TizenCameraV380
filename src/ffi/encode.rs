use crate::v380::discovery::Candidate;
use crate::v380::session::Output;

pub const TAG_OPEN: u8 = 1;
pub const TAG_SEND: u8 = 2;
pub const TAG_CLOSE: u8 = 3;
pub const TAG_STATE: u8 = 4;
pub const TAG_REPORT: u8 = 5;
pub const TAG_VIDEO: u8 = 6;
pub const TAG_AUDIO: u8 = 7;

pub const ITEM_HEADER_LEN: usize = 5;
pub const MEDIA_META_LEN: usize = 26;
pub const REPORT_BODY_LEN: usize = 23;
pub const CANDIDATE_FIXED_LEN: usize = 23;
pub const CANDIDATE_VERSION: u8 = 1;

fn body_len(output: &Output) -> usize {
    match output {
        Output::Open { .. } => 11,
        Output::Send { data, .. } => 1 + data.len(),
        Output::Close { .. } => 1,
        Output::State { .. } => 6,
        Output::Report(_) => REPORT_BODY_LEN,
        Output::Video(frame) | Output::Audio(frame) => MEDIA_META_LEN + frame.data.len(),
    }
}

pub fn encoded_len(output: &Output) -> usize {
    ITEM_HEADER_LEN + body_len(output)
}

fn tag_of(output: &Output) -> u8 {
    match output {
        Output::Open { .. } => TAG_OPEN,
        Output::Send { .. } => TAG_SEND,
        Output::Close { .. } => TAG_CLOSE,
        Output::State { .. } => TAG_STATE,
        Output::Report(_) => TAG_REPORT,
        Output::Video(_) => TAG_VIDEO,
        Output::Audio(_) => TAG_AUDIO,
    }
}

pub fn encode_output(output: &Output, out: &mut [u8]) -> Option<usize> {
    let total = encoded_len(output);
    if out.len() < total {
        return None;
    }
    out[0] = tag_of(output);
    out[1..5].copy_from_slice(&(body_len(output) as u32).to_le_bytes());
    let payload = &mut out[ITEM_HEADER_LEN..total];
    match output {
        Output::Open { conn, ip, port, timeout_ms } => {
            payload[0] = *conn as u8;
            payload[1..5].copy_from_slice(ip);
            payload[5..7].copy_from_slice(&port.to_le_bytes());
            payload[7..11].copy_from_slice(&timeout_ms.to_le_bytes());
        }
        Output::Send { conn, data } => {
            payload[0] = *conn as u8;
            payload[1..].copy_from_slice(data);
        }
        Output::Close { conn } => {
            payload[0] = *conn as u8;
        }
        Output::State { state, reason, detail } => {
            payload[0] = *state as u8;
            payload[1] = reason.map_or(0, |value| value as u8);
            payload[2..6].copy_from_slice(&detail.to_le_bytes());
        }
        Output::Report(report) => {
            payload.fill(0);
            payload[0] = report.device_version;
            payload[1] = report.communication_version.is_some() as u8
                | ((report.info.is_some() as u8) << 1);
            payload[2..4].copy_from_slice(&report.communication_version.unwrap_or(0).to_le_bytes());
            payload[4..8].copy_from_slice(&report.login_result.to_le_bytes());
            if let Some(info) = report.info {
                payload[8..12].copy_from_slice(&info.width.to_le_bytes());
                payload[12..16].copy_from_slice(&info.height.to_le_bytes());
                payload[16..20].copy_from_slice(&info.max_packet.to_le_bytes());
                payload[20] = info.audio_frequency;
                payload[21] = info.audio_bits;
                payload[22] = info.audio_channels;
            }
        }
        Output::Video(frame) | Output::Audio(frame) => {
            payload[0] = frame.packet_type;
            payload[1] = frame.key as u8;
            payload[2..6].copy_from_slice(&frame.frame_id.to_le_bytes());
            payload[6..8].copy_from_slice(&frame.frame_kind.to_le_bytes());
            payload[8..10].copy_from_slice(&frame.frame_rate.to_le_bytes());
            payload[10..18].copy_from_slice(&frame.timestamp.to_le_bytes());
            payload[18..26].copy_from_slice(&frame.arrival_ms.to_le_bytes());
            payload[MEDIA_META_LEN..].copy_from_slice(&frame.data);
        }
    }
    Some(total)
}

pub fn candidate_len(candidate: &Candidate) -> usize {
    CANDIDATE_FIXED_LEN
        + [&candidate.onvif_id, &candidate.onvif_xaddr, &candidate.name, &candidate.hardware]
            .iter()
            .filter_map(|text| text.as_ref())
            .map(|text| 1 + text.len())
            .sum::<usize>()
}

pub fn encode_candidate(candidate: &Candidate, out: &mut [u8]) -> Option<usize> {
    let total = candidate_len(candidate);
    if out.len() < total {
        return None;
    }
    let strings = [&candidate.onvif_id, &candidate.onvif_xaddr, &candidate.name, &candidate.hardware];
    if strings.iter().any(|text| text.as_ref().is_some_and(|value| value.len() > 255)) {
        return None;
    }
    out[..CANDIDATE_FIXED_LEN].fill(0);
    out[0] = CANDIDATE_VERSION;
    out[1] = candidate.protocol as u8;
    let mut flags = 0u8;
    flags |= candidate.device_id.is_some() as u8;
    flags |= (candidate.mac.is_some() as u8) << 1;
    flags |= (candidate.advertised_ip.is_some() as u8) << 2;
    for (index, text) in strings.iter().enumerate() {
        flags |= (text.is_some() as u8) << (3 + index);
    }
    out[2] = flags;
    out[3..7].copy_from_slice(&candidate.source.ip);
    out[7..9].copy_from_slice(&candidate.source.port.to_le_bytes());
    out[9..13].copy_from_slice(&candidate.device_id.unwrap_or(0).to_le_bytes());
    out[13..19].copy_from_slice(&candidate.mac.unwrap_or([0; 6]));
    out[19..23].copy_from_slice(&candidate.advertised_ip.unwrap_or([0; 4]));
    let mut position = CANDIDATE_FIXED_LEN;
    for text in strings.iter().filter_map(|text| text.as_ref()) {
        out[position] = text.len() as u8;
        out[position + 1..position + 1 + text.len()].copy_from_slice(text.as_bytes());
        position += 1 + text.len();
    }
    Some(total)
}
