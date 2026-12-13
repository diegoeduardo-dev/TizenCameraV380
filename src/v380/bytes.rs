pub fn read_u16(data: &[u8], offset: usize) -> Option<u16> {
    let end = offset.checked_add(2)?;
    let raw: [u8; 2] = data.get(offset..end)?.try_into().ok()?;
    Some(u16::from_le_bytes(raw))
}

pub fn read_u32(data: &[u8], offset: usize) -> Option<u32> {
    let end = offset.checked_add(4)?;
    let raw: [u8; 4] = data.get(offset..end)?.try_into().ok()?;
    Some(u32::from_le_bytes(raw))
}

pub fn read_u64(data: &[u8], offset: usize) -> Option<u64> {
    let end = offset.checked_add(8)?;
    let raw: [u8; 8] = data.get(offset..end)?.try_into().ok()?;
    Some(u64::from_le_bytes(raw))
}

pub fn write_u16(data: &mut [u8], offset: usize, value: u16) {
    data[offset..offset + 2].copy_from_slice(&value.to_le_bytes());
}

pub fn write_u32(data: &mut [u8], offset: usize, value: u32) {
    data[offset..offset + 4].copy_from_slice(&value.to_le_bytes());
}

pub fn wipe(data: &mut [u8]) {
    for byte in data.iter_mut() {
        unsafe { core::ptr::write_volatile(byte, 0) };
    }
    core::sync::atomic::compiler_fence(core::sync::atomic::Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_little_endian_values() {
        let data = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
        assert_eq!(read_u16(&data, 0), Some(0x0201));
        assert_eq!(read_u32(&data, 1), Some(0x05040302));
        assert_eq!(read_u64(&data, 2), Some(0x0a09080706050403));
    }

    #[test]
    fn rejects_out_of_range_reads() {
        let data = [0u8; 4];
        assert_eq!(read_u16(&data, 3), None);
        assert_eq!(read_u32(&data, 1), None);
        assert_eq!(read_u64(&data, 0), None);
        assert_eq!(read_u32(&data, usize::MAX), None);
    }

    #[test]
    fn writes_little_endian_values() {
        let mut data = [0u8; 6];
        write_u16(&mut data, 0, 0xABCD);
        write_u32(&mut data, 2, 0x01020304);
        assert_eq!(data, [0xCD, 0xAB, 0x04, 0x03, 0x02, 0x01]);
    }

    #[test]
    fn wipe_zeroes_everything() {
        let mut data = vec![7u8; 33];
        wipe(&mut data);
        assert!(data.iter().all(|byte| *byte == 0));
    }
}
