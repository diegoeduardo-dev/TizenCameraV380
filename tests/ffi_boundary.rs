mod common;

use tizen_camera_v380::ffi::*;
use tizen_camera_v380::{tizen_camera_v380_version, ffi};
use common::*;

fn u32_at(data: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(data[offset..offset + 4].try_into().unwrap())
}

fn new_session(random: [u8; 16], stall: u32) -> i32 {
    let ip = IP;
    unsafe {
        v380_session_new(
            ip.as_ptr(),
            8800,
            DEVICE_ID,
            USERNAME.as_ptr(),
            USERNAME.len() as u32,
            PASSWORD.as_ptr(),
            PASSWORD.len() as u32,
            random.as_ptr(),
            stall,
            0.0,
        )
    }
}

fn receive(handle: i32, conn: u32, data: &[u8], now: f64) -> i32 {
    unsafe { v380_session_receive(handle, conn, data.as_ptr(), data.len() as u32, now) }
}

#[derive(Debug, PartialEq)]
enum Item {
    Open(u8, [u8; 4], u16, u32),
    Send(u8, Vec<u8>),
    Close(u8),
    State(u8, u8, i32),
    Report(Vec<u8>),
    Video(Vec<u8>, Vec<u8>),
    Audio(Vec<u8>, Vec<u8>),
}

fn poll_all(handle: i32) -> Vec<Item> {
    let mut items = Vec::new();
    loop {
        let needed = v380_session_next_len(handle);
        assert!(needed >= 0);
        if needed == 0 {
            assert_eq!(unsafe { v380_session_poll(handle, [0u8; 1].as_mut_ptr(), 1) }, 0);
            return items;
        }
        let mut buffer = vec![0u8; needed as usize];
        let written = unsafe { v380_session_poll(handle, buffer.as_mut_ptr(), buffer.len() as u32) };
        assert_eq!(written, needed);
        let tag = buffer[0];
        let body_len = u32_at(&buffer, 1) as usize;
        assert_eq!(body_len + 5, buffer.len());
        let body = buffer[5..].to_vec();
        items.push(match tag {
            1 => Item::Open(body[0], body[1..5].try_into().unwrap(), u16::from_le_bytes([body[5], body[6]]), u32_at(&body, 7)),
            2 => Item::Send(body[0], body[1..].to_vec()),
            3 => Item::Close(body[0]),
            4 => Item::State(body[0], body[1], i32::from_le_bytes(body[2..6].try_into().unwrap())),
            5 => Item::Report(body),
            6 => Item::Video(body[..26].to_vec(), body[26..].to_vec()),
            7 => Item::Audio(body[..26].to_vec(), body[26..].to_vec()),
            other => panic!("unknown tag {other}"),
        });
    }
}

fn drive_to_streaming(handle: i32) -> Vec<Item> {
    let mut all = poll_all(handle);
    assert_eq!(v380_session_connected(handle, 1, 1.0), 0);
    all.extend(poll_all(handle));
    assert_eq!(receive(handle, 1, &auth_reply(1001), 2.0), 0);
    all.extend(poll_all(handle));
    assert_eq!(v380_session_connected(handle, 2, 3.0), 0);
    all.extend(poll_all(handle));
    assert_eq!(receive(handle, 2, &stream_reply(402), 4.0), 0);
    all.extend(poll_all(handle));
    assert_eq!(v380_session_state(handle), 5);
    all
}

#[test]
fn version_exports_are_stable() {
    assert_eq!(tizen_camera_v380_version(), 1);
    assert_eq!(ffi::v380_abi_version(), 1);
}

#[test]
fn alloc_and_free_validate_their_arguments() {
    assert!(v380_alloc(0).is_null());
    assert!(v380_alloc(MAX_ALLOCATION + 1).is_null());
    let pointer = v380_alloc(64);
    assert!(!pointer.is_null());
    let bytes = unsafe { core::slice::from_raw_parts(pointer, 64) };
    assert!(bytes.iter().all(|byte| *byte == 0));
    unsafe {
        v380_free(pointer, 64);
        v380_free(core::ptr::null_mut(), 64);
        v380_free(pointer, 0);
    }
}

