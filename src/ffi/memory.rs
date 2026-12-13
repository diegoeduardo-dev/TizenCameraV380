use crate::v380::discovery::{onvif, v380 as v380_discovery};
use crate::v380::limits::{
    DISCOVERY_LOCAL_PORT, DISCOVERY_PORT, ONVIF_DISCOVERY_GROUP, ONVIF_DISCOVERY_PORT,
};

use super::{ERR_BUFFER_TOO_SMALL, ERR_INVALID_ARGUMENT};

pub const MAX_ALLOCATION: u32 = 8 * 1024 * 1024;
pub const MAX_INPUT: u32 = 4 * 1024 * 1024;
pub const PROBE_KIND_V380: u32 = 1;
pub const PROBE_KIND_ONVIF: u32 = 2;
pub const PROBE_TARGET_LEN: i32 = 8;

pub(super) unsafe fn input<'a>(ptr: *const u8, len: u32) -> Option<&'a [u8]> {
    if len == 0 {
        return Some(&[]);
    }
    if ptr.is_null() || len > MAX_INPUT {
        return None;
    }
    Some(unsafe { core::slice::from_raw_parts(ptr, len as usize) })
}

pub(super) unsafe fn output<'a>(ptr: *mut u8, cap: u32) -> Option<&'a mut [u8]> {
    if cap == 0 {
        return Some(&mut []);
    }
    if ptr.is_null() || cap > MAX_ALLOCATION {
        return None;
    }
    Some(unsafe { core::slice::from_raw_parts_mut(ptr, cap as usize) })
}

pub(super) unsafe fn fixed<'a, const N: usize>(ptr: *const u8) -> Option<[u8; N]> {
    let bytes = unsafe { input(ptr, N as u32) }?;
    bytes.try_into().ok()
}

#[unsafe(no_mangle)]
pub extern "C" fn v380_alloc(len: u32) -> *mut u8 {
    if len == 0 || len > MAX_ALLOCATION {
        return core::ptr::null_mut();
    }
    Box::into_raw(vec![0u8; len as usize].into_boxed_slice()) as *mut u8
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn v380_free(ptr: *mut u8, len: u32) {
    if ptr.is_null() || len == 0 || len > MAX_ALLOCATION {
        return;
    }
    let slice = core::ptr::slice_from_raw_parts_mut(ptr, len as usize);
    drop(unsafe { Box::from_raw(slice) });
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn v380_probe_encode(
    kind: u32,
    random: *const u8,
    out: *mut u8,
    out_cap: u32,
) -> i32 {
    let Some(target) = (unsafe { output(out, out_cap) }) else {
        return ERR_INVALID_ARGUMENT;
    };
    let datagram = match kind {
        PROBE_KIND_V380 => v380_discovery::PROBE.to_vec(),
        PROBE_KIND_ONVIF => {
            let Some(seed) = (unsafe { fixed::<16>(random) }) else {
                return ERR_INVALID_ARGUMENT;
            };
            onvif::build_probe(&seed)
        }
        _ => return ERR_INVALID_ARGUMENT,
    };
    if datagram.len() > target.len() {
        return ERR_BUFFER_TOO_SMALL;
    }
    target[..datagram.len()].copy_from_slice(&datagram);
    datagram.len() as i32
}

#[unsafe(no_mangle)]
pub unsafe extern "C" fn v380_probe_target(kind: u32, out: *mut u8) -> i32 {
    let Some(target) = (unsafe { output(out, PROBE_TARGET_LEN as u32) }) else {
        return ERR_INVALID_ARGUMENT;
    };
    let (ip, destination, local) = match kind {
        PROBE_KIND_V380 => ([255u8; 4], DISCOVERY_PORT, DISCOVERY_LOCAL_PORT),
        PROBE_KIND_ONVIF => (ONVIF_DISCOVERY_GROUP, ONVIF_DISCOVERY_PORT, 0),
        _ => return ERR_INVALID_ARGUMENT,
    };
    target[..4].copy_from_slice(&ip);
    target[4..6].copy_from_slice(&destination.to_le_bytes());
    target[6..8].copy_from_slice(&local.to_le_bytes());
    PROBE_TARGET_LEN
}
