use super::memory::{fixed, input, output};
use super::registry::{Object, insert, remove, with};
use super::{
    ERR_BUFFER_TOO_SMALL, ERR_INVALID_ARGUMENT, ERR_INVALID_HANDLE, OK, encode_candidate,
};
use crate::v380::discovery::{Discovery, Endpoint};

fn with_discovery<R>(handle: i32, action: impl FnOnce(&mut Discovery) -> R) -> Result<R, i32> {
    with(handle, |object| match object {
        Object::Discovery(book) => Ok(action(book)),
        _ => Err(ERR_INVALID_HANDLE),
    })?
}

#[unsafe(no_mangle)]
pub extern "C" fn v380_discovery_new() -> i32 {
    insert(Object::Discovery(Box::new(Discovery::new())))
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn v380_discovery_feed(
    handle: i32,
    source_ip: *const u8,
    source_port: u32,
    data: *const u8,
    len: u32,
) -> i32 {
    let Some(ip) = (unsafe { fixed::<4>(source_ip) }) else {
        return ERR_INVALID_ARGUMENT;
    };
    let Some(datagram) = (unsafe { input(data, len) }) else {
        return ERR_INVALID_ARGUMENT;
    };
    let Ok(port) = u16::try_from(source_port) else {
        return ERR_INVALID_ARGUMENT;
    };
    match with_discovery(handle, |book| book.feed(Endpoint { ip, port }, datagram)) {
        Ok(changed) => changed as i32,
        Err(code) => code,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn v380_discovery_count(handle: i32) -> i32 {
    match with_discovery(handle, |book| book.candidates().len()) {
        Ok(count) => count as i32,
        Err(code) => code,
    }
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn v380_discovery_get(
    handle: i32,
    index: u32,
    out: *mut u8,
    out_cap: u32,
) -> i32 {
    let Some(target) = (unsafe { output(out, out_cap) }) else {
        return ERR_INVALID_ARGUMENT;
    };
    let result = with_discovery(handle, |book| {
        let candidate = book.candidates().get(index as usize).ok_or(ERR_INVALID_ARGUMENT)?;
        encode_candidate(candidate, target).ok_or(ERR_BUFFER_TOO_SMALL)
    });
    match result {
        Ok(Ok(length)) => length as i32,
        Ok(Err(code)) | Err(code) => code,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn v380_discovery_clear(handle: i32) -> i32 {
    match with_discovery(handle, |book| book.clear()) {
        Ok(()) => OK,
        Err(code) => code,
    }
}

#[unsafe(no_mangle)]
pub extern "C" fn v380_discovery_free(handle: i32) -> i32 {
    match with_discovery(handle, |_| ()) {
        Ok(()) => match remove(handle) {
            Ok(_) => OK,
            Err(code) => code,
        },
        Err(code) => code,
    }
}
