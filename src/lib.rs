pub mod audio;
pub mod ffi;
pub mod v380;

#[unsafe(no_mangle)]
pub extern "C" fn tizen_camera_v380_version() -> u32 {
    1
}
