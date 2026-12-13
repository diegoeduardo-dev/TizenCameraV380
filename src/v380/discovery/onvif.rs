use super::candidate::{Candidate, Endpoint, Protocol, parse_ipv4};
use super::xml::{Event, scan};
use crate::v380::limits::{
    MAX_IDENTITY_LEN, MAX_LABEL_LEN, MAX_ONVIF_DATAGRAM, MAX_ONVIF_MATCHES, MAX_XADDR_LEN,
};

const NAME_SCOPE: &str = "onvif://www.onvif.org/name/";
const HARDWARE_SCOPE: &str = "onvif://www.onvif.org/hardware/";

pub fn build_probe(random: &[u8; 16]) -> Vec<u8> {
    let id = uuid_v4(random);
    format!(
        concat!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
            "<e:Envelope xmlns:e=\"http://www.w3.org/2003/05/soap-envelope\" ",
            "xmlns:w=\"http://schemas.xmlsoap.org/ws/2004/08/addressing\" ",
            "xmlns:d=\"http://schemas.xmlsoap.org/ws/2005/04/discovery\" ",
            "xmlns:dn=\"http://www.onvif.org/ver10/network/wsdl\">",
            "<e:Header><w:MessageID>uuid:{id}</w:MessageID>",
            "<w:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>",
            "<w:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action>",
            "</e:Header><e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body></e:Envelope>"
        ),
        id = id
    )
    .into_bytes()
}

pub fn uuid_v4(random: &[u8; 16]) -> String {
    let mut bytes = *random;
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let hex: String = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
    format!("{}-{}-{}-{}-{}", &hex[0..8], &hex[8..12], &hex[12..16], &hex[16..20], &hex[20..32])
}

pub fn normalize_identity(address: &str) -> Option<String> {
    let trimmed = address.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_IDENTITY_LEN {
        return None;
    }
    if !trimmed.bytes().all(|byte| (0x21..0x7f).contains(&byte)) {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    let stripped = lower
        .strip_prefix("urn:uuid:")
        .or_else(|| lower.strip_prefix("uuid:"))
        .unwrap_or(&lower);
    if is_uuid(stripped) {
        return Some(format!("urn:uuid:{stripped}"));
    }
    Some(trimmed.to_string())
}

fn is_uuid(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => *byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
}

fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let hex = text.get(index + 1..index + 3)?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    let decoded = String::from_utf8(out).ok()?;
    if decoded.is_empty() || decoded.len() > MAX_LABEL_LEN || decoded.chars().any(char::is_control) {
        return None;
    }
    Some(decoded)
}

fn xaddr_host(url: &str) -> Option<&str> {
    let rest = url.strip_prefix("http://").or_else(|| url.strip_prefix("https://"))?;
    let authority = rest.split(['/', '?', '#']).next()?;
    let authority = authority.rsplit('@').next()?;
    if authority.starts_with('[') {
        return None;
    }
    authority.split(':').next()
}

fn choose_xaddr(list: &str, source_ip: [u8; 4]) -> Option<String> {
    let usable: Vec<&str> = list
        .split_whitespace()
        .filter(|url| url.len() <= MAX_XADDR_LEN && url.bytes().all(|byte| (0x21..0x7f).contains(&byte)))
        .filter(|url| xaddr_host(url).is_some())
        .collect();
    let host_ip = |url: &str| xaddr_host(url).and_then(|host| parse_ipv4(host.as_bytes()));
    usable
        .iter()
        .find(|url| host_ip(url) == Some(source_ip))
        .or_else(|| usable.iter().find(|url| host_ip(url).is_some()))
        .or_else(|| usable.first())
        .map(|url| url.to_string())
}

#[derive(Default)]
struct Raw {
    address: Option<String>,
    xaddrs: Option<String>,
    scopes: Option<String>,
}

fn into_candidate(raw: Raw, source: Endpoint) -> Option<Candidate> {
    let mut candidate = Candidate::new(Protocol::Onvif, source);
    candidate.onvif_id = raw.address.as_deref().and_then(normalize_identity);
    candidate.onvif_xaddr = raw.xaddrs.as_deref().and_then(|list| choose_xaddr(list, source.ip));
    for scope in raw.scopes.as_deref().unwrap_or("").split_whitespace() {
        if let Some(value) = scope.strip_prefix(NAME_SCOPE) {
            candidate.name = candidate.name.take().or_else(|| percent_decode(value));
        } else if let Some(value) = scope.strip_prefix(HARDWARE_SCOPE) {
            candidate.hardware = candidate.hardware.take().or_else(|| percent_decode(value));
        }
    }
    (candidate.onvif_id.is_some() || candidate.onvif_xaddr.is_some()).then_some(candidate)
}

