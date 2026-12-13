use crate::v380::bytes::read_u16;
use crate::v380::limits::{FRAGMENT_HEADER_LEN, MAX_FRAGMENT_PAYLOAD, MAX_RESYNC_BYTES, READ_CHUNK};

const FRAGMENT_MARKER: u8 = 0x7F;
const CONTROL_MARKERS: [u8; 2] = [0x1F, 0x6F];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Fragment<'a> {
    pub packet_type: u8,
    pub total: u16,
    pub index: u16,
    pub payload: &'a [u8],
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReaderError {
    Desync,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct ReaderStats {
    pub skipped_bytes: u64,
    pub control_frames: u64,
    pub empty_fragments: u64,
}

#[derive(Debug, Default)]
pub struct PacketReader {
    buffer: Vec<u8>,
    skipped_run: usize,
    stats: ReaderStats,
}

enum Header {
    Fragment { packet_type: u8, total: u16, index: u16, length: usize },
    Control,
    Invalid,
}

fn classify(header: &[u8]) -> Header {
    let marker = header[0];
    if CONTROL_MARKERS.contains(&marker) {
        return Header::Control;
    }
    if marker != FRAGMENT_MARKER {
        return Header::Invalid;
    }
    let (Some(total), Some(index), Some(length)) =
        (read_u16(header, 3), read_u16(header, 5), read_u16(header, 7))
    else {
        return Header::Invalid;
    };
    if total == 0 || index >= total || length as usize > MAX_FRAGMENT_PAYLOAD {
        return Header::Invalid;
    }
    Header::Fragment { packet_type: header[1], total, index, length: length as usize }
}

impl PacketReader {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn buffered(&self) -> usize {
        self.buffer.len()
    }

    pub fn stats(&self) -> ReaderStats {
        self.stats
    }

    pub fn reset(&mut self) {
        self.buffer.clear();
        self.skipped_run = 0;
    }

    pub fn feed(
        &mut self,
        data: &[u8],
        mut on_fragment: impl FnMut(Fragment<'_>),
    ) -> Result<(), ReaderError> {
        for chunk in data.chunks(READ_CHUNK) {
            self.buffer.extend_from_slice(chunk);
            self.drain(&mut on_fragment)?;
        }
        Ok(())
    }

    fn drain(&mut self, on_fragment: &mut impl FnMut(Fragment<'_>)) -> Result<(), ReaderError> {
        let mut position = 0usize;
        let mut failure = None;
        while self.buffer.len() - position >= FRAGMENT_HEADER_LEN {
            let header = &self.buffer[position..position + FRAGMENT_HEADER_LEN];
            match classify(header) {
                Header::Control => {
                    self.stats.control_frames += 1;
                    self.skipped_run = 0;
                    position += FRAGMENT_HEADER_LEN;
                }
                Header::Invalid => {
                    self.stats.skipped_bytes += 1;
                    self.skipped_run += 1;
                    position += 1;
                    if self.skipped_run > MAX_RESYNC_BYTES {
                        failure = Some(ReaderError::Desync);
                        break;
                    }
                }
                Header::Fragment { length: 0, .. } => {
                    self.stats.empty_fragments += 1;
                    self.skipped_run = 0;
                    position += FRAGMENT_HEADER_LEN;
                }
                Header::Fragment { packet_type, total, index, length } => {
                    let end = position + FRAGMENT_HEADER_LEN + length;
                    if self.buffer.len() < end {
                        break;
                    }
                    on_fragment(Fragment {
                        packet_type,
                        total,
                        index,
                        payload: &self.buffer[position + FRAGMENT_HEADER_LEN..end],
                    });
                    self.skipped_run = 0;
                    position = end;
                }
            }
        }
        self.buffer.drain(..position);
        match failure {
            Some(error) => {
                self.buffer.clear();
                Err(error)
            }
            None => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub fn fragment_bytes(packet_type: u8, total: u16, index: u16, payload: &[u8]) -> Vec<u8> {
        let mut bytes = vec![0x7F, packet_type, 0];
        bytes.extend_from_slice(&total.to_le_bytes());
        bytes.extend_from_slice(&index.to_le_bytes());
        bytes.extend_from_slice(&(payload.len() as u16).to_le_bytes());
        bytes.extend_from_slice(&[0, 0, 0]);
        bytes.extend_from_slice(payload);
        bytes
    }

    fn collect(reader: &mut PacketReader, data: &[u8]) -> Vec<(u8, u16, u16, Vec<u8>)> {
        let mut seen = Vec::new();
        reader
            .feed(data, |f| seen.push((f.packet_type, f.total, f.index, f.payload.to_vec())))
            .unwrap();
        seen
    }

    #[test]
    fn parses_back_to_back_fragments() {
        let mut data = fragment_bytes(0x00, 2, 0, b"abc");
        data.extend(fragment_bytes(0x00, 2, 1, b"de"));
        let seen = collect(&mut PacketReader::new(), &data);
        assert_eq!(
            seen,
            vec![(0x00, 2, 0, b"abc".to_vec()), (0x00, 2, 1, b"de".to_vec())]
        );
    }

    #[test]
    fn preserves_split_reads_at_every_offset() {
        let mut data = fragment_bytes(0x01, 3, 0, &[1u8; 40]);
        data.extend(fragment_bytes(0x01, 3, 1, &[2u8; 17]));
        data.extend(fragment_bytes(0x01, 3, 2, &[3u8; 5]));
        let whole = collect(&mut PacketReader::new(), &data);
        assert_eq!(whole.len(), 3);
        for split in 0..=data.len() {
            let mut reader = PacketReader::new();
            let mut seen = collect(&mut reader, &data[..split]);
            seen.extend(collect(&mut reader, &data[split..]));
            assert_eq!(seen, whole, "split at {split}");
            assert_eq!(reader.buffered(), 0);
        }
    }

    #[test]
    fn preserves_byte_by_byte_delivery() {
        let mut data = fragment_bytes(0x32, 1, 0, &[9u8; 300]);
        data.extend(fragment_bytes(0x16, 1, 0, &[8u8; 11]));
        let mut reader = PacketReader::new();
        let mut seen = Vec::new();
        for byte in &data {
            seen.extend(collect(&mut reader, std::slice::from_ref(byte)));
        }
        assert_eq!(seen.len(), 2);
        assert_eq!(seen[0].3.len(), 300);
        assert_eq!(seen[1].0, 0x16);
    }

    #[test]
    fn resynchronizes_after_garbage_bytes() {
        let mut data = vec![0xAA, 0xBB, 0xCC, 0x00, 0x11];
        data.extend(fragment_bytes(0x00, 1, 0, b"xyz"));
        let mut reader = PacketReader::new();
        let seen = collect(&mut reader, &data);
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].3, b"xyz".to_vec());
        assert_eq!(reader.stats().skipped_bytes, 5);
    }

    #[test]
    fn skips_headers_with_invalid_fields() {
        let mut bad_total = fragment_bytes(0x00, 0, 0, b"aa");
        let mut bad_index = fragment_bytes(0x00, 2, 2, b"bb");
        let mut too_long = fragment_bytes(0x00, 1, 0, b"cc");
        too_long[7..9].copy_from_slice(&20_001u16.to_le_bytes());
        let mut data = Vec::new();
        data.append(&mut bad_total);
        data.append(&mut bad_index);
        data.append(&mut too_long);
        data.extend(fragment_bytes(0x00, 1, 0, b"ok"));
        let seen = collect(&mut PacketReader::new(), &data);
        assert!(seen.iter().any(|item| item.3 == b"ok".to_vec()));
    }

    #[test]
    fn consumes_control_frames_and_empty_fragments() {
        let mut data = vec![0x1F; 12];
        data.extend(vec![0x6F; 12]);
        data.extend(fragment_bytes(0x00, 1, 0, &[]));
        data.extend(fragment_bytes(0x00, 1, 0, b"k"));
        let mut reader = PacketReader::new();
        let seen = collect(&mut reader, &data);
        assert_eq!(seen.len(), 1);
        assert_eq!(reader.stats().control_frames, 2);
        assert_eq!(reader.stats().empty_fragments, 1);
        assert_eq!(reader.stats().skipped_bytes, 0);
    }

    #[test]
    fn accepts_the_maximum_fragment_size_and_keeps_memory_bounded() {
        let data = fragment_bytes(0x00, 1, 0, &vec![5u8; MAX_FRAGMENT_PAYLOAD]);
        let mut reader = PacketReader::new();
        let seen = collect(&mut reader, &data);
        assert_eq!(seen.len(), 1);
        assert_eq!(reader.buffered(), 0);

        let mut partial = PacketReader::new();
        partial.feed(&data[..data.len() - 1], |_| {}).unwrap();
        assert!(partial.buffered() < MAX_FRAGMENT_PAYLOAD + FRAGMENT_HEADER_LEN);
    }

    #[test]
    fn reports_desync_after_too_much_garbage() {
        let mut reader = PacketReader::new();
        let garbage = vec![0xAAu8; MAX_RESYNC_BYTES + FRAGMENT_HEADER_LEN + 8];
        assert_eq!(reader.feed(&garbage, |_| {}), Err(ReaderError::Desync));
        assert_eq!(reader.buffered(), 0);
    }

    #[test]
    fn survives_pseudo_random_input_without_unbounded_growth() {
        let mut state = 0x1234_5678_9ABC_DEF0u64;
        let mut reader = PacketReader::new();
        for _ in 0..200 {
            let mut chunk = vec![0u8; 700];
            for byte in chunk.iter_mut() {
                state ^= state << 13;
                state ^= state >> 7;
                state ^= state << 17;
                *byte = if state % 11 == 0 { 0x7F } else { state as u8 };
            }
            let _ = reader.feed(&chunk, |_| {});
            assert!(reader.buffered() <= MAX_FRAGMENT_PAYLOAD + FRAGMENT_HEADER_LEN + READ_CHUNK);
        }
    }
}
