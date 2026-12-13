use super::memory::{fixed, input, output};
use super::registry::{Object, insert, remove, with};
use super::{
    ERR_BUFFER_TOO_SMALL, ERR_INVALID_ADDRESS, ERR_INVALID_ARGUMENT, ERR_INVALID_CHARACTER,
    ERR_INVALID_HANDLE, ERR_PASSWORD_TOO_LONG, ERR_STALE, ERR_USERNAME_TOO_LONG, OK, encode_output,
    encoded_len,
};
use crate::v380::auth::frames::CredentialError;
use crate::v380::session::{
    CallError, ConfigError, ConnectError, ConnectionId, Session, SessionConfig,
};

pub const STATS_FIELDS: usize = 11;
pub const STATS_LEN: i32 = (STATS_FIELDS * 4) as i32;

fn with_session<R>(handle: i32, action: impl FnOnce(&mut Session) -> R) -> Result<R, i32> {
    with(handle, |object| match object {
        Object::Session(session) => Ok(action(session)),
        _ => Err(ERR_INVALID_HANDLE),
    })?
}

fn call_code(result: Result<(), CallError>) -> i32 {
    match result {
        Ok(()) => OK,
        Err(CallError::Stale) => ERR_STALE,
        Err(CallError::InvalidArgument) => ERR_INVALID_ARGUMENT,
    }
}

fn flatten(result: Result<Result<(), CallError>, i32>) -> i32 {
    match result {
        Ok(inner) => call_code(inner),
        Err(code) => code,
    }
}

