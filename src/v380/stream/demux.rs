use super::annexb::{contains_idr, leading_start_code};
use super::assembler::{Assembler, Completed};
use super::frame::{MediaFrame, is_audio_type, is_key_type, is_video_type, parse_inner_header};
use super::packet::{Fragment, PacketReader, ReaderError, ReaderStats};
use crate::v380::limits::{INNER_HEADER_LEN, MAX_AUDIO_FRAME, MAX_VIDEO_FRAME};

#[derive(Debug, Clone, PartialEq)]
pub enum Delivery {
    Video(MediaFrame),
    Audio(MediaFrame),
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct DemuxStats {
    pub video_frames: u64,
    pub key_frames: u64,
    pub audio_frames: u64,
    pub incomplete_frames: u64,
    pub rejected_frames: u64,
    pub rejected_video: u64,
    pub dropped_before_key: u64,
    pub ignored_fragments: u64,
    pub reader: ReaderStats,
}

#[derive(Debug)]
pub struct Demux {
    reader: PacketReader,
    video: Assembler,
    audio: Assembler,
    await_key: bool,
    stats: DemuxStats,
}

impl Default for Demux {
    fn default() -> Self {
        Self::new()
    }
}

impl Demux {
    pub fn new() -> Self {
        Self {
            reader: PacketReader::new(),
            video: Assembler::new(MAX_VIDEO_FRAME),
            audio: Assembler::new(MAX_AUDIO_FRAME),
            await_key: true,
            stats: DemuxStats::default(),
        }
    }

    pub fn stats(&self) -> DemuxStats {
        DemuxStats { reader: self.reader.stats(), ..self.stats }
    }

    pub fn awaiting_key(&self) -> bool {
        self.await_key
    }

    pub fn require_key(&mut self) {
        self.await_key = true;
    }

    pub fn buffered(&self) -> usize {
        self.reader.buffered()
    }

    pub fn reset(&mut self) {
        self.reader.reset();
        self.video.reset();
        self.audio.reset();
        self.await_key = true;
    }

