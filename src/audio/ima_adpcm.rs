use super::{AudioError, IMA_ADPCM_BLOCK_LEN, IMA_ADPCM_SAMPLES_PER_BLOCK};

const HEADER_LEN: usize = 4;
const MAX_STEP_INDEX: u8 = 88;

const STEP_TABLE: [i32; 89] = [
    7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66,
    73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449,
    494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272,
    2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493,
    10442, 11487, 12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];

const INDEX_TABLE: [i32; 16] = [-1, -1, -1, -1, 2, 4, 6, 8, -1, -1, -1, -1, 2, 4, 6, 8];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ImaHeader {
    pub predictor: i16,
    pub step_index: u8,
    pub reserved: u8,
}

pub fn parse_ima_header(block: &[u8]) -> Result<ImaHeader, AudioError> {
    let Some(&[low, high, step_index, reserved]) = block.first_chunk::<HEADER_LEN>() else {
        return Err(AudioError::InvalidBlockLength);
    };
    if step_index > MAX_STEP_INDEX {
        return Err(AudioError::InvalidStepIndex);
    }
    Ok(ImaHeader {
        predictor: i16::from_le_bytes([low, high]),
        step_index,
        reserved,
    })
}

pub fn decode_ima_block(block: &[u8], out: &mut [i16]) -> Result<usize, AudioError> {
    if block.len() != IMA_ADPCM_BLOCK_LEN {
        return Err(AudioError::InvalidBlockLength);
    }
    let header = parse_ima_header(block)?;
    let Some(out) = out.get_mut(..IMA_ADPCM_SAMPLES_PER_BLOCK) else {
        return Err(AudioError::OutputTooSmall);
    };

    let mut predictor = i32::from(header.predictor);
    let mut step_index = usize::from(header.step_index);
    let Some((first, rest)) = out.split_first_mut() else {
        return Err(AudioError::OutputTooSmall);
    };
    *first = header.predictor;

    let data = block.get(HEADER_LEN..).unwrap_or_default();
    let nibbles = data.iter().flat_map(|&byte| [byte & 0x0F, byte >> 4]);
    for (slot, nibble) in rest.iter_mut().zip(nibbles) {
        *slot = expand_nibble(nibble, &mut predictor, &mut step_index);
    }
    Ok(IMA_ADPCM_SAMPLES_PER_BLOCK)
}

fn expand_nibble(nibble: u8, predictor: &mut i32, step_index: &mut usize) -> i16 {
    let step = STEP_TABLE[(*step_index).min(usize::from(MAX_STEP_INDEX))];
    let mut delta = step >> 3;
    if nibble & 4 != 0 {
        delta += step;
    }
    if nibble & 2 != 0 {
        delta += step >> 1;
    }
    if nibble & 1 != 0 {
        delta += step >> 2;
    }
    if nibble & 8 != 0 {
        *predictor -= delta;
    } else {
        *predictor += delta;
    }
    *predictor = (*predictor).clamp(i32::from(i16::MIN), i32::from(i16::MAX));

    let next = *step_index as i32 + INDEX_TABLE[usize::from(nibble & 0x0F)];
    *step_index = next.clamp(0, i32::from(MAX_STEP_INDEX)) as usize;
    *predictor as i16
}