fn is(name: &[u8], expected: &str) -> bool {
    name == expected.as_bytes()
}

pub fn parse_reply(source: Endpoint, data: &[u8]) -> Vec<Candidate> {
    if data.len() > MAX_ONVIF_DATAGRAM || !source.is_unicast_source() {
        return Vec::new();
    }
    let mut candidates = Vec::new();
    let mut current: Option<Raw> = None;
    let mut saw_envelope = false;
    let result = scan(data, |event| match event {
        Event::Start(path) => {
            let name = path[path.len() - 1];
            if path.len() == 1 && is(name, "Envelope") {
                saw_envelope = true;
            }
            if current.is_none() && (is(name, "ProbeMatch") || is(name, "Hello")) {
                current = Some(Raw::default());
            }
        }
        Event::End(path) => {
            let name = path[path.len() - 1];
            if is(name, "ProbeMatch") || is(name, "Hello") {
                if let Some(raw) = current.take() {
                    if candidates.len() < MAX_ONVIF_MATCHES {
                        candidates.extend(into_candidate(raw, source));
                    }
                }
            }
        }
        Event::Text(path, text) => {
            let Some(raw) = current.as_mut() else { return };
            let last = path[path.len() - 1];
            let parent = if path.len() >= 2 { path[path.len() - 2] } else { &[][..] };
            if is(last, "Address") && is(parent, "EndpointReference") && raw.address.is_none() {
                raw.address = Some(text);
            } else if is(last, "XAddrs") && raw.xaddrs.is_none() {
                raw.xaddrs = Some(text);
            } else if is(last, "Scopes") && raw.scopes.is_none() {
                raw.scopes = Some(text);
            }
        }
    });
    if result.is_err() || !saw_envelope {
        return Vec::new();
    }
    candidates.truncate(MAX_ONVIF_MATCHES);
    candidates
}

#[cfg(test)]
mod tests {
    use super::*;

    const SOURCE: Endpoint = Endpoint { ip: [192, 0, 2, 10], port: 3702 };
    const NAMESPACES: &str = "xmlns:s=\"http://www.w3.org/2003/05/soap-envelope\" xmlns:a=\"http://schemas.xmlsoap.org/ws/2004/08/addressing\" xmlns:d=\"http://schemas.xmlsoap.org/ws/2005/04/discovery\" xmlns:dn=\"http://www.onvif.org/ver10/network/wsdl\"";

    fn matches(entries: &[(&str, &str, &str)], wrapper: &str, item: &str) -> Vec<u8> {
        let mut body = String::new();
        for (address, xaddrs, scopes) in entries {
            body.push_str(&format!(
                "<d:{item}><a:EndpointReference><a:Address>{address}</a:Address></a:EndpointReference><d:Types>dn:NetworkVideoTransmitter</d:Types><d:Scopes>{scopes}</d:Scopes><d:XAddrs>{xaddrs}</d:XAddrs><d:MetadataVersion>1</d:MetadataVersion></d:{item}>"
            ));
        }
        format!("<?xml version=\"1.0\"?><s:Envelope {NAMESPACES}><s:Header><a:Action>x</a:Action></s:Header><s:Body><d:{wrapper}>{body}</d:{wrapper}></s:Body></s:Envelope>").into_bytes()
    }

    #[test]
    fn probe_is_well_formed_and_carries_the_message_id() {
        let random: [u8; 16] = core::array::from_fn(|index| index as u8);
        let probe = build_probe(&random);
        assert!(probe.len() < 1400);
        let text = String::from_utf8(probe.clone()).unwrap();
        assert!(text.contains("uuid:00010203-0405-4607-8809-0a0b0c0d0e0f"));
        assert!(text.contains("NetworkVideoTransmitter"));
        assert!(text.contains("discovery/Probe"));
        scan(&probe, |_| {}).unwrap();
    }

    #[test]
    fn probe_ids_differ_with_different_randomness() {
        assert_ne!(build_probe(&[1; 16]), build_probe(&[2; 16]));
    }

    #[test]
    fn uuid_v4_sets_version_and_variant_bits() {
        let id = uuid_v4(&[0xFF; 16]);
        assert_eq!(id, "ffffffff-ffff-4fff-bfff-ffffffffffff");
        let zero = uuid_v4(&[0; 16]);
        assert_eq!(zero, "00000000-0000-4000-8000-000000000000");
    }

