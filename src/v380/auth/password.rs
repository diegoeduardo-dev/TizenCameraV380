use super::aes::Aes128;
use crate::v380::limits::MAX_PASSWORD_LEN;

const STATIC_KEY: [u8; 16] = *b"macrovideo+*#!^@";
const ALPHABET: &[u8; 62] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const PADDED_LEN: usize = 48;

pub const ENCODED_PASSWORD_LEN: usize = 64;

pub fn session_key(random: &[u8; 16]) -> [u8; 16] {
    let mut key = [0u8; 16];
    for (target, source) in key.iter_mut().zip(random) {
        *target = ALPHABET[*source as usize % ALPHABET.len()];
    }
    key
}

pub fn encode_password(password: &[u8], random: &[u8; 16]) -> Option<[u8; ENCODED_PASSWORD_LEN]> {
    if password.len() > MAX_PASSWORD_LEN {
        return None;
    }
    let key = session_key(random);
    let mut padded = [0u8; PADDED_LEN];
    padded[..password.len()].copy_from_slice(password);
    Aes128::new(&STATIC_KEY).encrypt_ecb_in_place(&mut padded);
    Aes128::new(&key).encrypt_ecb_in_place(&mut padded);
    let mut encoded = [0u8; ENCODED_PASSWORD_LEN];
    encoded[..16].copy_from_slice(&key);
    encoded[16..].copy_from_slice(&padded);
    crate::v380::bytes::wipe(&mut padded);
    Some(encoded)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_key_uses_only_alphanumerics() {
        let key = session_key(&[0, 61, 62, 123, 200, 255, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
        assert!(key.iter().all(|byte| byte.is_ascii_alphanumeric()));
        assert_eq!(key[0], b'A');
        assert_eq!(key[1], b'9');
        assert_eq!(key[2], b'A');
    }

    #[test]
    fn rejects_passwords_longer_than_forty_eight_bytes() {
        let random = [1u8; 16];
        assert!(encode_password(&[b'a'; 48], &random).is_some());
        assert!(encode_password(&[b'a'; 49], &random).is_none());
    }

    #[test]
    fn encoded_password_starts_with_the_session_key() {
        let random = [7u8; 16];
        let encoded = encode_password(b"synthetic-secret", &random).unwrap();
        assert_eq!(&encoded[..16], &session_key(&random));
    }

    #[test]
    fn encoding_is_deterministic_for_a_fixed_key_and_matches_reference() {
        let random: [u8; 16] = core::array::from_fn(|index| index as u8);
        let encoded = encode_password(b"synthetic-secret", &random).unwrap();
        let again = encode_password(b"synthetic-secret", &random).unwrap();
        assert_eq!(encoded, again);
        assert_eq!(hex(&encoded[16..]), include_str!("password_reference.txt").trim());
    }

    #[test]
    fn different_passwords_give_different_ciphertext() {
        let random = [3u8; 16];
        let first = encode_password(b"alpha", &random).unwrap();
        let second = encode_password(b"alphb", &random).unwrap();
        assert_ne!(first[16..], second[16..]);
    }

    fn hex(data: &[u8]) -> String {
        data.iter().map(|byte| format!("{byte:02x}")).collect()
    }
}
