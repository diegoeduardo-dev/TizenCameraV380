mod discovery;
mod encode;
mod memory;
mod registry;
mod session;

pub use discovery::*;
pub use encode::{encode_candidate, encode_output, encoded_len};
pub use memory::*;
pub use session::*;

pub const ABI_VERSION: u32 = 1;

pub const OK: i32 = 0;
pub const ERR_INVALID_HANDLE: i32 = -1;
pub const ERR_INVALID_ARGUMENT: i32 = -2;
pub const ERR_BUFFER_TOO_SMALL: i32 = -3;
pub const ERR_STALE: i32 = -4;
pub const ERR_LIMIT: i32 = -5;
pub const ERR_INVALID_ADDRESS: i32 = -10;
pub const ERR_USERNAME_TOO_LONG: i32 = -11;
pub const ERR_PASSWORD_TOO_LONG: i32 = -12;
pub const ERR_INVALID_CHARACTER: i32 = -13;

#[unsafe(no_mangle)]
pub extern "C" fn v380_abi_version() -> u32 {
    ABI_VERSION
}

#[unsafe(no_mangle)]
pub extern "C" fn v380_object_count() -> u32 {
    registry::live_objects() as u32
}