#[test]
fn probes_encode_and_report_their_targets() {
    let mut out = [0u8; 2048];
    let length = unsafe { v380_probe_encode(1, core::ptr::null(), out.as_mut_ptr(), out.len() as u32) };
    assert_eq!(&out[..length as usize], b"NVDEVSEARCH^100");
    let random = [9u8; 16];
    let length = unsafe { v380_probe_encode(2, random.as_ptr(), out.as_mut_ptr(), out.len() as u32) };
    assert!(length > 300);
    assert!(std::str::from_utf8(&out[..length as usize]).unwrap().contains("NetworkVideoTransmitter"));
    assert_eq!(unsafe { v380_probe_encode(2, random.as_ptr(), out.as_mut_ptr(), 10) }, ERR_BUFFER_TOO_SMALL);
    assert_eq!(unsafe { v380_probe_encode(2, core::ptr::null(), out.as_mut_ptr(), out.len() as u32) }, ERR_INVALID_ARGUMENT);
    assert_eq!(unsafe { v380_probe_encode(9, random.as_ptr(), out.as_mut_ptr(), out.len() as u32) }, ERR_INVALID_ARGUMENT);

    let mut target = [0u8; 8];
    assert_eq!(unsafe { v380_probe_target(1, target.as_mut_ptr()) }, 8);
    assert_eq!(target, [255, 255, 255, 255, 0x18, 0x27, 0x19, 0x27]);
    assert_eq!(unsafe { v380_probe_target(2, target.as_mut_ptr()) }, 8);
    assert_eq!(target, [239, 255, 255, 250, 0x76, 0x0E, 0, 0]);
    assert_eq!(unsafe { v380_probe_target(3, target.as_mut_ptr()) }, ERR_INVALID_ARGUMENT);
    assert_eq!(unsafe { v380_probe_target(1, core::ptr::null_mut()) }, ERR_INVALID_ARGUMENT);
}

fn v380_datagram(mac: &str, id: &str) -> Vec<u8> {
    let mut fields = vec!["NVDEVRESULT", "100", mac, "192.0.2.10", "8800"];
    fields.extend(["x"; 7]);
    fields.push(id);
    fields.join("^").into_bytes()
}

fn onvif_datagram(uuid: &str) -> Vec<u8> {
    format!("<s:Envelope xmlns:s=\"x\" xmlns:a=\"y\" xmlns:d=\"z\"><s:Body><d:ProbeMatches><d:ProbeMatch><a:EndpointReference><a:Address>urn:uuid:{uuid}</a:Address></a:EndpointReference><d:Scopes>onvif://www.onvif.org/name/IPCAM onvif://www.onvif.org/hardware/HS-Camera</d:Scopes><d:XAddrs>http://192.0.2.10:8899/onvif/device_service</d:XAddrs></d:ProbeMatch></d:ProbeMatches></s:Body></s:Envelope>").into_bytes()
}

fn feed(handle: i32, ip: [u8; 4], port: u32, data: &[u8]) -> i32 {
    unsafe { v380_discovery_feed(handle, ip.as_ptr(), port, data.as_ptr(), data.len() as u32) }
}

fn get(handle: i32, index: u32) -> Vec<u8> {
    let mut out = vec![0u8; 600];
    let length = unsafe { v380_discovery_get(handle, index, out.as_mut_ptr(), out.len() as u32) };
    assert!(length >= 23, "{length}");
    out.truncate(length as usize);
    out
}

#[test]
fn discovery_records_are_encoded_with_the_documented_layout() {
    let handle = v380_discovery_new();
    assert!(handle > 0);
    assert_eq!(feed(handle, [192, 0, 2, 77], 10008, &v380_datagram("AA:BB:CC:00:11:22", "1234567890")), 1);
    assert_eq!(feed(handle, [192, 0, 2, 10], 3702, &onvif_datagram("11111111-2222-3333-4444-555555555555")), 1);
    assert_eq!(v380_discovery_count(handle), 2);

    let v380 = get(handle, 0);
    assert_eq!((v380[0], v380[1], v380[2]), (1, 1, 0b0000_0111));
    assert_eq!(&v380[3..7], &[192, 0, 2, 77]);
    assert_eq!(u16::from_le_bytes([v380[7], v380[8]]), 10008);
    assert_eq!(u32_at(&v380, 9), 1_234_567_890);
    assert_eq!(&v380[13..19], &[0xAA, 0xBB, 0xCC, 0, 0x11, 0x22]);
    assert_eq!(&v380[19..23], &[192, 0, 2, 10]);
    assert_eq!(v380.len(), 23);

    let onvif = get(handle, 1);
    assert_eq!((onvif[0], onvif[1], onvif[2]), (1, 2, 0b0111_1000));
    assert_eq!(u32_at(&onvif, 9), 0);
    let mut position = 23;
    let mut strings = Vec::new();
    for _ in 0..4 {
        let length = onvif[position] as usize;
        strings.push(String::from_utf8(onvif[position + 1..position + 1 + length].to_vec()).unwrap());
        position += 1 + length;
    }
    assert_eq!(position, onvif.len());
    assert_eq!(strings[0], "urn:uuid:11111111-2222-3333-4444-555555555555");
    assert_eq!(strings[1], "http://192.0.2.10:8899/onvif/device_service");
    assert_eq!(strings[2], "IPCAM");
    assert_eq!(strings[3], "HS-Camera");

    assert_eq!(v380_discovery_clear(handle), 0);
    assert_eq!(v380_discovery_count(handle), 0);
    assert_eq!(v380_discovery_free(handle), 0);
}