    pub fn feed(
        &mut self,
        data: &[u8],
        arrival_ms: f64,
        sink: &mut impl FnMut(Delivery) -> bool,
    ) -> Result<(), ReaderError> {
        let Self { reader, video, audio, await_key, stats } = self;
        let result = reader.feed(data, |fragment| {
            route(fragment, arrival_ms, video, audio, await_key, stats, sink);
        });
        if result.is_err() {
            video.reset();
            audio.reset();
            *await_key = true;
        }
        result
    }
}

fn route(
    fragment: Fragment<'_>,
    arrival_ms: f64,
    video: &mut Assembler,
    audio: &mut Assembler,
    await_key: &mut bool,
    stats: &mut DemuxStats,
    sink: &mut impl FnMut(Delivery) -> bool,
) {
    if is_video_type(fragment.packet_type) {
        let step = video.push(&fragment);
        if step.abandoned {
            stats.incomplete_frames += 1;
            *await_key = true;
        }
        if let Some(completed) = step.completed {
            deliver_video(completed, arrival_ms, await_key, stats, sink);
        }
    } else if is_audio_type(fragment.packet_type) {
        let step = audio.push(&fragment);
        if step.abandoned {
            stats.incomplete_frames += 1;
        }
        if let Some(completed) = step.completed {
            deliver_audio(completed, arrival_ms, stats, sink);
        }
    } else {
        stats.ignored_fragments += 1;
    }
}

fn deliver_video(
    completed: Completed,
    arrival_ms: f64,
    await_key: &mut bool,
    stats: &mut DemuxStats,
    sink: &mut impl FnMut(Delivery) -> bool,
) {
    let Completed { packet_type, mut data } = completed;
    let Some(header) = parse_inner_header(&data) else {
        stats.rejected_frames += 1;
        stats.rejected_video += 1;
        *await_key = true;
        return;
    };
    data.drain(..INNER_HEADER_LEN);
    let Some(start) = leading_start_code(&data) else {
        stats.rejected_frames += 1;
        stats.rejected_video += 1;
        *await_key = true;
        return;
    };
    if start > 0 {
        data.drain(..start);
    }
    let key = is_key_type(packet_type) || contains_idr(&data);
    if *await_key && !key {
        stats.dropped_before_key += 1;
        return;
    }
    stats.video_frames += 1;
    if key {
        stats.key_frames += 1;
        *await_key = false;
    }
    let frame = MediaFrame {
        packet_type,
        key,
        frame_id: header.frame_id,
        frame_kind: header.frame_kind,
        frame_rate: header.frame_rate,
        timestamp: header.timestamp,
        arrival_ms,
        data,
    };
    if !sink(Delivery::Video(frame)) {
        *await_key = true;
    }
}

fn deliver_audio(
    completed: Completed,
    arrival_ms: f64,
    stats: &mut DemuxStats,
    sink: &mut impl FnMut(Delivery) -> bool,
) {
    let Completed { packet_type, mut data } = completed;
    if data.len() <= INNER_HEADER_LEN {
        stats.rejected_frames += 1;
        return;
    }
    let Some(header) = parse_inner_header(&data) else {
        stats.rejected_frames += 1;
        return;
    };
    data.drain(..INNER_HEADER_LEN);
    stats.audio_frames += 1;
    let frame = MediaFrame {
        packet_type,
        key: false,
        frame_id: header.frame_id,
        frame_kind: header.frame_kind,
        frame_rate: header.frame_rate,
        timestamp: header.timestamp,
        arrival_ms,
        data,
    };
    sink(Delivery::Audio(frame));
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use crate::v380::limits::MAX_FRAGMENT_PAYLOAD;

    pub fn fragment_bytes(packet_type: u8, total: u16, index: u16, payload: &[u8]) -> Vec<u8> {
        let mut bytes = vec![0x7F, packet_type, 0];
        bytes.extend_from_slice(&total.to_le_bytes());
        bytes.extend_from_slice(&index.to_le_bytes());
        bytes.extend_from_slice(&(payload.len() as u16).to_le_bytes());
        bytes.extend_from_slice(&[0, 0, 0]);
        bytes.extend_from_slice(payload);
        bytes
    }

    pub fn inner(frame_id: u32, kind: u16, rate: u16, timestamp: u64, body: &[u8]) -> Vec<u8> {
        let mut data = Vec::new();
        data.extend_from_slice(&frame_id.to_le_bytes());
        data.extend_from_slice(&kind.to_le_bytes());
        data.extend_from_slice(&rate.to_le_bytes());
        data.extend_from_slice(&timestamp.to_le_bytes());
        data.extend_from_slice(body);
        data
    }

    pub fn frame_packets(packet_type: u8, frame: &[u8], piece: usize) -> Vec<u8> {
        let pieces: Vec<&[u8]> = frame.chunks(piece).collect();
        let total = pieces.len() as u16;
        let mut bytes = Vec::new();
        for (index, part) in pieces.iter().enumerate() {
            bytes.extend(fragment_bytes(packet_type, total, index as u16, part));
        }
        bytes
    }

    fn collect(demux: &mut Demux, data: &[u8], arrival: f64) -> Vec<Delivery> {
        let mut out = Vec::new();
        demux
            .feed(data, arrival, &mut |delivery| {
                out.push(delivery);
                true
            })
            .unwrap();
        out
    }

    const KEY_BODY: [u8; 12] = [0, 0, 0, 1, 0x65, 1, 2, 3, 4, 5, 6, 7];
    const DELTA_BODY: [u8; 10] = [0, 0, 0, 1, 0x41, 1, 2, 3, 4, 5];

    #[test]
    fn delivers_a_key_frame_with_preserved_metadata() {
        let mut demux = Demux::new();
        let frame = inner(42, 5, 25, 9_000_000_000_001, &KEY_BODY);
        let out = collect(&mut demux, &frame_packets(0x32, &frame, 7), 1234.5);
        assert_eq!(out.len(), 1);
        let Delivery::Video(video) = &out[0] else { panic!("expected video") };
        assert_eq!(video.packet_type, 0x32);
        assert!(video.key);
        assert_eq!(video.frame_id, 42);
        assert_eq!(video.frame_kind, 5);
        assert_eq!(video.frame_rate, 25);
        assert_eq!(video.timestamp, 9_000_000_000_001);
        assert_eq!(video.arrival_ms, 1234.5);
        assert_eq!(video.data, KEY_BODY.to_vec());
        assert!(!demux.awaiting_key());
    }

    #[test]
    fn drops_delta_frames_until_the_first_key_frame() {
        let mut demux = Demux::new();
        let delta = inner(1, 0, 25, 1, &DELTA_BODY);
        assert!(collect(&mut demux, &frame_packets(0x33, &delta, 100), 0.0).is_empty());
        assert_eq!(demux.stats().dropped_before_key, 1);
        let key = inner(2, 0, 25, 2, &KEY_BODY);
        assert_eq!(collect(&mut demux, &frame_packets(0x32, &key, 100), 0.0).len(), 1);
        assert_eq!(collect(&mut demux, &frame_packets(0x33, &delta, 100), 0.0).len(), 1);
        assert_eq!(demux.stats().video_frames, 2);
        assert_eq!(demux.stats().key_frames, 1);
    }

    #[test]
    fn recognizes_an_idr_slice_even_when_the_packet_type_says_delta() {
        let mut demux = Demux::new();
        let frame = inner(1, 0, 25, 1, &KEY_BODY);
        let out = collect(&mut demux, &frame_packets(0x01, &frame, 100), 0.0);
        let Delivery::Video(video) = &out[0] else { panic!("expected video") };
        assert!(video.key);
    }

    #[test]
    fn trims_bytes_before_the_start_code() {
        let mut demux = Demux::new();
        let mut body = vec![9, 9, 9];
        body.extend_from_slice(&KEY_BODY);
        let frame = inner(1, 0, 25, 1, &body);
        let out = collect(&mut demux, &frame_packets(0x00, &frame, 100), 0.0);
        let Delivery::Video(video) = &out[0] else { panic!("expected video") };
        assert_eq!(video.data, KEY_BODY.to_vec());
    }

    #[test]
    fn rejects_frames_without_a_start_code_and_waits_for_a_key_frame() {
        let mut demux = Demux::new();
        let key = inner(1, 0, 25, 1, &KEY_BODY);
        collect(&mut demux, &frame_packets(0x00, &key, 100), 0.0);
        let bad = inner(2, 0, 25, 2, &[1, 2, 3, 4, 5, 6, 7, 8]);
        assert!(collect(&mut demux, &frame_packets(0x01, &bad, 100), 0.0).is_empty());
        assert_eq!(demux.stats().rejected_frames, 1);
        assert!(demux.awaiting_key());
        let delta = inner(3, 0, 25, 3, &DELTA_BODY);
        assert!(collect(&mut demux, &frame_packets(0x01, &delta, 100), 0.0).is_empty());
        assert_eq!(collect(&mut demux, &frame_packets(0x00, &key, 100), 0.0).len(), 1);
    }

    #[test]
    fn rejects_frames_shorter_than_the_inner_header() {
        let mut demux = Demux::new();
        let out = collect(&mut demux, &frame_packets(0x00, &[1u8; 15], 100), 0.0);
        assert!(out.is_empty());
        assert_eq!(demux.stats().rejected_frames, 1);
    }

    #[test]
    fn a_lost_fragment_discards_the_frame_and_requires_a_new_key_frame() {
        let mut demux = Demux::new();
        let key = inner(1, 0, 25, 1, &[&[0, 0, 0, 1, 0x65][..], &[7u8; 60]].concat());
        collect(&mut demux, &frame_packets(0x00, &key, 20), 0.0);
        let delta = inner(2, 0, 25, 2, &[&[0, 0, 0, 1, 0x41][..], &[7u8; 60]].concat());
        let mut packets = frame_packets(0x01, &delta, 20);
        let first = 12 + 20;
        packets.drain(first..first + 12 + 20);
        assert!(collect(&mut demux, &packets, 0.0).is_empty());
        assert_eq!(demux.stats().incomplete_frames, 1);
        assert!(demux.awaiting_key());
        let next = inner(3, 0, 25, 3, &DELTA_BODY);
        assert!(collect(&mut demux, &frame_packets(0x01, &next, 100), 0.0).is_empty());
        assert_eq!(demux.stats().dropped_before_key, 1);
        let recovery = inner(4, 0, 25, 4, &KEY_BODY);
        assert_eq!(collect(&mut demux, &frame_packets(0x00, &recovery, 100), 0.0).len(), 1);
    }

    #[test]
    fn splits_at_every_offset_give_identical_deliveries() {
        let key = inner(1, 0, 25, 11, &[&[0, 0, 0, 1, 0x65][..], &[3u8; 50]].concat());
        let delta = inner(2, 0, 25, 12, &[&[0, 0, 0, 1, 0x41][..], &[4u8; 33]].concat());
        let audio = inner(3, 1, 8, 13, &[6u8; 21]);
        let mut stream = frame_packets(0x00, &key, 16);
        stream.extend(frame_packets(0x1A, &audio, 9));
        stream.extend(frame_packets(0x01, &delta, 16));
        let whole = collect(&mut Demux::new(), &stream, 5.0);
        assert_eq!(whole.len(), 3);
        for split in 0..=stream.len() {
            let mut demux = Demux::new();
            let mut got = collect(&mut demux, &stream[..split], 5.0);
            got.extend(collect(&mut demux, &stream[split..], 5.0));
            assert_eq!(got, whole, "split at {split}");
        }
    }

    #[test]
    fn interleaved_audio_does_not_disturb_video_assembly() {
        let mut demux = Demux::new();
        let key = inner(1, 0, 25, 1, &[&[0, 0, 0, 1, 0x65][..], &[3u8; 40]].concat());
        let audio = inner(9, 0, 8, 2, &[5u8; 10]);
        let video_packets: Vec<Vec<u8>> = key
            .chunks(20)
            .enumerate()
            .map(|(index, part)| fragment_bytes(0x00, 3, index as u16, part))
            .collect();
        let mut stream = video_packets[0].clone();
        stream.extend(frame_packets(0x16, &audio, 100));
        stream.extend(video_packets[1].clone());
        stream.extend(video_packets[2].clone());
        let out = collect(&mut demux, &stream, 0.0);
        assert_eq!(out.len(), 2);
        assert!(matches!(out[0], Delivery::Audio(_)));
        assert!(matches!(out[1], Delivery::Video(_)));
    }

    #[test]
    fn audio_returns_the_raw_payload_with_its_packet_type() {
        let mut demux = Demux::new();
        let raw: Vec<u8> = (0..40u8).collect();
        for packet_type in [0x16u8, 0x1A] {
            let frame = inner(5, 2, 8, 77, &raw);
            let out = collect(&mut demux, &frame_packets(packet_type, &frame, 17), 3.0);
            let Delivery::Audio(audio) = &out[0] else { panic!("expected audio") };
            assert_eq!(audio.packet_type, packet_type);
            assert_eq!(audio.data, raw);
            assert_eq!(audio.timestamp, 77);
            assert!(!audio.key);
        }
        assert_eq!(demux.stats().audio_frames, 2);
    }

    #[test]
    fn audio_does_not_need_a_key_frame_and_tiny_audio_is_rejected() {
        let mut demux = Demux::new();
        let audio = inner(1, 0, 8, 1, &[1]);
        assert_eq!(collect(&mut demux, &frame_packets(0x16, &audio, 100), 0.0).len(), 1);
        assert!(collect(&mut demux, &frame_packets(0x16, &[0u8; 16], 100), 0.0).is_empty());
        assert_eq!(demux.stats().rejected_frames, 1);
    }

    #[test]
    fn ignores_unknown_packet_types() {
        let mut demux = Demux::new();
        let out = collect(&mut demux, &frame_packets(0x55, &[1u8; 30], 10), 0.0);
        assert!(out.is_empty());
        assert_eq!(demux.stats().ignored_fragments, 3);
    }

    #[test]
    fn oversized_video_frames_are_dropped_and_bounded() {
        let mut demux = Demux::new();
        let mut stream = Vec::new();
        let pieces = MAX_VIDEO_FRAME / MAX_FRAGMENT_PAYLOAD + 3;
        let payload = vec![1u8; MAX_FRAGMENT_PAYLOAD];
        let mut delivered = 0;
        for index in 0..pieces {
            stream.extend(fragment_bytes(0x00, pieces as u16, index as u16, &payload));
            demux
                .feed(&stream, 0.0, &mut |_| {
                    delivered += 1;
                    true
                })
                .unwrap();
            stream.clear();
            assert!(demux.buffered() <= MAX_FRAGMENT_PAYLOAD + 12);
        }
        assert_eq!(delivered, 0);
        assert!(demux.stats().incomplete_frames >= 1);
        assert!(demux.awaiting_key());
    }

    #[test]
    fn sink_refusal_requires_a_new_key_frame() {
        let mut demux = Demux::new();
        let key = inner(1, 0, 25, 1, &KEY_BODY);
        demux.feed(&frame_packets(0x00, &key, 100), 0.0, &mut |_| false).unwrap();
        assert!(demux.awaiting_key());
    }

    #[test]
    fn desync_resets_assembly_state() {
        let mut demux = Demux::new();
        let key = inner(1, 0, 25, 1, &KEY_BODY);
        collect(&mut demux, &frame_packets(0x00, &key, 100), 0.0);
        let result = demux.feed(&vec![0xAA; 70_000], 0.0, &mut |_| true);
        assert_eq!(result, Err(ReaderError::Desync));
        assert!(demux.awaiting_key());
        assert_eq!(demux.buffered(), 0);
    }

    #[test]
    fn reset_clears_partial_frames_for_a_retry() {
        let mut demux = Demux::new();
        let key = inner(1, 0, 25, 1, &[&[0, 0, 0, 1, 0x65][..], &[3u8; 40]].concat());
        let packets = frame_packets(0x00, &key, 20);
        demux.feed(&packets[..40], 0.0, &mut |_| true).unwrap();
        demux.reset();
        assert_eq!(demux.buffered(), 0);
        let out = collect(&mut demux, &frame_packets(0x00, &key, 20), 0.0);
        assert_eq!(out.len(), 1);
    }
}