    #[test]
    fn parses_a_typical_probe_match() {
        let data = matches(
            &[(
                "urn:uuid:11111111-2222-3333-4444-555555555555",
                "http://192.0.2.10:8899/onvif/device_service",
                "onvif://www.onvif.org/name/IPCAM onvif://www.onvif.org/hardware/HS-Camera onvif://www.onvif.org/Profile/Streaming",
            )],
            "ProbeMatches",
            "ProbeMatch",
        );
        let found = parse_reply(SOURCE, &data);
        assert_eq!(found.len(), 1);
        let candidate = &found[0];
        assert_eq!(candidate.protocol, Protocol::Onvif);
        assert_eq!(candidate.source, SOURCE);
        assert_eq!(candidate.onvif_id.as_deref(), Some("urn:uuid:11111111-2222-3333-4444-555555555555"));
        assert_eq!(candidate.onvif_xaddr.as_deref(), Some("http://192.0.2.10:8899/onvif/device_service"));
        assert_eq!(candidate.name.as_deref(), Some("IPCAM"));
        assert_eq!(candidate.hardware.as_deref(), Some("HS-Camera"));
    }

    #[test]
    fn never_derives_a_v380_identity_from_onvif_data() {
        let data = matches(
            &[("urn:uuid:12345678-1234-1234-1234-123456789012", "http://192.0.2.10/onvif/device_service", "")],
            "ProbeMatches",
            "ProbeMatch",
        );
        let found = parse_reply(SOURCE, &data);
        assert_eq!(found[0].device_id, None);
        assert_eq!(found[0].mac, None);
        assert_eq!(found[0].advertised_ip, None);
    }

    #[test]
    fn normalizes_identity_forms() {
        let canonical = Some("urn:uuid:aabbccdd-1122-3344-5566-77889900aabb".to_string());
        assert_eq!(normalize_identity("urn:uuid:AABBCCDD-1122-3344-5566-77889900AABB"), canonical);
        assert_eq!(normalize_identity("uuid:aabbccdd-1122-3344-5566-77889900aabb"), canonical);
        assert_eq!(normalize_identity("  aabbccdd-1122-3344-5566-77889900aabb \n"), canonical);
        assert_eq!(normalize_identity("device-17"), Some("device-17".to_string()));
        assert_eq!(normalize_identity(""), None);
        assert_eq!(normalize_identity("has space"), None);
        assert_eq!(normalize_identity(&"a".repeat(MAX_IDENTITY_LEN + 1)), None);
    }

    #[test]
    fn prefers_the_xaddr_that_matches_the_source_address() {
        let data = matches(
            &[(
                "urn:uuid:11111111-2222-3333-4444-555555555555",
                "http://[fe80::1]:80/onvif/device_service http://198.51.100.4/onvif/device_service http://192.0.2.10:8080/onvif/device_service",
                "",
            )],
            "ProbeMatches",
            "ProbeMatch",
        );
        let found = parse_reply(SOURCE, &data);
        assert_eq!(found[0].onvif_xaddr.as_deref(), Some("http://192.0.2.10:8080/onvif/device_service"));
    }

    #[test]
    fn falls_back_to_the_first_ipv4_then_any_xaddr() {
        let other = Endpoint { ip: [192, 0, 2, 99], port: 3702 };
        let data = matches(
            &[("urn:uuid:11111111-2222-3333-4444-555555555555", "http://[fe80::1]/x http://198.51.100.4/onvif http://192.0.2.10/onvif", "")],
            "ProbeMatches",
            "ProbeMatch",
        );
        assert_eq!(parse_reply(other, &data)[0].onvif_xaddr.as_deref(), Some("http://198.51.100.4/onvif"));
        let hostname_only = matches(&[("urn:uuid:11111111-2222-3333-4444-555555555555", "http://camera.local/onvif", "")], "ProbeMatches", "ProbeMatch");
        assert_eq!(parse_reply(SOURCE, &hostname_only)[0].onvif_xaddr.as_deref(), Some("http://camera.local/onvif"));
    }

    #[test]
    fn ignores_non_http_and_oversized_xaddrs() {
        let long = format!("http://192.0.2.10/{}", "a".repeat(MAX_XADDR_LEN));
        let data = matches(
            &[("urn:uuid:11111111-2222-3333-4444-555555555555", &format!("ftp://192.0.2.10/x {long}"), "")],
            "ProbeMatches",
            "ProbeMatch",
        );
        let found = parse_reply(SOURCE, &data);
        assert_eq!(found[0].onvif_xaddr, None);
        assert!(found[0].onvif_id.is_some());
    }