#[test]
fn discovery_preserves_an_unknown_id_and_ignores_noise() {
    let handle = v380_discovery_new();
    assert_eq!(feed(handle, [192, 0, 2, 77], 10008, &v380_datagram("zz", "not-a-number")), 1);
    let record = get(handle, 0);
    assert_eq!(record[2], 0b100);
    assert_eq!(u32_at(&record, 9), 0);
    assert_eq!(feed(handle, [192, 0, 2, 77], 10008, b"junk"), 0);
    assert_eq!(feed(handle, [192, 0, 2, 77], 70_000, b"junk"), ERR_INVALID_ARGUMENT);
    assert_eq!(feed(handle, [192, 0, 2, 77], 1, &[]), 0);
    let mut small = [0u8; 4];
    assert_eq!(unsafe { v380_discovery_get(handle, 0, small.as_mut_ptr(), 4) }, ERR_BUFFER_TOO_SMALL);
    assert_eq!(unsafe { v380_discovery_get(handle, 5, small.as_mut_ptr(), 4) }, ERR_INVALID_ARGUMENT);
    assert_eq!(unsafe { v380_discovery_feed(handle, core::ptr::null(), 1, b"x".as_ptr(), 1) }, ERR_INVALID_ARGUMENT);
    assert_eq!(unsafe { v380_discovery_feed(handle, [1u8; 4].as_ptr(), 1, core::ptr::null(), 5) }, ERR_INVALID_ARGUMENT);
    v380_discovery_free(handle);
}

#[test]
fn handles_are_generational_and_typed() {
    let discovery = v380_discovery_new();
    assert_eq!(v380_session_state(discovery), ERR_INVALID_HANDLE);
    assert_eq!(v380_discovery_free(discovery), 0);
    assert_eq!(v380_discovery_count(discovery), ERR_INVALID_HANDLE);
    assert_eq!(v380_discovery_free(discovery), ERR_INVALID_HANDLE);
    let reused = v380_discovery_new();
    assert_ne!(reused, discovery);
    assert_eq!(v380_discovery_count(discovery), ERR_INVALID_HANDLE);
    assert_eq!(v380_discovery_count(reused), 0);
    v380_discovery_free(reused);
    for bad in [0, -1, i32::MIN, i32::MAX, 0x7F00_0001] {
        assert_eq!(v380_session_state(bad), ERR_INVALID_HANDLE);
        assert_eq!(v380_discovery_count(bad), ERR_INVALID_HANDLE);
    }
    assert_eq!(v380_session_deadline(0), -2.0);
}

#[test]
fn the_handle_table_is_bounded_and_recovers() {
    let mut handles = Vec::new();
    loop {
        let handle = v380_discovery_new();
        if handle < 0 {
            assert_eq!(handle, ERR_LIMIT);
            break;
        }
        handles.push(handle);
        assert!(handles.len() <= 64);
    }
    assert_eq!(handles.len(), 64);
    assert_eq!(v380_object_count(), 64);
    for handle in handles {
        assert_eq!(v380_discovery_free(handle), 0);
    }
    assert_eq!(v380_object_count(), 0);
    assert!(v380_discovery_new() > 0);
}

