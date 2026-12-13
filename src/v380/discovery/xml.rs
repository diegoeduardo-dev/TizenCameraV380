use crate::v380::limits::MAX_XML_DEPTH;

const MAX_ELEMENTS: usize = 1500;
const MAX_TEXT: usize = 8192;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum XmlError {
    Malformed,
    Forbidden,
    TooDeep,
    TooLarge,
}

pub enum Event<'a> {
    Start(&'a [&'a [u8]]),
    End(&'a [&'a [u8]]),
    Text(&'a [&'a [u8]], String),
}

fn local_name(name: &[u8]) -> &[u8] {
    match name.iter().rposition(|byte| *byte == b':') {
        Some(index) => &name[index + 1..],
        None => name,
    }
}

fn valid_name(name: &[u8]) -> bool {
    !name.is_empty()
        && name
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.' | b':'))
}

fn find(data: &[u8], from: usize, needle: &[u8]) -> Option<usize> {
    if needle.is_empty() || data.len() < needle.len() || from > data.len() - needle.len() {
        return None;
    }
    (from..=data.len() - needle.len()).find(|index| &data[*index..*index + needle.len()] == needle)
}

fn tag_end(data: &[u8], from: usize) -> Option<usize> {
    let mut quote = 0u8;
    for index in from..data.len() {
        let byte = data[index];
        if quote != 0 {
            if byte == quote {
                quote = 0;
            }
        } else if byte == b'"' || byte == b'\'' {
            quote = byte;
        } else if byte == b'>' {
            return Some(index);
        }
    }
    None
}

