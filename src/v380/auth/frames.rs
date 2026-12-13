use super::password::{ENCODED_PASSWORD_LEN, encode_password};
use crate::v380::bytes::{read_u16, read_u32, write_u16, write_u32};
use crate::v380::limits::{
    AUTH_REQUEST_LEN, AUTH_RESPONSE_LEN, MAX_PASSWORD_LEN, MAX_USERNAME_LEN, STREAM_REQUEST_LEN,
    STREAM_RESPONSE_MIN_LEN,
};

pub const LOGIN_COMMAND: u32 = 1167;
pub const LOGIN_REPLY: u32 = 1168;
pub const STREAM_LOGIN_COMMAND: u32 = 301;
pub const STREAM_LOGIN_REPLY: u32 = 401;
pub const STREAM_START_COMMAND: u32 = 303;

pub const RESULT_OK: u32 = 1001;
pub const RESULT_BAD_USERNAME: u32 = 1011;
pub const RESULT_BAD_PASSWORD: u32 = 1012;
pub const RESULT_BAD_DEVICE_ID: u32 = 1018;

const USERNAME_OFFSET: usize = 49;
const PASSWORD_OFFSET: usize = 81;
const STREAM_QUALITY_HD: u32 = 1;
const STREAM_REQUESTED_FPS: u16 = 20;
const STREAM_AUDIO_FLAG: u32 = 4097;
const STREAM_START_MODE: u16 = 0x3001;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CredentialError {
    UsernameTooLong,
    PasswordTooLong,
    InvalidCharacter,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuthRejection {
    BadUsername,
    BadPassword,
    BadDeviceId,
    Other(u32),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReplyError {
    Short,
    UnexpectedCommand(u32),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Ticket {
    pub value: u32,
    pub device_version: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StreamInfo {
    pub width: u32,
    pub height: u32,
    pub max_packet: u32,
    pub audio_frequency: u8,
    pub audio_bits: u8,
    pub audio_channels: u8,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StreamLogin {
    pub result: i32,
    pub communication_version: Option<u16>,
    pub info: Option<StreamInfo>,
}

fn valid_text(value: &[u8]) -> bool {
    value.iter().all(|byte| (0x01..0x80).contains(byte))
}

pub fn build_login_request(
    device_id: u32,
    username: &[u8],
    password: &[u8],
    random: &[u8; 16],
) -> Result<[u8; AUTH_REQUEST_LEN], CredentialError> {
    if username.len() > MAX_USERNAME_LEN {
        return Err(CredentialError::UsernameTooLong);
    }
    if password.len() > MAX_PASSWORD_LEN {
        return Err(CredentialError::PasswordTooLong);
    }
    if !valid_text(username) || !valid_text(password) {
        return Err(CredentialError::InvalidCharacter);
    }
    let encoded = encode_password(password, random).ok_or(CredentialError::PasswordTooLong)?;
    let mut frame = [0u8; AUTH_REQUEST_LEN];
    write_u32(&mut frame, 0, LOGIN_COMMAND);
    write_u32(&mut frame, 4, 120);
    frame[8] = 31;
    write_u32(&mut frame, 9, 1);
    write_u32(&mut frame, 13, device_id);
    frame[USERNAME_OFFSET..USERNAME_OFFSET + username.len()].copy_from_slice(username);
    frame[PASSWORD_OFFSET..PASSWORD_OFFSET + ENCODED_PASSWORD_LEN].copy_from_slice(&encoded);
    Ok(frame)
}

pub fn parse_login_reply(reply: &[u8]) -> Result<Result<Ticket, AuthRejection>, ReplyError> {
    if reply.len() < AUTH_RESPONSE_LEN {
        return Err(ReplyError::Short);
    }
    let command = read_u32(reply, 0).ok_or(ReplyError::Short)?;
    if command != LOGIN_REPLY {
        return Err(ReplyError::UnexpectedCommand(command));
    }
    let result = read_u32(reply, 4).ok_or(ReplyError::Short)?;
    match result {
        RESULT_OK => Ok(Ok(Ticket {
            device_version: reply[12],
            value: read_u32(reply, 13).ok_or(ReplyError::Short)?,
        })),
        RESULT_BAD_USERNAME => Ok(Err(AuthRejection::BadUsername)),
        RESULT_BAD_PASSWORD => Ok(Err(AuthRejection::BadPassword)),
        RESULT_BAD_DEVICE_ID => Ok(Err(AuthRejection::BadDeviceId)),
        other => Ok(Err(AuthRejection::Other(other))),
    }
}

pub fn build_stream_login(device_id: u32, ticket: u32) -> [u8; STREAM_REQUEST_LEN] {
    let mut frame = [0u8; STREAM_REQUEST_LEN];
    write_u32(&mut frame, 0, STREAM_LOGIN_COMMAND);
    write_u32(&mut frame, 4, device_id);
    write_u32(&mut frame, 8, 0);
    write_u16(&mut frame, 12, STREAM_REQUESTED_FPS);
    write_u32(&mut frame, 14, ticket);
    write_u32(&mut frame, 22, STREAM_AUDIO_FLAG);
    write_u32(&mut frame, 26, STREAM_QUALITY_HD);
    frame[30] = 1;
    frame[31] = 1;
    frame[32] = 1;
    frame
}

pub fn build_stream_start() -> [u8; STREAM_REQUEST_LEN] {
    let mut frame = [0u8; STREAM_REQUEST_LEN];
    write_u32(&mut frame, 0, STREAM_START_COMMAND);
    write_u16(&mut frame, 4, STREAM_START_MODE);
    frame
}

pub fn parse_stream_login(reply: &[u8]) -> Result<StreamLogin, ReplyError> {
    if reply.len() < STREAM_RESPONSE_MIN_LEN {
        return Err(ReplyError::Short);
    }
    let command = read_u32(reply, 0).ok_or(ReplyError::Short)?;
    if command != STREAM_LOGIN_REPLY {
        return Err(ReplyError::UnexpectedCommand(command));
    }
    let result = read_u32(reply, 4).ok_or(ReplyError::Short)? as i32;
    let communication_version = if reply.len() >= 18 { read_u16(reply, 8) } else { None };
    let info = if reply.len() >= 25 {
        let width = read_u32(reply, 10).unwrap_or(0);
        let height = read_u32(reply, 14).unwrap_or(0);
        let plausible = (1..=8192).contains(&width) && (1..=8192).contains(&height);
        plausible.then(|| StreamInfo {
            width,
            height,
            max_packet: read_u32(reply, 18).unwrap_or(0),
            audio_frequency: reply[22],
            audio_bits: reply[23],
            audio_channels: reply[24],
        })
    } else {
        None
    };
    Ok(StreamLogin { result, communication_version, info })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply_with(command: u32, result: u32) -> Vec<u8> {
        let mut reply = vec![0u8; AUTH_RESPONSE_LEN];
        write_u32(&mut reply, 0, command);
        write_u32(&mut reply, 4, result);
        reply[12] = 31;
        write_u32(&mut reply, 13, 0xA1B2C3D4);
        reply
    }

    #[test]
    fn login_request_layout_matches_the_beta_offsets() {
        let random = [4u8; 16];
        let frame = build_login_request(1_234_567_890, b"owner", b"secret", &random).unwrap();
        assert_eq!(frame.len(), 520);
        assert_eq!(read_u32(&frame, 0), Some(1167));
        assert_eq!(read_u32(&frame, 4), Some(120));
        assert_eq!(frame[8], 31);
        assert_eq!(read_u32(&frame, 9), Some(1));
        assert_eq!(read_u32(&frame, 13), Some(1_234_567_890));
        assert_eq!(&frame[49..54], b"owner");
        assert!(frame[54..81].iter().all(|byte| *byte == 0));
        assert_eq!(&frame[81..97], &super::super::password::session_key(&random));
        assert!(frame[145..].iter().all(|byte| *byte == 0));
        assert!(frame[17..49].iter().all(|byte| *byte == 0));
    }

    #[test]
    fn login_request_rejects_bad_credentials_instead_of_truncating() {
        let random = [0u8; 16];
        assert_eq!(
            build_login_request(1, &[b'u'; 33], b"p", &random),
            Err(CredentialError::UsernameTooLong)
        );
        assert_eq!(
            build_login_request(1, b"u", &[b'p'; 49], &random),
            Err(CredentialError::PasswordTooLong)
        );
        assert_eq!(
            build_login_request(1, b"u\0", b"p", &random),
            Err(CredentialError::InvalidCharacter)
        );
        assert_eq!(
            build_login_request(1, b"u", "pä".as_bytes(), &random),
            Err(CredentialError::InvalidCharacter)
        );
    }

    #[test]
    fn maximum_length_credentials_fit_the_frame() {
        let frame = build_login_request(1, &[b'u'; 32], &[b'p'; 48], &[1u8; 16]).unwrap();
        assert_eq!(&frame[49..81], &[b'u'; 32]);
    }

    #[test]
    fn login_reply_success_yields_ticket_and_version() {
        let parsed = parse_login_reply(&reply_with(1168, 1001)).unwrap().unwrap();
        assert_eq!(parsed, Ticket { value: 0xA1B2C3D4, device_version: 31 });
    }

    #[test]
    fn login_reply_maps_rejections() {
        let reject = |code| parse_login_reply(&reply_with(1168, code)).unwrap().unwrap_err();
        assert_eq!(reject(1011), AuthRejection::BadUsername);
        assert_eq!(reject(1012), AuthRejection::BadPassword);
        assert_eq!(reject(1018), AuthRejection::BadDeviceId);
        assert_eq!(reject(1002), AuthRejection::Other(1002));
    }

    #[test]
    fn login_reply_rejects_short_and_wrong_command() {
        assert_eq!(parse_login_reply(&[0u8; 255]), Err(ReplyError::Short));
        assert_eq!(
            parse_login_reply(&reply_with(1169, 1001)),
            Err(ReplyError::UnexpectedCommand(1169))
        );
    }

    #[test]
    fn stream_login_layout_matches_the_beta_offsets() {
        let frame = build_stream_login(77, 0xCAFEBABE);
        assert_eq!(frame.len(), 256);
        assert_eq!(read_u32(&frame, 0), Some(301));
        assert_eq!(read_u32(&frame, 4), Some(77));
        assert_eq!(read_u32(&frame, 8), Some(0));
        assert_eq!(read_u16(&frame, 12), Some(20));
        assert_eq!(read_u32(&frame, 14), Some(0xCAFEBABE));
        assert_eq!(read_u32(&frame, 22), Some(4097));
        assert_eq!(read_u32(&frame, 26), Some(1));
        assert_eq!(&frame[30..33], &[1, 1, 1]);
        assert_eq!(frame[33], 0);
    }

    #[test]
    fn stream_start_layout_matches_the_beta_offsets() {
        let frame = build_stream_start();
        assert_eq!(read_u32(&frame, 0), Some(303));
        assert_eq!(read_u16(&frame, 4), Some(0x3001));
        assert!(frame[6..].iter().all(|byte| *byte == 0));
    }

    #[test]
    fn stream_login_reply_parses_result_and_optional_metadata() {
        let mut reply = vec![0u8; 412];
        write_u32(&mut reply, 0, 401);
        write_u32(&mut reply, 4, 402);
        write_u16(&mut reply, 8, 21);
        write_u32(&mut reply, 10, 960);
        write_u32(&mut reply, 14, 960);
        write_u32(&mut reply, 18, 1400);
        reply[22] = 8;
        reply[23] = 16;
        reply[24] = 1;
        let parsed = parse_stream_login(&reply).unwrap();
        assert_eq!(parsed.result, 402);
        assert_eq!(parsed.communication_version, Some(21));
        let info = parsed.info.unwrap();
        assert_eq!((info.width, info.height, info.max_packet), (960, 960, 1400));
        assert_eq!((info.audio_frequency, info.audio_bits, info.audio_channels), (8, 16, 1));
    }

    #[test]
    fn stream_login_reply_tolerates_short_and_implausible_metadata() {
        let mut reply = vec![0u8; 12];
        write_u32(&mut reply, 0, 401);
        write_u32(&mut reply, 4, (-11i32) as u32);
        let parsed = parse_stream_login(&reply).unwrap();
        assert_eq!(parsed.result, -11);
        assert_eq!(parsed.communication_version, None);
        assert_eq!(parsed.info, None);

        let mut wide = vec![0u8; 412];
        write_u32(&mut wide, 0, 401);
        write_u32(&mut wide, 10, 100_000);
        write_u32(&mut wide, 14, 100_000);
        assert_eq!(parse_stream_login(&wide).unwrap().info, None);
    }

    #[test]
    fn stream_login_reply_rejects_short_and_wrong_command() {
        assert_eq!(parse_stream_login(&[0u8; 7]), Err(ReplyError::Short));
        assert_eq!(
            parse_stream_login(&[0u8; 8]),
            Err(ReplyError::UnexpectedCommand(0))
        );
    }
}
