use super::candidate::{Candidate, Endpoint, Protocol, parse_ipv4, parse_mac};
use crate::v380::limits::MAX_V380_DATAGRAM;

pub const PROBE: &[u8] = b"NVDEVSEARCH^100";
const REPLY_MARKER: &[u8] = b"NVDEVRESULT";
const MIN_FIELDS: usize = 13;
const MAC_FIELD: usize = 2;
const IP_FIELD: usize = 3;
const DEVICE_ID_FIELD: usize = 12;

fn trim(field: &[u8]) -> &[u8] {
    let is_pad = |byte: &u8| matches!(byte, 0 | b' ' | b'\t' | b'\r' | b'\n');
    let start = field.iter().position(|byte| !is_pad(byte)).unwrap_or(field.len());
    let end = field.iter().rposition(|byte| !is_pad(byte)).map_or(start, |index| index + 1);
    &field[start..end]
}

fn parse_device_id(field: &[u8]) -> Option<u32> {
    let digits = trim(field);
    if digits.is_empty() || digits.len() > 10 || !digits.iter().all(u8::is_ascii_digit) {
        return None;
    }
    let value = digits.iter().fold(0u64, |total, digit| total * 10 + (digit - b'0') as u64);
    u32::try_from(value).ok()
}

pub fn parse_reply(source: Endpoint, data: &[u8]) -> Option<Candidate> {
    if data.len() > MAX_V380_DATAGRAM || !source.is_unicast_source() {
        return None;
    }
    let fields: Vec<&[u8]> = data.split(|byte| *byte == b'^').collect();
    if fields.len() < MIN_FIELDS || trim(fields[0]) != REPLY_MARKER {
        return None;
    }
    let mut candidate = Candidate::new(Protocol::V380, source);
    candidate.mac = parse_mac(trim(fields[MAC_FIELD]));
    candidate.advertised_ip = parse_ipv4(trim(fields[IP_FIELD]));
    candidate.device_id = parse_device_id(fields[DEVICE_ID_FIELD]);
    Some(candidate)
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOURCE: Endpoint = Endpoint { ip: [192, 0, 2, 77], port: 10008 };

    fn reply(mac: &str, ip: &str, id: &str) -> Vec<u8> {
        let mut fields = vec!["NVDEVRESULT", "100", mac, ip, "8800"];
        fields.extend(["x"; 7]);
        fields.push(id);
        fields.join("^").into_bytes()
    }

    #[test]
    fn probe_is_the_known_search_command() {
        assert_eq!(PROBE, b"NVDEVSEARCH^100");
    }

    #[test]
    fn parses_a_typical_reply() {
        let candidate = parse_reply(SOURCE, &reply("AA:BB:CC:00:11:22", "192.0.2.10", "1234567890")).unwrap();
        assert_eq!(candidate.protocol, Protocol::V380);
        assert_eq!(candidate.source, SOURCE);
        assert_eq!(candidate.mac, Some([0xAA, 0xBB, 0xCC, 0, 0x11, 0x22]));
        assert_eq!(candidate.advertised_ip, Some([192, 0, 2, 10]));
        assert_eq!(candidate.device_id, Some(1_234_567_890));
        assert_eq!(candidate.onvif_id, None);
    }

    #[test]
    fn keeps_the_datagram_source_separate_from_the_advertised_ip() {
        let candidate = parse_reply(SOURCE, &reply("AA:BB:CC:00:11:22", "198.51.100.9", "5")).unwrap();
        assert_eq!(candidate.source.ip, [192, 0, 2, 77]);
        assert_eq!(candidate.advertised_ip, Some([198, 51, 100, 9]));
    }

    #[test]
    fn preserves_an_unknown_device_id_instead_of_inventing_zero() {
        for bad in ["", "abc", "12ab", "4294967296", "99999999999", "-5", "1 2"] {
            let candidate = parse_reply(SOURCE, &reply("AA:BB:CC:00:11:22", "192.0.2.10", bad)).unwrap();
            assert_eq!(candidate.device_id, None, "{bad:?}");
        }
        let zero = parse_reply(SOURCE, &reply("AA:BB:CC:00:11:22", "192.0.2.10", "0")).unwrap();
        assert_eq!(zero.device_id, Some(0));
        let max = parse_reply(SOURCE, &reply("AA:BB:CC:00:11:22", "192.0.2.10", "4294967295")).unwrap();
        assert_eq!(max.device_id, Some(u32::MAX));
    }

    #[test]
    fn trims_padding_around_fields() {
        let mut data = reply("AA:BB:CC:00:11:22", "192.0.2.10", "77");
        data.extend_from_slice(b"\0\r\n");
        assert_eq!(parse_reply(SOURCE, &data).unwrap().device_id, Some(77));
    }

    #[test]
    fn unparseable_mac_and_ip_stay_unknown() {
        let candidate = parse_reply(SOURCE, &reply("nonsense", "not-an-ip", "9")).unwrap();
        assert_eq!(candidate.mac, None);
        assert_eq!(candidate.advertised_ip, None);
        assert_eq!(candidate.device_id, Some(9));
    }

    #[test]
    fn rejects_malformed_replies() {
        assert!(parse_reply(SOURCE, b"").is_none());
        assert!(parse_reply(SOURCE, b"NVDEVRESULT^100^AA").is_none());
        assert!(parse_reply(SOURCE, b"NVDEVSEARCH^100").is_none());
        let mut wrong_marker = reply("AA:BB:CC:00:11:22", "192.0.2.10", "5");
        wrong_marker[2] = b'X';
        assert!(parse_reply(SOURCE, &wrong_marker).is_none());
        assert!(parse_reply(SOURCE, &vec![b'^'; 5000]).is_none());
        let oversized = [reply("AA:BB:CC:00:11:22", "192.0.2.10", "5"), vec![b'z'; 2000]].concat();
        assert!(parse_reply(SOURCE, &oversized).is_none());
    }

    #[test]
    fn rejects_non_unicast_sources() {
        let data = reply("AA:BB:CC:00:11:22", "192.0.2.10", "5");
        assert!(parse_reply(Endpoint { ip: [0; 4], port: 1 }, &data).is_none());
        assert!(parse_reply(Endpoint { ip: [255; 4], port: 1 }, &data).is_none());
        assert!(parse_reply(Endpoint { ip: [192, 0, 2, 1], port: 0 }, &data).is_none());
    }

    #[test]
    fn survives_binary_garbage() {
        let mut state = 0xDEAD_BEEFu64;
        for _ in 0..500 {
            let mut data = vec![0u8; 200];
            for byte in data.iter_mut() {
                state ^= state << 13;
                state ^= state >> 7;
                state ^= state << 17;
                *byte = if state % 5 == 0 { b'^' } else { state as u8 };
            }
            let _ = parse_reply(SOURCE, &data);
        }
    }
}
