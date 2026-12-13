use super::candidate::{Candidate, Endpoint};
use super::{onvif, v380};
use crate::v380::limits::MAX_CANDIDATES;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct BookStats {
    pub datagrams: u64,
    pub ignored: u64,
    pub overflow: u64,
}

#[derive(Debug, Default)]
pub struct Discovery {
    candidates: Vec<Candidate>,
    stats: BookStats,
}

fn looks_like_xml(data: &[u8]) -> bool {
    data.iter().find(|byte| !byte.is_ascii_whitespace()) == Some(&b'<')
}

impl Discovery {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn candidates(&self) -> &[Candidate] {
        &self.candidates
    }

    pub fn stats(&self) -> BookStats {
        self.stats
    }

    pub fn clear(&mut self) {
        self.candidates.clear();
    }

    pub fn feed(&mut self, source: Endpoint, data: &[u8]) -> usize {
        self.stats.datagrams += 1;
        let parsed: Vec<Candidate> = if looks_like_xml(data) {
            onvif::parse_reply(source, data)
        } else {
            v380::parse_reply(source, data).into_iter().collect()
        };
        if parsed.is_empty() {
            self.stats.ignored += 1;
        }
        parsed.into_iter().filter(|candidate| self.merge(candidate.clone())).count()
    }

    fn merge(&mut self, incoming: Candidate) -> bool {
        if let Some(existing) = self.candidates.iter_mut().find(|known| known.same_device(&incoming)) {
            if *existing == incoming {
                return false;
            }
            *existing = incoming;
            return true;
        }
        if self.candidates.len() >= MAX_CANDIDATES {
            self.stats.overflow += 1;
            return false;
        }
        self.candidates.push(incoming);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::v380::discovery::candidate::Protocol;

    fn v380_reply(mac: &str, id: &str) -> Vec<u8> {
        let mut fields = vec!["NVDEVRESULT", "100", mac, "192.0.2.10", "8800"];
        fields.extend(["x"; 7]);
        fields.push(id);
        fields.join("^").into_bytes()
    }

    fn onvif_reply(uuid: &str, xaddr: &str) -> Vec<u8> {
        format!(
            "<s:Envelope xmlns:s=\"x\" xmlns:a=\"y\" xmlns:d=\"z\"><s:Body><d:ProbeMatches><d:ProbeMatch><a:EndpointReference><a:Address>urn:uuid:{uuid}</a:Address></a:EndpointReference><d:XAddrs>{xaddr}</d:XAddrs></d:ProbeMatch></d:ProbeMatches></s:Body></s:Envelope>"
        )
        .into_bytes()
    }

    fn source(last: u8) -> Endpoint {
        Endpoint { ip: [192, 0, 2, last], port: 10008 }
    }

    #[test]
    fn collects_multiple_cameras_from_both_protocols() {
        let mut book = Discovery::new();
        assert_eq!(book.feed(source(10), &v380_reply("AA:BB:CC:00:11:22", "111")), 1);
        assert_eq!(book.feed(source(11), &v380_reply("AA:BB:CC:00:11:33", "222")), 1);
        assert_eq!(book.feed(source(12), &onvif_reply("11111111-2222-3333-4444-555555555555", "http://192.0.2.12/onvif")), 1);
        assert_eq!(book.candidates().len(), 3);
        assert_eq!(book.candidates()[0].protocol, Protocol::V380);
        assert_eq!(book.candidates()[2].protocol, Protocol::Onvif);
    }

    #[test]
    fn repeated_identical_replies_do_not_duplicate() {
        let mut book = Discovery::new();
        let data = v380_reply("AA:BB:CC:00:11:22", "111");
        assert_eq!(book.feed(source(10), &data), 1);
        assert_eq!(book.feed(source(10), &data), 0);
        assert_eq!(book.candidates().len(), 1);
    }

    #[test]
    fn the_same_device_at_a_new_address_updates_in_place() {
        let mut book = Discovery::new();
        book.feed(source(10), &v380_reply("AA:BB:CC:00:11:22", "111"));
        assert_eq!(book.feed(source(55), &v380_reply("AA:BB:CC:00:11:22", "111")), 1);
        assert_eq!(book.candidates().len(), 1);
        assert_eq!(book.candidates()[0].source.ip, [192, 0, 2, 55]);

        let uuid = "11111111-2222-3333-4444-555555555555";
        book.feed(source(12), &onvif_reply(uuid, "http://192.0.2.12/onvif"));
        assert_eq!(book.feed(source(77), &onvif_reply(uuid, "http://192.0.2.77/onvif")), 1);
        assert_eq!(book.candidates().len(), 2);
        assert_eq!(book.candidates()[1].source.ip, [192, 0, 2, 77]);
    }

    #[test]
    fn two_cameras_with_unknown_ids_and_macs_stay_separate_by_address() {
        let mut book = Discovery::new();
        book.feed(source(10), &v380_reply("bad", "bad"));
        book.feed(source(11), &v380_reply("bad", "bad"));
        assert_eq!(book.candidates().len(), 2);
        assert!(book.candidates().iter().all(|candidate| candidate.device_id.is_none()));
    }

    #[test]
    fn v380_and_onvif_records_are_never_merged() {
        let mut book = Discovery::new();
        book.feed(source(10), &v380_reply("AA:BB:CC:00:11:22", "111"));
        book.feed(source(10), &onvif_reply("11111111-2222-3333-4444-555555555555", "http://192.0.2.10/onvif"));
        assert_eq!(book.candidates().len(), 2);
        assert_eq!(book.candidates()[1].device_id, None);
    }

    #[test]
    fn counts_and_ignores_garbage() {
        let mut book = Discovery::new();
        assert_eq!(book.feed(source(10), b"garbage"), 0);
        assert_eq!(book.feed(source(10), b"<html/>"), 0);
        assert_eq!(book.feed(source(10), b""), 0);
        assert_eq!(book.stats().ignored, 3);
        assert!(book.candidates().is_empty());
    }

    #[test]
    fn the_candidate_list_is_bounded() {
        let mut book = Discovery::new();
        for index in 0..(MAX_CANDIDATES + 10) {
            let mac = format!("AA:BB:CC:00:{:02X}:{:02X}", index / 256, index % 256);
            book.feed(source(10), &v380_reply(&mac, "1"));
        }
        assert_eq!(book.candidates().len(), MAX_CANDIDATES);
        assert_eq!(book.stats().overflow, 10);
    }

    #[test]
    fn clear_allows_a_fresh_scan() {
        let mut book = Discovery::new();
        book.feed(source(10), &v380_reply("AA:BB:CC:00:11:22", "111"));
        book.clear();
        assert!(book.candidates().is_empty());
        assert_eq!(book.feed(source(10), &v380_reply("AA:BB:CC:00:11:22", "111")), 1);
    }
}
