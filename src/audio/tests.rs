use super::bridge::{
    tizen_camera_v380_audio_decode, tizen_camera_v380_audio_input_ptr, tizen_camera_v380_audio_output_ptr,
    tizen_camera_v380_audio_sample_rate,
};
use super::*;

struct XorShift(u32);

impl XorShift {
    fn byte(&mut self) -> u8 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 17;
        self.0 ^= self.0 << 5;
        (self.0 >> 24) as u8
    }
}

fn header(predictor: i16, step_index: u8, reserved: u8) -> Vec<u8> {
    let [low, high] = predictor.to_le_bytes();
    vec![low, high, step_index, reserved]
}

fn block(predictor: i16, step_index: u8, data: &[u8]) -> Vec<u8> {
    let mut block = header(predictor, step_index, 0);
    block.extend_from_slice(data);
    assert_eq!(block.len(), IMA_ADPCM_BLOCK_LEN);
    block
}

fn random_block(rng: &mut XorShift) -> Vec<u8> {
    let predictor = i16::from_le_bytes([rng.byte(), rng.byte()]);
    let step_index = rng.byte() % 89;
    let data: Vec<u8> = (0..252).map(|_| rng.byte()).collect();
    block(predictor, step_index, &data)
}

fn fnv1a(samples: &[i16]) -> u64 {
    let mut hash = 0xcbf29ce484222325u64;
    for byte in samples.iter().flat_map(|sample| sample.to_le_bytes()) {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

fn decode_all(blocks: &[Vec<u8>]) -> Vec<i16> {
    let mut all = Vec::new();
    for block in blocks {
        let mut out = [0i16; IMA_ADPCM_SAMPLES_PER_BLOCK];
        let written = decode_ima_block(block, &mut out).unwrap();
        assert_eq!(written, IMA_ADPCM_SAMPLES_PER_BLOCK);
        all.extend_from_slice(&out);
    }
    all
}

fn decode_one(block: &[u8]) -> [i16; IMA_ADPCM_SAMPLES_PER_BLOCK] {
    let mut out = [0i16; IMA_ADPCM_SAMPLES_PER_BLOCK];
    decode_ima_block(block, &mut out).unwrap();
    out
}

fn repeated(pattern: &[u8], times: usize) -> Vec<u8> {
    pattern.repeat(times)
}

#[test]
fn matches_ffmpeg_on_random_blocks() {
    let mut rng = XorShift(0x1234ABCD);
    let blocks: Vec<Vec<u8>> = (0..16).map(|_| random_block(&mut rng)).collect();
    let samples = decode_all(&blocks);
    assert_eq!(&samples[..6], &[11886, 1837, -2078, -17503, -32768, -32768]);
    assert_eq!(samples.len(), 16 * IMA_ADPCM_SAMPLES_PER_BLOCK);
    assert_eq!(fnv1a(&samples), 0x27bd5814fc15b6d2);
}

#[test]
fn matches_ffmpeg_on_positive_saturation() {
    let blocks = vec![
        block(32000, 88, &repeated(&[0x77], 252)),
        block(32767, 80, &repeated(&[0x77], 252)),
        block(30000, 60, &repeated(&[0x7F, 0x77], 126)),
    ];
    let samples = decode_all(&blocks);
    assert_eq!(&samples[..4], &[32000, 32767, 32767, 32767]);
    assert_eq!(fnv1a(&samples), 0xaf8ff5849560f6d8);
}

#[test]
fn matches_ffmpeg_on_negative_saturation() {
    let blocks = vec![
        block(-32000, 88, &repeated(&[0xFF], 252)),
        block(-32768, 80, &repeated(&[0xFF], 252)),
        block(-30000, 60, &repeated(&[0xF7, 0xFF], 126)),
    ];
    let samples = decode_all(&blocks);
    assert_eq!(&samples[..4], &[-32000, -32768, -32768, -32768]);
    assert_eq!(fnv1a(&samples), 0xee04bbe6a60a4bb6);
}

#[test]
fn matches_ffmpeg_on_quiet_patterns() {
    let mut tail = repeated(&[0x10, 0x32, 0x54, 0x76, 0x98, 0xBA, 0xDC, 0xFE], 31);
    tail.extend_from_slice(&[0; 4]);
    let blocks = vec![
        block(0, 0, &repeated(&[0x00], 252)),
        block(0, 0, &repeated(&[0x88], 252)),
        block(0, 0, &repeated(&[0x80, 0x08], 126)),
        block(5, 0, &tail),
    ];
    let samples = decode_all(&blocks);
    assert_eq!(fnv1a(&samples), 0xb4c17cdff0e0122f);
}

#[test]
fn matches_ffmpeg_on_step_index_edges() {
    let mut rng = XorShift(0x0BADF00D);
    let blocks: Vec<Vec<u8>> = [0u8, 1, 44, 87, 88]
        .into_iter()
        .map(|step_index| {
            let mut block = random_block(&mut rng);
            block[2] = step_index;
            block
        })
        .collect();
    let samples = decode_all(&blocks);
    assert_eq!(&samples[..6], &[-5888, -5899, -5909, -5927, -5965, -5981]);
    assert_eq!(fnv1a(&samples), 0xba97b86128c33d1a);
}

#[test]
fn first_sample_is_the_header_predictor() {
    for predictor in [i16::MIN, -1234, -1, 0, 1, 4321, i16::MAX] {
        let samples = decode_one(&block(predictor, 20, &[0; 252]));
        assert_eq!(samples[0], predictor);
    }
}

#[test]
fn low_nibble_is_decoded_before_high_nibble() {
    let mut data = [0u8; 252];
    data[0] = 0x10;
    let samples = decode_one(&block(0, 0, &data));
    assert_eq!(&samples[..4], &[0, 0, 1, 1]);

    data[0] = 0x01;
    let samples = decode_one(&block(0, 0, &data));
    assert_eq!(&samples[..4], &[0, 1, 1, 1]);
}

#[test]
fn every_data_byte_yields_two_samples_in_order() {
    let mut data = [0u8; 252];
    data[251] = 0x70;
    let samples = decode_one(&block(0, 0, &data));
    assert_eq!(samples[503], 0);
    assert_eq!(samples[504], 11);
    data[251] = 0x07;
    let samples = decode_one(&block(0, 0, &data));
    assert_eq!(samples[503], 11);
    assert_eq!(samples[504], 13);
}

#[test]
fn saturates_at_both_extremes_of_i16() {
    let up = decode_one(&block(i16::MAX, 88, &repeated(&[0x77], 252)));
    assert!(up.iter().all(|&sample| sample == i16::MAX));
    let down = decode_one(&block(i16::MIN, 88, &repeated(&[0xFF], 252)));
    assert!(down.iter().all(|&sample| sample == i16::MIN));
}

#[test]
fn recovers_from_saturation_with_full_step() {
    let mut data = [0u8; 252];
    data[0] = 0xF7;
    let samples = decode_one(&block(i16::MAX, 88, &data));
    assert_eq!(samples[1], i16::MAX);
    assert_eq!(samples[2], -28669);
}

#[test]
fn step_index_stays_within_table_bounds() {
    let low = decode_one(&block(100, 0, &repeated(&[0x00], 252)));
    assert!(low.iter().all(|&sample| sample == 100));
    let high = decode_one(&block(0, 88, &repeated(&[0x77], 252)));
    assert_eq!(high[1], 32767);
    assert_eq!(high[504], 32767);
}

#[test]
fn reserved_header_byte_is_ignored() {
    let mut a = block(300, 10, &repeated(&[0x35], 252));
    let b = a.clone();
    a[3] = 0xA5;
    assert_eq!(decode_one(&a), decode_one(&b));
    assert_eq!(parse_ima_header(&a).unwrap().reserved, 0xA5);
}

#[test]
fn parses_header_fields() {
    let header = parse_ima_header(&[0x34, 0xF2, 88, 0]).unwrap();
    assert_eq!(
        header,
        ImaHeader {
            predictor: -3532,
            step_index: 88,
            reserved: 0
        }
    );
}

#[test]
fn rejects_step_index_above_table() {
    for step_index in [89u8, 90, 128, 255] {
        let block = block(0, step_index, &[0; 252]);
        let mut out = [0x1111i16; IMA_ADPCM_SAMPLES_PER_BLOCK];
        assert_eq!(
            decode_ima_block(&block, &mut out),
            Err(AudioError::InvalidStepIndex)
        );
        assert!(out.iter().all(|&sample| sample == 0x1111));
    }
}

#[test]
fn rejects_wrong_block_lengths() {
    let good = block(0, 0, &[0; 252]);
    let mut out = [0x1111i16; IMA_ADPCM_SAMPLES_PER_BLOCK];
    for len in [0usize, 1, 3, 4, 5, 100, 255] {
        assert_eq!(
            decode_ima_block(&good[..len], &mut out),
            Err(AudioError::InvalidBlockLength)
        );
    }
    let mut long = good.clone();
    long.push(0);
    assert_eq!(
        decode_ima_block(&long, &mut out),
        Err(AudioError::InvalidBlockLength)
    );
    assert!(out.iter().all(|&sample| sample == 0x1111));
}

#[test]
fn rejects_short_output_without_writing() {
    let good = block(0, 0, &[0x55; 252]);
    for len in [0usize, 1, 504] {
        let mut out = vec![0x1111i16; len];
        assert_eq!(
            decode_ima_block(&good, &mut out),
            Err(AudioError::OutputTooSmall)
        );
        assert!(out.iter().all(|&sample| sample == 0x1111));
    }
}

#[test]
fn accepts_larger_output_and_leaves_tail_untouched() {
    let good = block(7, 3, &[0x55; 252]);
    let mut out = vec![0x1111i16; IMA_ADPCM_SAMPLES_PER_BLOCK + 3];
    assert_eq!(
        decode_ima_block(&good, &mut out),
        Ok(IMA_ADPCM_SAMPLES_PER_BLOCK)
    );
    assert!(
        out[IMA_ADPCM_SAMPLES_PER_BLOCK..]
            .iter()
            .all(|&sample| sample == 0x1111)
    );
}

#[test]
fn only_packet_type_0x16_is_decoded() {
    let good = block(0, 0, &[0x55; 252]);
    let mut out = [0x1111i16; IMA_ADPCM_SAMPLES_PER_BLOCK];
    assert_eq!(
        decode_audio(IMA_ADPCM_PACKET_TYPE, &good, &mut out),
        Ok(IMA_ADPCM_SAMPLES_PER_BLOCK)
    );
    let mut untouched = [0x1111i16; IMA_ADPCM_SAMPLES_PER_BLOCK];
    for packet_type in (0..=255u8).filter(|&t| t != IMA_ADPCM_PACKET_TYPE) {
        assert_eq!(
            decode_audio(packet_type, &good, &mut untouched),
            Err(AudioError::UnsupportedPacketType)
        );
    }
    assert!(untouched.iter().all(|&sample| sample == 0x1111));
    assert_eq!(
        decode_audio(0x1A, &good, &mut untouched),
        Err(AudioError::UnsupportedPacketType)
    );
}

#[test]
fn block_duration_matches_assumed_rate() {
    assert_eq!(SAMPLE_RATE_HZ, 8000);
    assert_eq!(duration_micros(IMA_ADPCM_SAMPLES_PER_BLOCK), 63_125);
    assert_eq!(duration_micros(0), 0);
    assert_eq!(duration_micros(8000), 1_000_000);
}

#[test]
fn arbitrary_input_never_panics() {
    let mut rng = XorShift(0xDEADBEEF);
    let mut out = [0i16; IMA_ADPCM_SAMPLES_PER_BLOCK];
    for _ in 0..4000 {
        let len = usize::from(rng.byte()) + usize::from(rng.byte() % 2) * 20;
        let payload: Vec<u8> = (0..len).map(|_| rng.byte()).collect();
        let packet_type = rng.byte();
        let _ = decode_audio(packet_type, &payload, &mut out);
        let _ = parse_ima_header(&payload);
    }
    for first in 0..=255u8 {
        for second in [0u8, 0x7F, 0x80, 0xFF] {
            for step_index in [0u8, 88, 89, 255] {
                let mut payload = vec![first, second, step_index, 0xFF];
                payload.resize(IMA_ADPCM_BLOCK_LEN, first ^ second);
                let _ = decode_audio(IMA_ADPCM_PACKET_TYPE, &payload, &mut out);
            }
        }
    }
}

#[test]
fn wasm_bridge_decodes_and_reports_errors() {
    assert_eq!(tizen_camera_v380_audio_sample_rate(), 8000);
    let input = tizen_camera_v380_audio_input_ptr();
    let output = tizen_camera_v380_audio_output_ptr();

    let mut rng = XorShift(0x1234ABCD);
    let expected_block = random_block(&mut rng);
    let expected = decode_one(&expected_block);
    unsafe {
        std::ptr::copy_nonoverlapping(expected_block.as_ptr(), input, IMA_ADPCM_BLOCK_LEN);
    }
    let samples = tizen_camera_v380_audio_decode(0x16, 256);
    assert_eq!(samples, IMA_ADPCM_SAMPLES_PER_BLOCK as i32);
    let decoded = unsafe { std::slice::from_raw_parts(output, IMA_ADPCM_SAMPLES_PER_BLOCK) };
    assert_eq!(decoded, &expected[..]);

    assert_eq!(tizen_camera_v380_audio_decode(0x1A, 256), -1);
    assert_eq!(tizen_camera_v380_audio_decode(0x1_0016, 256), -1);
    assert_eq!(tizen_camera_v380_audio_decode(0x16, 255), -2);
    assert_eq!(tizen_camera_v380_audio_decode(0x16, 257), -2);
    assert_eq!(tizen_camera_v380_audio_decode(0x16, u32::MAX), -2);
    assert_eq!(tizen_camera_v380_audio_decode(0x16, 0), -2);
    unsafe {
        *input.add(2) = 89;
    }
    assert_eq!(tizen_camera_v380_audio_decode(0x16, 256), -3);
}
