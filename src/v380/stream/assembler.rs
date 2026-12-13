use super::packet::Fragment;

#[derive(Debug)]
pub struct Completed {
    pub packet_type: u8,
    pub data: Vec<u8>,
}

#[derive(Debug, Default)]
pub struct Push {
    pub abandoned: bool,
    pub completed: Option<Completed>,
}

#[derive(Debug)]
pub struct Assembler {
    max_bytes: usize,
    active: bool,
    packet_type: u8,
    total: u16,
    next: u16,
    buffer: Vec<u8>,
}

impl Assembler {
    pub fn new(max_bytes: usize) -> Self {
        Self { max_bytes, active: false, packet_type: 0, total: 0, next: 0, buffer: Vec::new() }
    }

    pub fn is_active(&self) -> bool {
        self.active
    }

    pub fn reset(&mut self) {
        self.active = false;
        self.buffer.clear();
    }

    pub fn push(&mut self, fragment: &Fragment<'_>) -> Push {
        let mut abandoned = false;
        if fragment.index == 0 {
            abandoned = self.active;
            self.active = true;
            self.packet_type = fragment.packet_type;
            self.total = fragment.total;
            self.next = 0;
            self.buffer.clear();
        } else if !(self.active
            && fragment.total == self.total
            && fragment.packet_type == self.packet_type
            && fragment.index == self.next)
        {
            let was_active = self.active;
            self.reset();
            return Push { abandoned: was_active, completed: None };
        }
        if self.buffer.len() + fragment.payload.len() > self.max_bytes {
            self.reset();
            return Push { abandoned: true, completed: None };
        }
        self.buffer.extend_from_slice(fragment.payload);
        self.next += 1;
        if fragment.index + 1 == fragment.total {
            self.active = false;
            let data = std::mem::take(&mut self.buffer);
            return Push {
                abandoned,
                completed: Some(Completed { packet_type: self.packet_type, data }),
            };
        }
        Push { abandoned, completed: None }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fragment(packet_type: u8, total: u16, index: u16, payload: &[u8]) -> Fragment<'_> {
        Fragment { packet_type, total, index, payload }
    }

    #[test]
    fn assembles_ordered_fragments() {
        let mut assembler = Assembler::new(100);
        assert!(assembler.push(&fragment(0, 3, 0, b"ab")).completed.is_none());
        assert!(assembler.push(&fragment(0, 3, 1, b"cd")).completed.is_none());
        let done = assembler.push(&fragment(0, 3, 2, b"e")).completed.unwrap();
        assert_eq!(done.data, b"abcde");
        assert_eq!(done.packet_type, 0);
        assert!(!assembler.is_active());
    }

    #[test]
    fn completes_single_fragment_frames() {
        let mut assembler = Assembler::new(100);
        let done = assembler.push(&fragment(0x16, 1, 0, b"zz")).completed.unwrap();
        assert_eq!(done.data, b"zz");
    }

    #[test]
    fn drops_the_frame_on_a_missing_fragment() {
        let mut assembler = Assembler::new(100);
        assembler.push(&fragment(0, 4, 0, b"a"));
        let step = assembler.push(&fragment(0, 4, 2, b"c"));
        assert!(step.abandoned && step.completed.is_none());
        assert!(!assembler.is_active());
        let late = assembler.push(&fragment(0, 4, 3, b"d"));
        assert!(!late.abandoned && late.completed.is_none());
    }

    #[test]
    fn restarts_when_a_new_frame_begins_mid_assembly() {
        let mut assembler = Assembler::new(100);
        assembler.push(&fragment(0, 3, 0, b"old"));
        let step = assembler.push(&fragment(1, 1, 0, b"new"));
        assert!(step.abandoned);
        assert_eq!(step.completed.unwrap().data, b"new");
    }

    #[test]
    fn rejects_mismatched_totals_and_types_mid_frame() {
        let mut assembler = Assembler::new(100);
        assembler.push(&fragment(0, 3, 0, b"a"));
        assert!(assembler.push(&fragment(0, 4, 1, b"b")).abandoned);
        assembler.push(&fragment(0, 3, 0, b"a"));
        assert!(assembler.push(&fragment(1, 3, 1, b"b")).abandoned);
    }

    #[test]
    fn rejects_duplicate_fragments() {
        let mut assembler = Assembler::new(100);
        assembler.push(&fragment(0, 3, 0, b"a"));
        assembler.push(&fragment(0, 3, 1, b"b"));
        let duplicate = assembler.push(&fragment(0, 3, 1, b"b"));
        assert!(duplicate.abandoned && duplicate.completed.is_none());
    }

    #[test]
    fn enforces_the_size_bound() {
        let mut assembler = Assembler::new(5);
        assembler.push(&fragment(0, 3, 0, b"abc"));
        let step = assembler.push(&fragment(0, 3, 1, b"def"));
        assert!(step.abandoned && step.completed.is_none());
        assert!(!assembler.is_active());
        let exact = Assembler::new(3).push(&fragment(0, 1, 0, b"abc"));
        assert!(exact.completed.is_some());
        assert!(Assembler::new(2).push(&fragment(0, 1, 0, b"abc")).completed.is_none());
    }

    #[test]
    fn handles_the_maximum_fragment_index() {
        let mut assembler = Assembler::new(100);
        let step = assembler.push(&fragment(0, u16::MAX, u16::MAX - 1, b"x"));
        assert!(step.completed.is_none());
        let first = assembler.push(&fragment(0, u16::MAX, 0, b"x"));
        assert!(first.completed.is_none() && assembler.is_active());
    }
}
