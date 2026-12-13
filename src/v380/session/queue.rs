use std::collections::VecDeque;

use super::output::Output;
use crate::v380::limits::{MAX_QUEUED_MEDIA_BYTES, MAX_QUEUED_MEDIA_ITEMS};
use crate::v380::stream::Delivery;

#[derive(Debug, Default)]
pub struct OutputQueue {
    items: VecDeque<Output>,
    media_bytes: usize,
    media_items: usize,
    overflows: u64,
}

impl OutputQueue {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn len(&self) -> usize {
        self.items.len()
    }

    pub fn is_empty(&self) -> bool {
        self.items.is_empty()
    }

    pub fn overflows(&self) -> u64 {
        self.overflows
    }

    pub fn media_bytes(&self) -> usize {
        self.media_bytes
    }

    pub fn front(&self) -> Option<&Output> {
        self.items.front()
    }

    pub fn push_control(&mut self, output: Output) {
        self.items.push_back(output);
    }

    pub fn pop(&mut self) -> Option<Output> {
        let output = self.items.pop_front()?;
        if output.is_media() {
            self.media_bytes -= output.media_len();
            self.media_items -= 1;
        }
        Some(output)
    }

    pub fn push_media(&mut self, delivery: Delivery) -> bool {
        let (output, is_video, is_key) = match delivery {
            Delivery::Video(frame) => {
                let key = frame.key;
                (Output::Video(frame), true, key)
            }
            Delivery::Audio(frame) => (Output::Audio(frame), false, false),
        };
        let size = output.media_len();
        let full = self.media_items >= MAX_QUEUED_MEDIA_ITEMS
            || self.media_bytes + size > MAX_QUEUED_MEDIA_BYTES;
        if full {
            self.overflows += 1;
            if !is_video {
                return true;
            }
            self.flush_media();
            if !is_key {
                return false;
            }
        }
        self.media_bytes += size;
        self.media_items += 1;
        self.items.push_back(output);
        true
    }

    fn flush_media(&mut self) {
        self.items.retain(|item| !item.is_media());
        self.media_bytes = 0;
        self.media_items = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::v380::session::state::State;
    use crate::v380::stream::MediaFrame;

    fn frame(size: usize, key: bool) -> MediaFrame {
        MediaFrame {
            packet_type: if key { 0 } else { 1 },
            key,
            frame_id: 0,
            frame_kind: 0,
            frame_rate: 0,
            timestamp: 0,
            arrival_ms: 0.0,
            data: vec![0; size],
        }
    }

    #[test]
    fn preserves_order_between_control_and_media() {
        let mut queue = OutputQueue::new();
        queue.push_control(Output::State { state: State::Streaming, reason: None, detail: 0 });
        assert!(queue.push_media(Delivery::Video(frame(10, true))));
        assert!(queue.push_media(Delivery::Audio(frame(4, false))));
        assert_eq!(queue.media_bytes(), 14);
        assert!(matches!(queue.pop(), Some(Output::State { .. })));
        assert!(matches!(queue.pop(), Some(Output::Video(_))));
        assert!(matches!(queue.pop(), Some(Output::Audio(_))));
        assert_eq!(queue.media_bytes(), 0);
        assert!(queue.pop().is_none());
    }

    #[test]
    fn overflow_flushes_media_keeps_control_and_accepts_a_key_frame() {
        let mut queue = OutputQueue::new();
        queue.push_control(Output::State { state: State::Streaming, reason: None, detail: 0 });
        for _ in 0..(MAX_QUEUED_MEDIA_BYTES / (1 << 20)) {
            assert!(queue.push_media(Delivery::Video(frame(1 << 20, true))));
        }
        assert!(queue.push_media(Delivery::Video(frame(1 << 20, true))));
        assert_eq!(queue.overflows(), 1);
        assert_eq!(queue.media_bytes(), 1 << 20);
        assert!(matches!(queue.front(), Some(Output::State { .. })));
        assert_eq!(queue.len(), 2);
    }

    #[test]
    fn overflow_refuses_a_delta_frame_after_flushing() {
        let mut queue = OutputQueue::new();
        for _ in 0..(MAX_QUEUED_MEDIA_BYTES / (1 << 20)) {
            queue.push_media(Delivery::Video(frame(1 << 20, true)));
        }
        assert!(!queue.push_media(Delivery::Video(frame(10, false))));
        assert_eq!(queue.media_bytes(), 0);
        assert!(queue.is_empty());
    }

    #[test]
    fn audio_overflow_drops_only_the_audio_frame() {
        let mut queue = OutputQueue::new();
        for _ in 0..(MAX_QUEUED_MEDIA_BYTES / (1 << 20)) {
            queue.push_media(Delivery::Video(frame(1 << 20, true)));
        }
        let before = queue.len();
        assert!(queue.push_media(Delivery::Audio(frame(10, false))));
        assert_eq!(queue.len(), before);
        assert_eq!(queue.overflows(), 1);
    }

    #[test]
    fn item_count_is_bounded() {
        let mut queue = OutputQueue::new();
        for _ in 0..MAX_QUEUED_MEDIA_ITEMS {
            assert!(queue.push_media(Delivery::Audio(frame(1, false))));
        }
        assert!(queue.push_media(Delivery::Audio(frame(1, false))));
        assert_eq!(queue.len(), MAX_QUEUED_MEDIA_ITEMS);
    }
}