fn decode_text(raw: &[u8]) -> Result<String, XmlError> {
    if raw.len() > MAX_TEXT {
        return Err(XmlError::TooLarge);
    }
    let text = String::from_utf8_lossy(raw);
    let mut out = String::with_capacity(text.len());
    let mut rest: &str = &text;
    while let Some(position) = rest.find('&') {
        out.push_str(&rest[..position]);
        rest = &rest[position..];
        let replacement = [("&amp;", '&'), ("&lt;", '<'), ("&gt;", '>'), ("&quot;", '"'), ("&apos;", '\'')]
            .iter()
            .find(|(entity, _)| rest.starts_with(entity));
        match replacement {
            Some((entity, character)) => {
                out.push(*character);
                rest = &rest[entity.len()..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    Ok(out)
}

pub fn scan(data: &[u8], mut handler: impl FnMut(Event<'_>)) -> Result<(), XmlError> {
    if find(data, 0, b"<!DOCTYPE").is_some() || find(data, 0, b"<!ENTITY").is_some() {
        return Err(XmlError::Forbidden);
    }
    let mut stack: Vec<&[u8]> = Vec::new();
    let mut position = 0usize;
    let mut elements = 0usize;
    while position < data.len() {
        let Some(open) = find(data, position, b"<") else {
            break;
        };
        if open > position && !stack.is_empty() {
            let text = decode_text(&data[position..open])?;
            if !text.trim().is_empty() {
                handler(Event::Text(&stack, text.trim().to_string()));
            }
        }
        if data[open..].starts_with(b"<?") {
            position = find(data, open + 2, b"?>").ok_or(XmlError::Malformed)? + 2;
            continue;
        }
        if data[open..].starts_with(b"<!--") {
            position = find(data, open + 4, b"-->").ok_or(XmlError::Malformed)? + 3;
            continue;
        }
        if data[open..].starts_with(b"<!") {
            return Err(XmlError::Forbidden);
        }
        let end = tag_end(data, open + 1).ok_or(XmlError::Malformed)?;
        let inner = &data[open + 1..end];
        position = end + 1;
        if let Some(closing) = inner.strip_prefix(b"/") {
            let name = local_name(closing.split(|byte| byte.is_ascii_whitespace()).next().unwrap_or(&[]));
            if stack.last().copied() != Some(name) {
                return Err(XmlError::Malformed);
            }
            handler(Event::End(&stack));
            stack.pop();
            continue;
        }
        let self_closing = inner.ends_with(b"/");
        let body = if self_closing { &inner[..inner.len() - 1] } else { inner };
        let raw_name = body.split(|byte| byte.is_ascii_whitespace()).next().unwrap_or(&[]);
        if !valid_name(raw_name) {
            return Err(XmlError::Malformed);
        }
        elements += 1;
        if elements > MAX_ELEMENTS {
            return Err(XmlError::TooLarge);
        }
        if stack.len() >= MAX_XML_DEPTH {
            return Err(XmlError::TooDeep);
        }
        stack.push(local_name(raw_name));
        handler(Event::Start(&stack));
        if self_closing {
            handler(Event::End(&stack));
            stack.pop();
        }
    }
    if stack.is_empty() { Ok(()) } else { Err(XmlError::Malformed) }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn texts(xml: &str) -> Result<Vec<(String, String)>, XmlError> {
        let mut found = Vec::new();
        scan(xml.as_bytes(), |event| {
            if let Event::Text(path, text) = event {
                let joined = path.iter().map(|part| String::from_utf8_lossy(part).into_owned()).collect::<Vec<_>>().join("/");
                found.push((joined, text));
            }
        })?;
        Ok(found)
    }

    #[test]
    fn strips_namespace_prefixes_and_reports_paths() {
        let found = texts("<?xml version=\"1.0\"?><a:Root xmlns:a=\"u\"><a:Child>hello</a:Child></a:Root>").unwrap();
        assert_eq!(found, vec![("Root/Child".to_string(), "hello".to_string())]);
    }

    #[test]
    fn decodes_predefined_entities_and_keeps_unknown_ones_literal() {
        let found = texts("<r><t>a&amp;b &lt;c&gt; &quot;d&quot; &apos;e&apos; &unknown;</t></r>").unwrap();
        assert_eq!(found[0].1, "a&b <c> \"d\" 'e' &unknown;");
    }

    #[test]
    fn handles_comments_self_closing_tags_and_gt_inside_attributes() {
        let found = texts("<r><!-- note --><x a=\"1>2\"/><t b='>'>v</t></r>").unwrap();
        assert_eq!(found, vec![("r/t".to_string(), "v".to_string())]);
    }

    #[test]
    fn rejects_doctype_entities_and_cdata() {
        assert_eq!(texts("<!DOCTYPE r [<!ENTITY x \"y\">]><r>&x;</r>"), Err(XmlError::Forbidden));
        assert_eq!(texts("<r><![CDATA[x]]></r>"), Err(XmlError::Forbidden));
        assert_eq!(texts("<r><!ENTITY a \"b\"></r>"), Err(XmlError::Forbidden));
    }

    #[test]
    fn rejects_mismatched_unterminated_and_invalid_markup() {
        assert_eq!(texts("<a><b></a></b>"), Err(XmlError::Malformed));
        assert_eq!(texts("<a><b>x</b>"), Err(XmlError::Malformed));
        assert_eq!(texts("<a><b x=\"1>x</b></a>"), Err(XmlError::Malformed));
        assert_eq!(texts("<a><1 b></a>"), Err(XmlError::Malformed));
        assert_eq!(texts("<a><!-- open</a>"), Err(XmlError::Malformed));
        assert_eq!(texts("<a></b>"), Err(XmlError::Malformed));
    }

    #[test]
    fn bounds_depth_text_and_element_count() {
        let deep = "<a>".repeat(MAX_XML_DEPTH + 1);
        assert_eq!(texts(&deep), Err(XmlError::TooDeep));
        let big = format!("<a>{}</a>", "x".repeat(MAX_TEXT + 1));
        assert_eq!(texts(&big), Err(XmlError::TooLarge));
        let many = format!("<a>{}</a>", "<b/>".repeat(MAX_ELEMENTS + 1));
        assert_eq!(texts(&many), Err(XmlError::TooLarge));
    }

    #[test]
    fn survives_random_markup_noise() {
        let mut state = 0x0BAD_C0DEu64;
        let alphabet = b"<>/?!-=\"' &;abAB:\n";
        for _ in 0..500 {
            let mut data = vec![0u8; 120];
            for byte in data.iter_mut() {
                state ^= state << 13;
                state ^= state >> 7;
                state ^= state << 17;
                *byte = alphabet[(state % alphabet.len() as u64) as usize];
            }
            let _ = scan(&data, |_| {});
        }
    }
}