#[test]
fn a_full_session_runs_through_the_boundary() {
    let handle = new_session([5u8; 16], 0);
    assert!(handle > 0);
    let items = drive_to_streaming(handle);
    assert!(matches!(items[0], Item::Open(1, [192, 0, 2, 10], 8800, 5000)));
    assert!(items.iter().any(|item| matches!(item, Item::Send(1, data) if data.len() == 520)));
    assert!(items.iter().any(|item| matches!(item, Item::Open(2, _, 8800, 5000))));
    assert!(items.iter().any(|item| matches!(item, Item::Report(body) if body[0] == 31 && body[1] == 0b11)));
    assert_eq!(v380_session_deadline(handle), 4.0 + 15000.0);

    let script = script();
    assert_eq!(receive(handle, 2, &script.bytes, 10.0), 0);
    let media = poll_all(handle);
    let video: Vec<&Item> = media.iter().filter(|item| matches!(item, Item::Video(..))).collect();
    assert_eq!(video.len(), script.video.len());
    let Item::Video(meta, data) = video[0] else { unreachable!() };
    assert_eq!(meta[0], 0x32);
    assert_eq!(meta[1], 1);
    assert_eq!(u32_at(meta, 2), 1);
    assert_eq!(u64::from_le_bytes(meta[10..18].try_into().unwrap()), 1000);
    assert_eq!(f64::from_le_bytes(meta[18..26].try_into().unwrap()), 10.0);
    assert_eq!(data, &script.video[0].2);
    assert!(media.iter().any(|item| matches!(item, Item::Audio(meta, data) if meta[0] == 0x16 && data == &script.audio[0].1)));

    let mut stats = [0u8; 44];
    assert_eq!(unsafe { v380_session_stats(handle, stats.as_mut_ptr(), 44) }, 44);
    assert_eq!(u32_at(&stats, 4), 4);
    assert_eq!(u32_at(&stats, 8), 1);
    assert_eq!(unsafe { v380_session_stats(handle, stats.as_mut_ptr(), 43) }, ERR_BUFFER_TOO_SMALL);

    assert_eq!(v380_session_free(handle), 0);
    assert_eq!(v380_session_state(handle), ERR_INVALID_HANDLE);
}

#[test]
fn poll_reports_a_small_buffer_without_losing_the_item() {
    let handle = new_session([5u8; 16], 0);
    let needed = v380_session_next_len(handle);
    assert!(needed > 0);
    let mut tiny = [0u8; 4];
    assert_eq!(unsafe { v380_session_poll(handle, tiny.as_mut_ptr(), 4) }, ERR_BUFFER_TOO_SMALL);
    assert_eq!(v380_session_next_len(handle), needed);
    let mut exact = vec![0u8; needed as usize];
    assert_eq!(unsafe { v380_session_poll(handle, exact.as_mut_ptr(), needed as u32) }, needed);
    assert_eq!(unsafe { v380_session_poll(handle, core::ptr::null_mut(), 8) }, ERR_INVALID_ARGUMENT);
    v380_session_free(handle);
}

#[test]
fn session_errors_map_to_codes() {
    let ip = IP;
    let random = [0u8; 16];
    let call = |ip: [u8; 4], port: u32, user: &[u8], pass: &[u8], now: f64| unsafe {
        v380_session_new(ip.as_ptr(), port, 1, user.as_ptr(), user.len() as u32, pass.as_ptr(), pass.len() as u32, random.as_ptr(), 0, now)
    };
    assert_eq!(call(ip, 0, b"u", b"p", 0.0), ERR_INVALID_ADDRESS);
    assert_eq!(call(ip, 70_000, b"u", b"p", 0.0), ERR_INVALID_ARGUMENT);
    assert_eq!(call([0; 4], 8800, b"u", b"p", 0.0), ERR_INVALID_ADDRESS);
    assert_eq!(call(ip, 8800, &[b'u'; 33], b"p", 0.0), ERR_USERNAME_TOO_LONG);
    assert_eq!(call(ip, 8800, b"u", &[b'p'; 49], 0.0), ERR_PASSWORD_TOO_LONG);
    assert_eq!(call(ip, 8800, b"u", b"p\x01\xFF", 0.0), ERR_INVALID_CHARACTER);
    assert_eq!(call(ip, 8800, b"u", b"p", f64::NAN), ERR_INVALID_ADDRESS);
    assert_eq!(unsafe { v380_session_new(core::ptr::null(), 8800, 1, b"u".as_ptr(), 1, b"p".as_ptr(), 1, random.as_ptr(), 0, 0.0) }, ERR_INVALID_ARGUMENT);
    assert_eq!(unsafe { v380_session_new(ip.as_ptr(), 8800, 1, b"u".as_ptr(), 1, b"p".as_ptr(), 1, core::ptr::null(), 0, 0.0) }, ERR_INVALID_ARGUMENT);
    assert_eq!(unsafe { v380_session_new(ip.as_ptr(), 8800, 1, core::ptr::null(), 4, b"p".as_ptr(), 1, random.as_ptr(), 0, 0.0) }, ERR_INVALID_ARGUMENT);

    let handle = new_session([1; 16], 0);
    assert_eq!(v380_session_connected(handle, 0, 1.0), ERR_INVALID_ARGUMENT);
    assert_eq!(v380_session_connected(handle, 3, 1.0), ERR_INVALID_ARGUMENT);
    assert_eq!(v380_session_connected(handle, 2, 1.0), ERR_STALE);
    assert_eq!(v380_session_tick(handle, f64::NAN), ERR_INVALID_ARGUMENT);
    assert_eq!(receive(handle, 1, &[1, 2, 3], 1.0), ERR_STALE);
    assert_eq!(unsafe { v380_session_receive(handle, 1, core::ptr::null(), 3, 1.0) }, ERR_INVALID_ARGUMENT);
    assert_eq!(v380_session_free(handle), 0);
}