fn saturate(value: u64) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn v380_session_new(
    ip: *const u8,
    port: u32,
    device_id: u32,
    username: *const u8,
    username_len: u32,
    password: *const u8,
    password_len: u32,
    random: *const u8,
    stall_timeout_ms: u32,
    now_ms: f64,
) -> i32 {
    let (Some(ip), Some(random)) = (unsafe { fixed::<4>(ip) }, unsafe { fixed::<16>(random) })
    else {
        return ERR_INVALID_ARGUMENT;
    };
    let (Some(username), Some(password)) =
        (unsafe { input(username, username_len) }, unsafe { input(password, password_len) })
    else {
        return ERR_INVALID_ARGUMENT;
    };
    let Ok(port) = u16::try_from(port) else {
        return ERR_INVALID_ARGUMENT;
    };
    let config = SessionConfig { ip, port, device_id, username, password, random, stall_timeout_ms };
    match Session::new(config, now_ms) {
        Ok(session) => insert(Object::Session(Box::new(session))),
        Err(ConfigError::InvalidAddress) => ERR_INVALID_ADDRESS,
        Err(ConfigError::Credentials(CredentialError::UsernameTooLong)) => ERR_USERNAME_TOO_LONG,
        Err(ConfigError::Credentials(CredentialError::PasswordTooLong)) => ERR_PASSWORD_TOO_LONG,
        Err(ConfigError::Credentials(CredentialError::InvalidCharacter)) => ERR_INVALID_CHARACTER,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn v380_session_connected(handle: i32, conn: u32, now_ms: f64) -> i32 {
    let Some(conn) = ConnectionId::from_code(conn) else {
        return ERR_INVALID_ARGUMENT;
    };
    flatten(with_session(handle, |session| session.connected(conn, now_ms)))
}

#[unsafe(no_mangle)]
pub extern "C" fn v380_session_connect_failed(
    handle: i32,
    conn: u32,
    error: u32,
    now_ms: f64,
) -> i32 {
    let Some(conn) = ConnectionId::from_code(conn) else {
        return ERR_INVALID_ARGUMENT;
    };
    let error = ConnectError::from_code(error);
    flatten(with_session(handle, |session| session.connect_failed(conn, error, now_ms)))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn v380_session_receive(
    handle: i32,
    conn: u32,
    data: *const u8,
    len: u32,
    now_ms: f64,
) -> i32 {
    let Some(conn) = ConnectionId::from_code(conn) else {
        return ERR_INVALID_ARGUMENT;
    };
    let Some(bytes) = (unsafe { input(data, len) }) else {
        return ERR_INVALID_ARGUMENT;
    };
    flatten(with_session(handle, |session| session.receive(conn, bytes, now_ms)))
}

#[unsafe(no_mangle)]
pub extern "C" fn v380_session_closed(handle: i32, conn: u32, now_ms: f64) -> i32 {
    let Some(conn) = ConnectionId::from_code(conn) else {
        return ERR_INVALID_ARGUMENT;
    };
    flatten(with_session(handle, |session| session.closed(conn, now_ms)))
}

#[unsafe(no_mangle)]
pub extern "C" fn v380_session_tick(handle: i32, now_ms: f64) -> i32 {
    flatten(with_session(handle, |session| session.tick(now_ms)))
}

#[unsafe(no_mangle)]
pub extern "C" fn v380_session_cancel(handle: i32) -> i32 {
    match with_session(handle, |session| session.cancel()) {
        Ok(()) => OK,
        Err(code) => code,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn v380_session_next_len(handle: i32) -> i32 {
    match with_session(handle, |session| session.peek().map_or(0, encoded_len)) {
        Ok(length) => length as i32,
        Err(code) => code,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn v380_session_poll(handle: i32, out: *mut u8, out_cap: u32) -> i32 {
    let Some(target) = (unsafe { output(out, out_cap) }) else {
        return ERR_INVALID_ARGUMENT;
    };
    let result = with_session(handle, |session| {
        let Some(next) = session.peek() else {
            return 0;
        };
        if encoded_len(next) > target.len() {
            return ERR_BUFFER_TOO_SMALL;
        }
        let Some(mut item) = session.poll() else {
            return 0;
        };
        let written = encode_output(&item, target).map_or(ERR_BUFFER_TOO_SMALL, |size| size as i32);
        item.wipe();
        written
    });
    result.unwrap_or_else(|code| code)
}

#[unsafe(no_mangle)]
pub extern "C" fn v380_session_state(handle: i32) -> i32 {
    match with_session(handle, |session| session.state() as i32) {
        Ok(state) => state,
        Err(code) => code,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn v380_session_failure(handle: i32) -> i32 {
    match with_session(handle, |session| session.failure().map_or(0, |(reason, _)| reason as i32)) {
        Ok(reason) => reason,
        Err(code) => code,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn v380_session_failure_detail(handle: i32) -> i32 {
    match with_session(handle, |session| session.failure().map_or(0, |(_, detail)| detail)) {
        Ok(detail) => detail,
        Err(code) => code,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn v380_session_deadline(handle: i32) -> f64 {
    match with_session(handle, |session| session.next_deadline()) {
        Ok(Some(deadline)) => deadline,
        Ok(None) => -1.0,
        Err(_) => -2.0,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn v380_session_stats(handle: i32, out: *mut u8, out_cap: u32) -> i32 {
    let Some(target) = (unsafe { output(out, out_cap) }) else {
        return ERR_INVALID_ARGUMENT;
    };
    if target.len() < STATS_LEN as usize {
        return ERR_BUFFER_TOO_SMALL;
    }
    let result = with_session(handle, |session| {
        let stats = session.stats();
        [
            stats.bytes_in,
            stats.video_frames,
            stats.key_frames,
            stats.audio_frames,
            stats.incomplete_frames,
            stats.rejected_frames,
            stats.dropped_before_key,
            stats.ignored_fragments,
            stats.skipped_bytes,
            stats.control_frames,
            stats.queue_overflows,
        ]
    });
    match result {
        Ok(values) => {
            for (index, value) in values.iter().enumerate() {
                target[index * 4..index * 4 + 4].copy_from_slice(&saturate(*value).to_le_bytes());
            }
            STATS_LEN
        }
        Err(code) => code,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn v380_session_free(handle: i32) -> i32 {
    match with_session(handle, |session| session.cancel()) {
        Ok(()) => match remove(handle) {
            Ok(_) => OK,
            Err(code) => code,
        },
        Err(code) => code,
    }
}
