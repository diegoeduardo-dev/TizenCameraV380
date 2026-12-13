mod bridge;
mod ima_adpcm;

#[cfg(test)]
mod tests;

pub use ima_adpcm::{ImaHeader, decode_ima_block, parse_ima_header};

pub const IMA_ADPCM_PACKET_TYPE: u8 = 0x16;
pub const IMA_ADPCM_BLOCK_LEN: usize = 256;
pub const IMA_ADPCM_SAMPLES_PER_BLOCK: usize = 505;
pub const SAMPLE_RATE_HZ: u32 = 8000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AudioError {
    UnsupportedPacketType,
    InvalidBlockLength,
    InvalidStepIndex,
    OutputTooSmall,
}

pub fn decode_audio(packet_type: u8, payload: &[u8], out: &mut [i16]) -> Result<usize, AudioError> {
    match packet_type {
        IMA_ADPCM_PACKET_TYPE => decode_ima_block(payload, out),
        _ => Err(AudioError::UnsupportedPacketType),
    }
}

pub fn duration_micros(samples: usize) -> u64 {
    samples as u64 * 1_000_000 / u64::from(SAMPLE_RATE_HZ)
}