#[test]
fn failures_are_visible_through_getters_and_stale_events_are_ignored() {
    let handle = new_session([2; 16], 0);
    poll_all(handle);
    assert_eq!(v380_session_connected(handle, 1, 1.0), 0);
    assert_eq!(receive(handle, 1, &auth_reply(1012), 2.0), 0);
    assert_eq!(v380_session_state(handle), 6);
    assert_eq!(v380_session_failure(handle), 6);
    assert_eq!(v380_session_failure_detail(handle), 1012);
    assert_eq!(v380_session_deadline(handle), -1.0);
    let items = poll_all(handle);
    assert!(items.iter().any(|item| matches!(item, Item::State(6, 6, 1012))));
    assert_eq!(receive(handle, 1, &auth_reply(1001), 3.0), ERR_STALE);
    assert_eq!(v380_session_tick(handle, 1e9), ERR_STALE);
    assert_eq!(v380_session_connect_failed(handle, 1, 1, 4.0), ERR_STALE);
    assert_eq!(v380_session_cancel(handle), 0);
    assert_eq!(v380_session_free(handle), 0);
}

#[test]
fn cancel_and_retry_leave_no_objects_behind() {
    let before = v380_object_count();
    let first = new_session([3; 16], 0);
    drive_to_streaming(first);
    assert_eq!(v380_session_cancel(first), 0);
    assert_eq!(v380_session_state(first), 7);
    let items = poll_all(first);
    assert!(items.iter().any(|item| matches!(item, Item::Close(2))));
    assert!(matches!(items.last(), Some(Item::State(7, 0, 0))));
    assert_eq!(receive(first, 2, &script().bytes, 9.0), ERR_STALE);
    assert_eq!(v380_session_free(first), 0);

    let second = new_session([4; 16], 0);
    drive_to_streaming(second);
    assert_eq!(receive(first, 2, &script().bytes, 9.0), ERR_INVALID_HANDLE);
    assert_eq!(receive(second, 2, &script().bytes, 9.0), 0);
    assert_eq!(v380_session_free(second), 0);
    assert_eq!(v380_object_count(), before);
}

#[test]
fn sessions_are_independent_for_multiple_cameras() {
    let first = new_session([1; 16], 0);
    let second = new_session([2; 16], 0);
    drive_to_streaming(first);
    drive_to_streaming(second);
    let script = script();
    assert_eq!(receive(first, 2, &script.bytes, 10.0), 0);
    assert_eq!(poll_all(second).len(), 0);
    assert!(!poll_all(first).is_empty());
    v380_session_free(first);
    v380_session_free(second);
}

#[test]
fn deadlines_and_ticks_work_through_the_boundary() {
    let handle = new_session([6; 16], 0);
    assert_eq!(v380_session_deadline(handle), 5000.0);
    assert_eq!(v380_session_tick(handle, 5000.0), 0);
    assert_eq!(v380_session_failure(handle), 1);
    assert_eq!(v380_session_connect_failed(handle, 1, 2, 5001.0), ERR_STALE);
    v380_session_free(handle);
}
