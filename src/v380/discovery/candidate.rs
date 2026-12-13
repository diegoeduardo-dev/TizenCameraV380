#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
pub enum Protocol {
    V380 = 1,
    Onvif = 2,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Endpoint {
    pub ip: [u8; 4],
    pub port: u16,
}

impl Endpoint {
    pub fn is_unicast_source(&self) -> bool {
        self.port != 0 && self.ip != [0; 4] && self.ip != [255; 4] && self.ip[0] < 224
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Candidate {
    pub protocol: Protocol,
    pub source: Endpoint,
    pub device_id: Option<u32>,
    pub mac: Option<[u8; 6]>,
    pub advertised_ip: Option<[u8; 4]>,
    pub onvif_id: Option<String>,
    pub onvif_xaddr: Option<String>,
    pub name: Option<String>,
    pub hardware: Option<String>,
}

impl Candidate {
    pub fn new(protocol: Protocol, source: Endpoint) -> Self {
        Self {
            protocol,
            source,
            device_id: None,
            mac: None,
            advertised_ip: None,
            onvif_id: None,
            onvif_xaddr: None,
            name: None,
            hardware: None,
        }
    }

    pub fn same_device(&self, other: &Candidate) -> bool {
        if self.protocol != other.protocol {
            return false;
        }
        match self.protocol {
            Protocol::V380 => match (self.mac, other.mac) {
                (Some(left), Some(right)) => left == right,
                (None, None) => {
                    self.source.ip == other.source.ip && self.device_id == other.device_id
                }
                _ => false,
            },
            Protocol::Onvif => match (&self.onvif_id, &other.onvif_id) {
                (Some(left), Some(right)) => left == right,
                (None, None) => self.source.ip == other.source.ip,
                _ => false,
            },
        }
    }
}

pub fn parse_ipv4(text: &[u8]) -> Option<[u8; 4]> {
    let mut octets = [0u8; 4];
    let mut count = 0usize;
    for part in text.split(|byte| *byte == b'.') {
        if count == 4 || part.is_empty() || part.len() > 3 || !part.iter().all(u8::is_ascii_digit) {
            return None;
        }
        let value = part.iter().fold(0u32, |total, digit| total * 10 + (digit - b'0') as u32);
        if value > 255 {
            return None;
        }
        octets[count] = value as u8;
        count += 1;
    }
    (count == 4).then_some(octets)
}

pub fn parse_mac(text: &[u8]) -> Option<[u8; 6]> {
    let digits: Vec<u8> = match text.len() {
        17 => {
            let separator = text[2];
            if separator != b':' && separator != b'-' {
                return None;
            }
            let mut digits = Vec::with_capacity(12);
            for (index, group) in text.chunks(3).enumerate() {
                let hex = if index < 5 {
                    if group.len() != 3 || group[2] != separator {
                        return None;
                    }
                    &group[..2]
                } else {
                    group
                };
                digits.extend_from_slice(hex);
            }
            digits
        }
        12 => text.to_vec(),
        _ => return None,
    };
    if digits.len() != 12 {
        return None;
    }
    let mut mac = [0u8; 6];
    for (index, pair) in digits.chunks(2).enumerate() {
        let high = (pair[0] as char).to_digit(16)?;
        let low = (pair[1] as char).to_digit(16)?;
        mac[index] = (high * 16 + low) as u8;
    }
    Some(mac)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ipv4_strictly() {
        assert_eq!(parse_ipv4(b"192.0.2.10"), Some([192, 0, 2, 10]));
        assert_eq!(parse_ipv4(b"192.000.002.010"), Some([192, 0, 2, 10]));
        for bad in [&b""[..], b"1.2.3", b"1.2.3.4.5", b"256.1.1.1", b"1..2.3", b"a.b.c.d", b"1.2.3.4 ", b"+1.2.3.4", b"1234.1.1.1"] {
            assert_eq!(parse_ipv4(bad), None, "{:?}", String::from_utf8_lossy(bad));
        }
    }

    #[test]
    fn parses_mac_in_common_notations() {
        let expected = Some([0xAA, 0xBB, 0xCC, 0x00, 0x11, 0x22]);
        assert_eq!(parse_mac(b"AA:BB:CC:00:11:22"), expected);
        assert_eq!(parse_mac(b"aa-bb-cc-00-11-22"), expected);
        assert_eq!(parse_mac(b"AABBCC001122"), expected);
        for bad in [&b""[..], b"AA:BB:CC:00:11", b"AA:BB:CC:00:11:2G", b"AA:BB-CC:00:11:22", b"AABBCC00112", b"AA:BB:CC:00:11:22:"] {
            assert_eq!(parse_mac(bad), None, "{:?}", String::from_utf8_lossy(bad));
        }
    }

    #[test]
    fn identity_comparison_never_crosses_protocols() {
        let source = Endpoint { ip: [192, 0, 2, 5], port: 10009 };
        let mut v380 = Candidate::new(Protocol::V380, source);
        v380.device_id = Some(5);
        let mut onvif = Candidate::new(Protocol::Onvif, source);
        onvif.onvif_id = Some("urn:uuid:x".into());
        assert!(!v380.same_device(&onvif));
        assert!(v380.same_device(&v380.clone()));
    }

    #[test]
    fn unicast_source_validation() {
        assert!(Endpoint { ip: [192, 0, 2, 1], port: 1 }.is_unicast_source());
        assert!(!Endpoint { ip: [0, 0, 0, 0], port: 1 }.is_unicast_source());
        assert!(!Endpoint { ip: [255, 255, 255, 255], port: 1 }.is_unicast_source());
        assert!(!Endpoint { ip: [239, 255, 255, 250], port: 1 }.is_unicast_source());
        assert!(!Endpoint { ip: [192, 0, 2, 1], port: 0 }.is_unicast_source());
    }
}
