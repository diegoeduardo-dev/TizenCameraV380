use crate::v380::limits::START_CODE_WINDOW;

pub fn leading_start_code(payload: &[u8]) -> Option<usize> {
    let end = START_CODE_WINDOW.min(payload.len().saturating_sub(3));
    for index in 0..end {
        if payload[index] == 0 && payload[index + 1] == 0 && payload[index + 2] == 1 {
            return Some(if index > 0 && payload[index - 1] == 0 { index - 1 } else { index });
        }
    }
    None
}

pub fn contains_idr(payload: &[u8]) -> bool {
    let mut index = 0usize;
    while index + 3 < payload.len() {
        if payload[index] == 0 && payload[index + 1] == 0 {
            match payload[index + 2] {
                1 => {
                    if payload[index + 3] & 0x1f == 5 {
                        return true;
                    }
                    index += 3;
                }
                0 => index += 1,
                _ => index += 3,
            }
        } else if payload[index + 1] != 0 {
            index += 2;
        } else {
            index += 1;
        }
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_three_and_four_byte_start_codes() {
        assert_eq!(leading_start_code(&[0, 0, 1, 0x67, 1, 2]), Some(0));
        assert_eq!(leading_start_code(&[0, 0, 0, 1, 0x67, 1]), Some(0));
        assert_eq!(leading_start_code(&[9, 9, 0, 0, 0, 1, 0x67]), Some(2));
        assert_eq!(leading_start_code(&[9, 0, 0, 1, 0x67, 1]), Some(1));
    }

    #[test]
    fn ignores_start_codes_beyond_the_search_window() {
        let mut payload = vec![9u8; 20];
        payload.extend_from_slice(&[0, 0, 1, 0x65]);
        assert_eq!(leading_start_code(&payload), None);
    }

    #[test]
    fn handles_tiny_payloads() {
        assert_eq!(leading_start_code(&[]), None);
        assert_eq!(leading_start_code(&[0, 0, 1]), None);
        assert_eq!(leading_start_code(&[0, 0, 1, 0x65]), Some(0));
    }

    #[test]
    fn detects_idr_slices_among_other_units() {
        let key = [0, 0, 0, 1, 0x67, 1, 2, 0, 0, 0, 1, 0x68, 3, 0, 0, 1, 0x65, 9, 9];
        let delta = [0, 0, 0, 1, 0x41, 1, 2, 0, 0, 1, 0x41, 3];
        assert!(contains_idr(&key));
        assert!(!contains_idr(&delta));
        assert!(contains_idr(&[0, 0, 0, 0, 0, 1, 0x65, 1]));
        assert!(!contains_idr(&[]));
        assert!(!contains_idr(&[0, 0, 1]));
    }
}
