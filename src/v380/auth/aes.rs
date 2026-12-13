const fn multiply(mut a: u8, mut b: u8) -> u8 {
    let mut product = 0u8;
    while b != 0 {
        if b & 1 != 0 {
            product ^= a;
        }
        let high = a & 0x80;
        a <<= 1;
        if high != 0 {
            a ^= 0x1b;
        }
        b >>= 1;
    }
    product
}

const fn build_sbox() -> [u8; 256] {
    let mut table = [0u8; 256];
    let mut index = 0usize;
    while index < 256 {
        let value = index as u8;
        let mut inverse = 0u8;
        if value != 0 {
            let mut candidate = 1u16;
            while candidate < 256 {
                if multiply(value, candidate as u8) == 1 {
                    inverse = candidate as u8;
                    break;
                }
                candidate += 1;
            }
        }
        table[index] = inverse
            ^ inverse.rotate_left(1)
            ^ inverse.rotate_left(2)
            ^ inverse.rotate_left(3)
            ^ inverse.rotate_left(4)
            ^ 0x63;
        index += 1;
    }
    table
}

static SBOX: [u8; 256] = build_sbox();

pub struct Aes128 {
    round_keys: [[u8; 16]; 11],
}

impl Aes128 {
    pub fn new(key: &[u8; 16]) -> Self {
        let mut words = [[0u8; 4]; 44];
        for (index, word) in words.iter_mut().take(4).enumerate() {
            word.copy_from_slice(&key[index * 4..index * 4 + 4]);
        }
        let mut rcon = 1u8;
        for index in 4..44 {
            let mut temp = words[index - 1];
            if index % 4 == 0 {
                temp = [
                    SBOX[temp[1] as usize] ^ rcon,
                    SBOX[temp[2] as usize],
                    SBOX[temp[3] as usize],
                    SBOX[temp[0] as usize],
                ];
                rcon = multiply(rcon, 2);
            }
            for position in 0..4 {
                words[index][position] = words[index - 4][position] ^ temp[position];
            }
        }
        let mut round_keys = [[0u8; 16]; 11];
        for (round, round_key) in round_keys.iter_mut().enumerate() {
            for column in 0..4 {
                round_key[column * 4..column * 4 + 4].copy_from_slice(&words[round * 4 + column]);
            }
        }
        Self { round_keys }
    }

    pub fn encrypt_block(&self, block: &mut [u8; 16]) {
        add_round_key(block, &self.round_keys[0]);
        for round in 1..10 {
            substitute(block);
            shift_rows(block);
            mix_columns(block);
            add_round_key(block, &self.round_keys[round]);
        }
        substitute(block);
        shift_rows(block);
        add_round_key(block, &self.round_keys[10]);
    }

    pub fn encrypt_ecb_in_place(&self, data: &mut [u8]) {
        for chunk in data.chunks_exact_mut(16) {
            let mut block = [0u8; 16];
            block.copy_from_slice(chunk);
            self.encrypt_block(&mut block);
            chunk.copy_from_slice(&block);
        }
    }
}

fn add_round_key(block: &mut [u8; 16], key: &[u8; 16]) {
    for (byte, key_byte) in block.iter_mut().zip(key) {
        *byte ^= key_byte;
    }
}

fn substitute(block: &mut [u8; 16]) {
    for byte in block.iter_mut() {
        *byte = SBOX[*byte as usize];
    }
}

fn shift_rows(block: &mut [u8; 16]) {
    let source = *block;
    for column in 0..4 {
        for row in 0..4 {
            block[column * 4 + row] = source[((column + row) % 4) * 4 + row];
        }
    }
}

fn mix_columns(block: &mut [u8; 16]) {
    for column in 0..4 {
        let base = column * 4;
        let a = [block[base], block[base + 1], block[base + 2], block[base + 3]];
        block[base] = multiply(a[0], 2) ^ multiply(a[1], 3) ^ a[2] ^ a[3];
        block[base + 1] = a[0] ^ multiply(a[1], 2) ^ multiply(a[2], 3) ^ a[3];
        block[base + 2] = a[0] ^ a[1] ^ multiply(a[2], 2) ^ multiply(a[3], 3);
        block[base + 3] = multiply(a[0], 3) ^ a[1] ^ a[2] ^ multiply(a[3], 2);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn from_hex(text: &str) -> Vec<u8> {
        (0..text.len())
            .step_by(2)
            .map(|index| u8::from_str_radix(&text[index..index + 2], 16).unwrap())
            .collect()
    }

    #[test]
    fn sbox_matches_known_entries() {
        assert_eq!(SBOX[0x00], 0x63);
        assert_eq!(SBOX[0x01], 0x7c);
        assert_eq!(SBOX[0x53], 0xed);
        assert_eq!(SBOX[0xff], 0x16);
    }

    #[test]
    fn matches_fips_197_appendix_c1() {
        let key: [u8; 16] = from_hex("000102030405060708090a0b0c0d0e0f").try_into().unwrap();
        let mut block: [u8; 16] = from_hex("00112233445566778899aabbccddeeff").try_into().unwrap();
        Aes128::new(&key).encrypt_block(&mut block);
        assert_eq!(block.to_vec(), from_hex("69c4e0d86a7b0430d8cdb78070b4c55a"));
    }

    #[test]
    fn matches_fips_197_appendix_b() {
        let key: [u8; 16] = from_hex("2b7e151628aed2a6abf7158809cf4f3c").try_into().unwrap();
        let mut block: [u8; 16] = from_hex("3243f6a8885a308d313198a2e0370734").try_into().unwrap();
        Aes128::new(&key).encrypt_block(&mut block);
        assert_eq!(block.to_vec(), from_hex("3925841d02dc09fbdc118597196a0b32"));
    }

    #[test]
    fn ecb_encrypts_each_block_independently() {
        let key = [9u8; 16];
        let cipher = Aes128::new(&key);
        let mut data = [5u8; 32];
        cipher.encrypt_ecb_in_place(&mut data);
        assert_eq!(data[..16], data[16..]);
        let mut single = [5u8; 16];
        cipher.encrypt_block(&mut single);
        assert_eq!(data[..16], single);
    }
}