    #[test]
    fn decodes_percent_encoded_scope_labels() {
        let data = matches(
            &[(
                "urn:uuid:11111111-2222-3333-4444-555555555555",
                "http://192.0.2.10/onvif",
                "onvif://www.onvif.org/name/Front%20Door onvif://www.onvif.org/hardware/%ZZbad",
            )],
            "ProbeMatches",
            "ProbeMatch",
        );
        let found = parse_reply(SOURCE, &data);
        assert_eq!(found[0].name.as_deref(), Some("Front Door"));
        assert_eq!(found[0].hardware, None);
    }

    #[test]
    fn parses_hello_messages_from_a_device_rejoining_the_network() {
        let data = matches(
            &[("urn:uuid:11111111-2222-3333-4444-555555555555", "http://192.0.2.10/onvif/device_service", "")],
            "Hello",
            "Hello",
        );
        let envelope = String::from_utf8(data).unwrap().replace("<d:Hello><d:Hello>", "<d:Hello>").replace("</d:Hello></d:Hello>", "</d:Hello>");
        let found = parse_reply(SOURCE, envelope.as_bytes());
        assert_eq!(found.len(), 1);
    }

    #[test]
    fn returns_every_match_in_one_datagram_up_to_the_bound() {
        let entries: Vec<(String, String)> = (0..12)
            .map(|index| (format!("urn:uuid:00000000-0000-0000-0000-0000000000{index:02}"), format!("http://192.0.2.{}/onvif", index + 1)))
            .collect();
        let borrowed: Vec<(&str, &str, &str)> = entries.iter().map(|(a, x)| (a.as_str(), x.as_str(), "")).collect();
        let data = matches(&borrowed, "ProbeMatches", "ProbeMatch");
        let found = parse_reply(SOURCE, &data);
        assert_eq!(found.len(), MAX_ONVIF_MATCHES);
        assert_ne!(found[0].onvif_id, found[1].onvif_id);
    }

    #[test]
    fn skips_matches_without_identity_or_address() {
        let data = matches(&[("", "", "onvif://www.onvif.org/name/X")], "ProbeMatches", "ProbeMatch");
        assert!(parse_reply(SOURCE, &data).is_empty());
    }

    #[test]
    fn rejects_non_soap_documents_and_hostile_markup() {
        assert!(parse_reply(SOURCE, b"<html><body>hi</body></html>").is_empty());
        assert!(parse_reply(SOURCE, b"not xml at all").is_empty());
        assert!(parse_reply(SOURCE, b"").is_empty());
        let hostile = b"<!DOCTYPE s [<!ENTITY a \"b\">]><s:Envelope xmlns:s=\"x\"><s:Body/></s:Envelope>";
        assert!(parse_reply(SOURCE, hostile).is_empty());
        let truncated = matches(&[("urn:uuid:11111111-2222-3333-4444-555555555555", "http://192.0.2.10/onvif", "")], "ProbeMatches", "ProbeMatch");
        assert!(parse_reply(SOURCE, &truncated[..truncated.len() - 20]).is_empty());
        assert!(parse_reply(SOURCE, &vec![b'<'; MAX_ONVIF_DATAGRAM + 1]).is_empty());
        let data = matches(&[("urn:uuid:11111111-2222-3333-4444-555555555555", "http://192.0.2.10/onvif", "")], "ProbeMatches", "ProbeMatch");
        assert!(parse_reply(Endpoint { ip: [239, 255, 255, 250], port: 3702 }, &data).is_empty());
    }

    #[test]
    fn nested_probe_match_elements_do_not_overwrite_the_outer_identity() {
        let xml = format!(
            "<s:Envelope {NAMESPACES}><s:Body><d:ProbeMatches><d:ProbeMatch><a:EndpointReference><a:Address>urn:uuid:11111111-2222-3333-4444-555555555555</a:Address></a:EndpointReference><d:XAddrs>http://192.0.2.10/x</d:XAddrs><d:ProbeMatch><a:EndpointReference><a:Address>urn:uuid:99999999-2222-3333-4444-555555555555</a:Address></a:EndpointReference></d:ProbeMatch></d:ProbeMatch></d:ProbeMatches></s:Body></s:Envelope>"
        );
        let found = parse_reply(SOURCE, xml.as_bytes());
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].onvif_id.as_deref(), Some("urn:uuid:11111111-2222-3333-4444-555555555555"));
    }
}
