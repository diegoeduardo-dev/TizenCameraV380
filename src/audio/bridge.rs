use super::{
    AudioError, IMA_ADPCM_BLOCK_LEN, IMA_ADPCM_SAMPLES_PER_BLOCK, SAMPLE_RATE_HZ, decode_audio,
};

static mut INPUT: [u8; IMA_ADPCM_BLOCK_LEN] = [0; IMA_ADPCM_BLOCK_LEN];
static mut OUTPUT: [i16; IMA_ADPCM_SAMPLES_PER_BLOCK] = [0; IMA_ADPCM_SAMPLES_PER_BLOCK];

const UNSUPPORTED_PACKET_TYPE: i32 = -1;
const INVALID_BLOCK_LENGTH: i32 = -2;
const INVALID_STEP_INDEX: i32 = -3;
const OUTPUT_TOO_SMALL: i32 = -4;

#[unsafe(no_mangle)]
pub extern "C" fn tizen_camera_v380_audio_input_ptr() -> *mut u8 {
    &raw mut INPUT as *mut u8
}

#[unsafe(no_mangle)]
pub extern "C" fn tizen_camera_v380_audio_output_ptr() -> *const i16 {
    &raw const OUTPUT as *const i16
}

#[unsafe(no_mangle)]
pub extern "C" fn tizen_camera_v380_audio_sample_rate() -> u32 {
    SAMPLE_RATE_HZ
}

#[unsafe(no_mangle)]
pub extern "C" fn tizen_camera_v380_audio_decode(packet_type: u32, len: u32) -> i32 {
    let Ok(packet_type) = u8::try_from(packet_type) else {
        return UNSUPPORTED_PACKET_TYPE;
    };
    let len = len as usize;
    if len > IMA_ADPCM_BLOCK_LEN {
        return INVALID_BLOCK_LENGTH;
    }
    let (input, output) = unsafe {
        (
            std::slice::from_raw_parts((&raw const INPUT).cast::<u8>(), len),
            std::slice::from_raw_parts_mut(
                (&raw mut OUTPUT).cast::<i16>(),
                IMA_ADPCM_SAMPLES_PER_BLOCK,
            ),
        )
    };
    match decode_audio(packet_type, input, output) {
        Ok(samples) => samples as i32,
        Err(error) => error_code(error),
    }
}

fn error_code(error: AudioError) -> i32 {
    match error {
        AudioError::UnsupportedPacketType => UNSUPPORTED_PACKET_TYPE,
        AudioError::InvalidBlockLength => INVALID_BLOCK_LENGTH,
        AudioError::InvalidStepIndex => INVALID_STEP_INDEX,
        AudioError::OutputTooSmall => OUTPUT_TOO_SMALL,
    }
}
