mod common;

use tizen_camera_v380::v380::session::{
    CallError, ConfigError, ConnectError, ConnectionId, FailureReason, Session, SessionConfig, State,
};
use tizen_camera_v380::v380::auth::frames::CredentialError;
use common::*;

fn read_u32(data: &[u8], offset: usize) -> u32 {
    u32::from_le_bytes(data[offset..offset + 4].try_into().unwrap())
}

fn read_u16(data: &[u8], offset: usize) -> u16 {
    u16::from_le_bytes(data[offset..offset + 2].try_into().unwrap())
}

#[test]
fn full_login_and_stream_flow_delivers_frames_in_order() {
    let (mut session, mut recorder) = streaming_session();
    assert_eq!(recorder.opened, vec![ConnectionId::Auth, ConnectionId::Stream]);
    assert_eq!(recorder.closed, vec![ConnectionId::Auth]);
    let auth_frame = &recorder.sent[0];
    assert_eq!(auth_frame.0, ConnectionId::Auth);
    assert_eq!(auth_frame.1.len(), 520);
    assert_eq!(read_u32(&auth_frame.1, 0), 1167);
    assert_eq!(read_u32(&auth_frame.1, 13), DEVICE_ID);
    assert_eq!(&auth_frame.1[49..54], USERNAME);
    let stream_frame = &recorder.sent[1];
    assert_eq!(stream_frame.0, ConnectionId::Stream);
    assert_eq!(stream_frame.1.len(), 256);
    assert_eq!(read_u32(&stream_frame.1, 0), 301);
    assert_eq!(read_u32(&stream_frame.1, 4), DEVICE_ID);
    assert_eq!(read_u32(&stream_frame.1, 14), TICKET);
    let start = &recorder.sent[2];
    assert_eq!((start.0, start.1.len(), read_u32(&start.1, 0), read_u16(&start.1, 4)), (ConnectionId::Stream, 256, 303, 0x3001));

    let script = script();
    session.receive(ConnectionId::Stream, &script.bytes, 10.0).unwrap();
    recorder.drain(&mut session);
    assert_eq!(recorder.video.len(), script.video.len());
    for (frame, (id, key, data)) in recorder.video.iter().zip(&script.video) {
        assert_eq!((frame.frame_id, frame.key, &frame.data), (*id, *key, data));
        assert_eq!(frame.arrival_ms, 10.0);
    }
    assert_eq!(recorder.video[0].packet_type, 0x32);
    assert_eq!(recorder.video[1].packet_type, 0x33);
    assert_eq!(recorder.video[0].timestamp, 1000);
    assert_eq!(recorder.audio.len(), 1);
    assert_eq!(recorder.audio[0].packet_type, 0x16);
    assert_eq!(recorder.audio[0].data, script.audio[0].1);
    assert_eq!(recorder.reports.len(), 1);
    assert_eq!(recorder.reports[0].device_version, 31);
    assert_eq!(recorder.reports[0].info.unwrap().width, 960);
    let stats = session.stats();
    assert_eq!((stats.video_frames, stats.key_frames, stats.audio_frames), (4, 1, 1));
}

#[test]
fn state_sequence_is_reported_in_order() {
    let (_, recorder) = streaming_session();
    let states: Vec<State> = recorder.states.iter().map(|entry| entry.0).collect();
    assert_eq!(
        states,
        vec![
            State::AuthConnecting,
            State::AuthAwaitingResponse,
            State::StreamConnecting,
            State::StreamAwaitingLogin,
            State::Streaming
        ]
    );
}

#[test]
fn password_never_appears_in_clear_in_any_sent_bytes() {
    let (_, recorder) = streaming_session();
    for (_, data) in &recorder.sent {
        assert!(!data.windows(PASSWORD.len()).any(|window| window == PASSWORD));
    }
}

#[test]
fn handshake_and_media_survive_every_chunking() {
    let script = script();
    let reference = {
        let (mut session, mut recorder) = streaming_session();
        session.receive(ConnectionId::Stream, &script.bytes, 10.0).unwrap();
        recorder.drain(&mut session);
        recorder.video.iter().map(|frame| (frame.frame_id, frame.data.clone())).collect::<Vec<_>>()
    };
    for size in [1usize, 2, 3, 5, 7, 13, 64, 200, 411, 412, 413, 1000] {
        let mut recorder = Recorder::default();
        let mut session = Session::new(config(), 0.0).unwrap();
        recorder.drain(&mut session);
        session.connected(ConnectionId::Auth, 1.0).unwrap();
        chunked(&mut session, ConnectionId::Auth, &auth_reply(1001), size, 2.0, &mut recorder);
        assert_eq!(session.state(), State::StreamConnecting, "size {size}");
        session.connected(ConnectionId::Stream, 3.0).unwrap();
        chunked(&mut session, ConnectionId::Stream, &stream_reply(402), size, 4.0, &mut recorder);
        assert_eq!(session.state(), State::Streaming, "size {size}");
        chunked(&mut session, ConnectionId::Stream, &script.bytes, size, 5.0, &mut recorder);
        let got: Vec<_> = recorder.video.iter().map(|frame| (frame.frame_id, frame.data.clone())).collect();
        assert_eq!(got, reference, "size {size}");
        assert_eq!(recorder.audio.len(), 1, "size {size}");
    }
}

#[test]
fn media_in_the_same_read_as_the_login_reply_is_not_lost() {
    let script = script();
    let mut recorder = Recorder::default();
    let mut session = Session::new(config(), 0.0).unwrap();
    recorder.drain(&mut session);
    session.connected(ConnectionId::Auth, 1.0).unwrap();
    session.receive(ConnectionId::Auth, &auth_reply(1001), 2.0).unwrap();
    session.connected(ConnectionId::Stream, 3.0).unwrap();
    let mut joined = stream_reply(402);
    joined.extend_from_slice(&script.bytes);
    session.receive(ConnectionId::Stream, &joined, 4.0).unwrap();
    recorder.drain(&mut session);
    assert_eq!(recorder.video.len(), script.video.len());
}

#[test]
fn extra_bytes_after_the_auth_reply_are_ignored() {
    let mut session = Session::new(config(), 0.0).unwrap();
    session.connected(ConnectionId::Auth, 1.0).unwrap();
    let mut reply = auth_reply(1001);
    reply.extend_from_slice(&[9u8; 50]);
    session.receive(ConnectionId::Auth, &reply, 2.0).unwrap();
    assert_eq!(session.state(), State::StreamConnecting);
}

#[test]
fn credential_rejections_are_terminal_and_not_retriable() {
    for (code, reason, detail) in [
        (1011u32, FailureReason::InvalidUsername, 1011),
        (1012, FailureReason::InvalidPassword, 1012),
        (1018, FailureReason::InvalidDeviceId, 1018),
    ] {
        let mut recorder = Recorder::default();
        let mut session = Session::new(config(), 0.0).unwrap();
        session.connected(ConnectionId::Auth, 1.0).unwrap();
        session.receive(ConnectionId::Auth, &auth_reply(code), 2.0).unwrap();
        recorder.drain(&mut session);
        assert_eq!(session.state(), State::Failed);
        assert_eq!(session.failure(), Some((reason, detail)));
        assert!(reason.is_credential_error());
        assert_eq!(recorder.closed, vec![ConnectionId::Auth]);
        assert_eq!(session.receive(ConnectionId::Auth, &[0], 3.0), Err(CallError::Stale));
        assert_eq!(session.tick(100_000.0), Err(CallError::Stale));
        assert!(session.next_deadline().is_none());
    }
}

#[test]
fn unknown_auth_result_is_reported_with_its_code() {
    let mut session = Session::new(config(), 0.0).unwrap();
    session.connected(ConnectionId::Auth, 1.0).unwrap();
    session.receive(ConnectionId::Auth, &auth_reply(1002), 2.0).unwrap();
    assert_eq!(session.failure(), Some((FailureReason::AuthRejected, 1002)));
    assert!(!FailureReason::AuthRejected.is_credential_error());
}

#[test]
fn wrong_reply_command_is_a_protocol_failure() {
    let mut session = Session::new(config(), 0.0).unwrap();
    session.connected(ConnectionId::Auth, 1.0).unwrap();
    let mut reply = auth_reply(1001);
    put_u32(&mut reply, 0, 999);
    session.receive(ConnectionId::Auth, &reply, 2.0).unwrap();
    assert_eq!(session.failure(), Some((FailureReason::Protocol, 999)));
}

#[test]
fn connect_failures_map_to_reasons_without_closing_the_failed_connection() {
    for (error, reason) in [
        (ConnectError::Timeout, FailureReason::ConnectTimeout),
        (ConnectError::Refused, FailureReason::ConnectRefused),
        (ConnectError::Unreachable, FailureReason::ConnectFailed),
    ] {
        let mut recorder = Recorder::default();
        let mut session = Session::new(config(), 0.0).unwrap();
        session.connect_failed(ConnectionId::Auth, error, 1.0).unwrap();
        recorder.drain(&mut session);
        assert_eq!(session.failure().map(|failure| failure.0), Some(reason));
        assert!(recorder.closed.is_empty());
    }
}

#[test]
fn stream_connect_failure_after_a_good_login() {
    let mut recorder = Recorder::default();
    let mut session = Session::new(config(), 0.0).unwrap();
    session.connected(ConnectionId::Auth, 1.0).unwrap();
    session.receive(ConnectionId::Auth, &auth_reply(1001), 2.0).unwrap();
    session.connect_failed(ConnectionId::Stream, ConnectError::Refused, 3.0).unwrap();
    recorder.drain(&mut session);
    assert_eq!(session.failure().map(|failure| failure.0), Some(FailureReason::ConnectRefused));
    assert_eq!(recorder.closed, vec![ConnectionId::Auth]);
}

#[test]
fn deadlines_time_out_each_phase_and_close_open_connections() {
    let mut recorder = Recorder::default();
    let mut session = Session::new(config(), 0.0).unwrap();
    assert_eq!(session.next_deadline(), Some(5000.0));
    assert!(session.tick(4999.0).is_ok());
    assert_eq!(session.state(), State::AuthConnecting);
    session.tick(5000.0).unwrap();
    recorder.drain(&mut session);
    assert_eq!(session.failure().map(|failure| failure.0), Some(FailureReason::ConnectTimeout));
    assert_eq!(recorder.closed, vec![ConnectionId::Auth]);

    let mut session = Session::new(config(), 0.0).unwrap();
    session.connected(ConnectionId::Auth, 100.0).unwrap();
    assert_eq!(session.next_deadline(), Some(5100.0));
    session.tick(5100.0).unwrap();
    assert_eq!(session.failure().map(|failure| failure.0), Some(FailureReason::AuthTimeout));

    let mut session = Session::new(config(), 0.0).unwrap();
    session.connected(ConnectionId::Auth, 1.0).unwrap();
    session.receive(ConnectionId::Auth, &auth_reply(1001), 2.0).unwrap();
    session.tick(5002.0).unwrap();
    assert_eq!(session.failure().map(|failure| failure.0), Some(FailureReason::ConnectTimeout));

    let mut session = Session::new(config(), 0.0).unwrap();
    session.connected(ConnectionId::Auth, 1.0).unwrap();
    session.receive(ConnectionId::Auth, &auth_reply(1001), 2.0).unwrap();
    session.connected(ConnectionId::Stream, 3.0).unwrap();
    session.tick(5003.0).unwrap();
    assert_eq!(session.failure().map(|failure| failure.0), Some(FailureReason::StreamLoginTimeout));
}

#[test]
fn stream_login_rejection_and_wrong_command() {
    let build = |reply: Vec<u8>| {
        let mut session = Session::new(config(), 0.0).unwrap();
        session.connected(ConnectionId::Auth, 1.0).unwrap();
        session.receive(ConnectionId::Auth, &auth_reply(1001), 2.0).unwrap();
        session.connected(ConnectionId::Stream, 3.0).unwrap();
        session.receive(ConnectionId::Stream, &reply, 4.0).unwrap();
        session
    };
    assert_eq!(build(stream_reply(-11)).failure(), Some((FailureReason::StreamRejected, -11)));
    assert_eq!(build(stream_reply(-12)).failure(), Some((FailureReason::StreamRejected, -12)));
    let mut wrong = stream_reply(402);
    put_u32(&mut wrong, 0, 400);
    assert_eq!(build(wrong).failure(), Some((FailureReason::Protocol, 400)));
    assert_eq!(build(stream_reply(1001)).state(), State::Streaming);
    assert_eq!(build(stream_reply(7)).state(), State::Streaming);
}

#[test]
fn a_short_stream_login_reply_completes_after_a_quiet_gap() {
    let mut session = Session::new(config(), 0.0).unwrap();
    session.connected(ConnectionId::Auth, 1.0).unwrap();
    session.receive(ConnectionId::Auth, &auth_reply(1001), 2.0).unwrap();
    session.connected(ConnectionId::Stream, 3.0).unwrap();
    session.receive(ConnectionId::Stream, &stream_reply(402)[..30], 100.0).unwrap();
    session.tick(599.0).unwrap();
    assert_eq!(session.state(), State::StreamAwaitingLogin);
    session.tick(600.0).unwrap();
    assert_eq!(session.state(), State::Streaming);
}

#[test]
fn a_tiny_stream_login_reply_is_never_accepted() {
    let mut session = Session::new(config(), 0.0).unwrap();
    session.connected(ConnectionId::Auth, 1.0).unwrap();
    session.receive(ConnectionId::Auth, &auth_reply(1001), 2.0).unwrap();
    session.connected(ConnectionId::Stream, 3.0).unwrap();
    session.receive(ConnectionId::Stream, &stream_reply(402)[..7], 100.0).unwrap();
    session.tick(1000.0).unwrap();
    assert_eq!(session.state(), State::StreamAwaitingLogin);
    session.tick(5003.0).unwrap();
    assert_eq!(session.failure().map(|failure| failure.0), Some(FailureReason::StreamLoginTimeout));
}

#[test]
fn peer_close_and_stall_end_a_streaming_session() {
    let (mut session, mut recorder) = streaming_session();
    session.closed(ConnectionId::Stream, 20.0).unwrap();
    recorder.drain(&mut session);
    assert_eq!(session.failure().map(|failure| failure.0), Some(FailureReason::PeerClosed));
    assert_eq!(recorder.closed, vec![ConnectionId::Auth]);

    let (mut session, _) = streaming_session();
    assert_eq!(session.next_deadline(), Some(4.0 + 15000.0));
    session.receive(ConnectionId::Stream, &[0x6F; 12], 10_000.0).unwrap();
    assert_eq!(session.next_deadline(), Some(25_000.0));
    session.tick(24_999.0).unwrap();
    assert_eq!(session.state(), State::Streaming);
    session.tick(25_000.0).unwrap();
    assert_eq!(session.failure().map(|failure| failure.0), Some(FailureReason::StreamStalled));
}

#[test]
fn stall_timeout_is_configurable_and_clamped() {
    let mut custom = config();
    custom.stall_timeout_ms = 3000;
    let mut session = Session::new(custom, 0.0).unwrap();
    session.connected(ConnectionId::Auth, 1.0).unwrap();
    session.receive(ConnectionId::Auth, &auth_reply(1001), 2.0).unwrap();
    session.connected(ConnectionId::Stream, 3.0).unwrap();
    session.receive(ConnectionId::Stream, &stream_reply(402), 4.0).unwrap();
    assert_eq!(session.next_deadline(), Some(3004.0));

    let mut tiny = config();
    tiny.stall_timeout_ms = 5;
    let mut session = Session::new(tiny, 0.0).unwrap();
    session.connected(ConnectionId::Auth, 1.0).unwrap();
    session.receive(ConnectionId::Auth, &auth_reply(1001), 2.0).unwrap();
    session.connected(ConnectionId::Stream, 3.0).unwrap();
    session.receive(ConnectionId::Stream, &stream_reply(402), 4.0).unwrap();
    assert_eq!(session.next_deadline(), Some(1004.0));
}

#[test]
fn cancel_at_every_stage_closes_connections_and_ignores_late_events() {
    for stage in 0..5 {
        let mut recorder = Recorder::default();
        let mut session = Session::new(config(), 0.0).unwrap();
        if stage >= 1 {
            session.connected(ConnectionId::Auth, 1.0).unwrap();
        }
        if stage >= 2 {
            session.receive(ConnectionId::Auth, &auth_reply(1001), 2.0).unwrap();
        }
        if stage >= 3 {
            session.connected(ConnectionId::Stream, 3.0).unwrap();
        }
        if stage >= 4 {
            session.receive(ConnectionId::Stream, &stream_reply(402), 4.0).unwrap();
        }
        recorder.drain(&mut session);
        let closed_before = recorder.closed.len();
        session.cancel();
        recorder.drain(&mut session);
        assert_eq!(session.state(), State::Closed, "stage {stage}");
        assert_eq!(recorder.last_state(), State::Closed);
        let expected = if stage < 2 { ConnectionId::Auth } else { ConnectionId::Stream };
        assert_eq!(recorder.closed[closed_before..].to_vec(), vec![expected], "stage {stage}");
        assert!(session.failure().is_none());
        assert_eq!(session.receive(ConnectionId::Stream, &script().bytes, 9.0), Err(CallError::Stale));
        assert_eq!(session.connected(ConnectionId::Auth, 9.0), Err(CallError::Stale));
        assert_eq!(session.tick(1e9), Err(CallError::Stale));
        assert!(session.poll().is_none());
        session.cancel();
        assert!(session.poll().is_none());
    }
}

#[test]
fn cancel_closes_exactly_the_connections_that_were_requested() {
    let mut recorder = Recorder::default();
    let mut session = Session::new(config(), 0.0).unwrap();
    session.cancel();
    recorder.drain(&mut session);
    assert_eq!(recorder.closed, vec![ConnectionId::Auth]);

    let (mut session, mut recorder) = streaming_session();
    let before = recorder.closed.clone();
    session.cancel();
    recorder.drain(&mut session);
    assert_eq!(recorder.closed.len(), before.len() + 1);
    assert_eq!(*recorder.closed.last().unwrap(), ConnectionId::Stream);
}

#[test]
fn out_of_order_and_duplicate_events_are_ignored() {
    let mut session = Session::new(config(), 0.0).unwrap();
    assert_eq!(session.connected(ConnectionId::Stream, 1.0), Err(CallError::Stale));
    assert_eq!(session.receive(ConnectionId::Auth, &[1, 2, 3], 1.0), Err(CallError::Stale));
    assert_eq!(session.closed(ConnectionId::Stream, 1.0), Err(CallError::Stale));
    assert_eq!(session.connect_failed(ConnectionId::Stream, ConnectError::Timeout, 1.0), Err(CallError::Stale));
    session.connected(ConnectionId::Auth, 1.0).unwrap();
    assert_eq!(session.connected(ConnectionId::Auth, 1.5), Err(CallError::Stale));
    session.receive(ConnectionId::Auth, &auth_reply(1001), 2.0).unwrap();
    assert_eq!(session.receive(ConnectionId::Auth, &auth_reply(1001), 2.5), Err(CallError::Stale));
    assert_eq!(session.state(), State::StreamConnecting);
    assert_eq!(session.closed(ConnectionId::Auth, 2.6), Err(CallError::Stale));
    assert_eq!(session.state(), State::StreamConnecting);
}

#[test]
fn invalid_and_backwards_time_are_handled() {
    let mut session = Session::new(config(), 100.0).unwrap();
    assert_eq!(session.tick(f64::NAN), Err(CallError::InvalidArgument));
    assert_eq!(session.tick(-1.0), Err(CallError::InvalidArgument));
    assert_eq!(session.tick(f64::INFINITY), Err(CallError::InvalidArgument));
    assert_eq!(session.state(), State::AuthConnecting);
    session.tick(50.0).unwrap();
    assert_eq!(session.state(), State::AuthConnecting);
    assert_eq!(session.next_deadline(), Some(5100.0));
}

#[test]
fn retry_creates_an_independent_session() {
    let mut first = Session::new(config(), 0.0).unwrap();
    first.connected(ConnectionId::Auth, 1.0).unwrap();
    first.receive(ConnectionId::Auth, &auth_reply(1012), 2.0).unwrap();
    assert_eq!(first.state(), State::Failed);

    let mut recorder = Recorder::default();
    let mut second = Session::new(config(), 10.0).unwrap();
    recorder.drain(&mut second);
    second.connected(ConnectionId::Auth, 11.0).unwrap();
    second.receive(ConnectionId::Auth, &auth_reply(1001), 12.0).unwrap();
    assert_eq!(second.state(), State::StreamConnecting);
    assert_eq!(first.receive(ConnectionId::Auth, &auth_reply(1001), 13.0), Err(CallError::Stale));
    assert_eq!(second.state(), State::StreamConnecting);
}

#[test]
fn new_rejects_bad_configuration() {
    let mut bad = config();
    bad.port = 0;
    assert_eq!(Session::new(bad, 0.0).err(), Some(ConfigError::InvalidAddress));
    for ip in [[0, 0, 0, 0], [255, 255, 255, 255], [224, 0, 0, 1]] {
        let mut bad = config();
        bad.ip = ip;
        assert_eq!(Session::new(bad, 0.0).err(), Some(ConfigError::InvalidAddress));
    }
    assert_eq!(Session::new(config(), f64::NAN).err(), Some(ConfigError::InvalidAddress));
    assert_eq!(Session::new(config(), -1.0).err(), Some(ConfigError::InvalidAddress));
    let long = [b'u'; 33];
    let result = Session::new(SessionConfig { username: &long, ..config() }, 0.0);
    assert_eq!(result.err(), Some(ConfigError::Credentials(CredentialError::UsernameTooLong)));
    let long = [b'p'; 49];
    let result = Session::new(SessionConfig { password: &long, ..config() }, 0.0);
    assert_eq!(result.err(), Some(ConfigError::Credentials(CredentialError::PasswordTooLong)));
    let result = Session::new(SessionConfig { password: "test\u{00e9}".as_bytes(), ..config() }, 0.0);
    assert_eq!(result.err(), Some(ConfigError::Credentials(CredentialError::InvalidCharacter)));
}

#[test]
fn garbage_beyond_the_resync_bound_fails_the_session() {
    let (mut session, mut recorder) = streaming_session();
    chunked(&mut session, ConnectionId::Stream, &vec![0xAA; 80_000], 4096, 20.0, &mut recorder);
    assert_eq!(session.failure().map(|failure| failure.0), Some(FailureReason::Desync));
}

#[test]
fn a_stream_that_never_decodes_is_reported_instead_of_looping() {
    let (mut session, mut recorder) = streaming_session();
    let undecodable = inner(1, 0, 25, 1, &[7u8; 64]);
    for _ in 0..70 {
        let _ = session.receive(ConnectionId::Stream, &packets(0x00, &undecodable, 40), 20.0);
        recorder.drain(&mut session);
    }
    assert_eq!(session.failure(), Some((FailureReason::NoDecodableVideo, 31)));
    assert!(recorder.video.is_empty());
}

#[test]
fn garbage_before_valid_frames_does_not_prevent_decoding() {
    let (mut session, mut recorder) = streaming_session();
    let script = script();
    let mut data = vec![0x00, 0xAB, 0xCD, 0x11, 0x22];
    data.extend_from_slice(&script.bytes);
    session.receive(ConnectionId::Stream, &data, 20.0).unwrap();
    recorder.drain(&mut session);
    assert_eq!(recorder.video.len(), script.video.len());
    assert_eq!(session.stats().skipped_bytes, 5);
}

#[test]
fn a_lost_fragment_waits_for_the_next_key_frame_then_recovers() {
    let (mut session, mut recorder) = streaming_session();
    let key = key_body(1, 100);
    session.receive(ConnectionId::Stream, &packets(0x00, &inner(1, 0, 25, 1, &key), 30), 10.0).unwrap();
    let delta = inner(2, 0, 25, 2, &delta_body(2, 100));
    let mut broken = packets(0x01, &delta, 30);
    broken.drain(12 + 30..2 * (12 + 30));
    session.receive(ConnectionId::Stream, &broken, 11.0).unwrap();
    session.receive(ConnectionId::Stream, &packets(0x01, &inner(3, 0, 25, 3, &delta_body(3, 20)), 30), 12.0).unwrap();
    session.receive(ConnectionId::Stream, &packets(0x00, &inner(4, 0, 25, 4, &key), 30), 13.0).unwrap();
    session.receive(ConnectionId::Stream, &packets(0x01, &inner(5, 0, 25, 5, &delta_body(5, 20)), 30), 14.0).unwrap();
    recorder.drain(&mut session);
    let ids: Vec<u32> = recorder.video.iter().map(|frame| frame.frame_id).collect();
    assert_eq!(ids, vec![1, 4, 5]);
    assert_eq!(session.state(), State::Streaming);
}

#[test]
fn an_undrained_queue_stays_bounded_and_recovers_on_a_key_frame() {
    let (mut session, mut recorder) = streaming_session();
    let big_key = inner(1, 0, 25, 1, &key_body(9, 900_000));
    let big_delta = inner(2, 0, 25, 2, &delta_body(8, 900_000));
    for index in 0..12 {
        let frame = if index == 0 { &big_key } else { &big_delta };
        let ty = if index == 0 { 0x00 } else { 0x01 };
        session.receive(ConnectionId::Stream, &packets(ty, frame, 20_000), 20.0 + index as f64).unwrap();
    }
    assert!(session.stats().queue_overflows >= 1);
    recorder.drain(&mut session);
    let queued: usize = recorder.video.iter().map(|frame| frame.data.len()).sum();
    assert!(queued <= 4 << 20, "queued {queued}");
    session.receive(ConnectionId::Stream, &packets(0x00, &inner(50, 0, 25, 50, &key_body(1, 100)), 100), 40.0).unwrap();
    session.receive(ConnectionId::Stream, &packets(0x01, &inner(51, 0, 25, 51, &delta_body(1, 100)), 100), 41.0).unwrap();
    let mut after = Recorder::default();
    after.drain(&mut session);
    let ids: Vec<u32> = after.video.iter().map(|frame| frame.frame_id).collect();
    assert_eq!(ids, vec![50, 51]);
}

#[test]
fn interleaved_audio_and_video_reassemble_independently() {
    let (mut session, mut recorder) = streaming_session();
    let key = inner(1, 0, 25, 1, &key_body(4, 60));
    let audio = inner(2, 0, 8, 2, &[5u8; 30]);
    let video_parts: Vec<Vec<u8>> = key.chunks(25).enumerate().map(|(index, part)| fragment(0x00, key.chunks(25).count() as u16, index as u16, part)).collect();
    let audio_parts: Vec<Vec<u8>> = audio.chunks(20).enumerate().map(|(index, part)| fragment(0x1A, audio.chunks(20).count() as u16, index as u16, part)).collect();
    let mut stream = Vec::new();
    let mut audio_iter = audio_parts.into_iter();
    for part in video_parts {
        stream.extend(part);
        if let Some(next) = audio_iter.next() {
            stream.extend(next);
        }
    }
    for rest in audio_iter {
        stream.extend(rest);
    }
    session.receive(ConnectionId::Stream, &stream, 20.0).unwrap();
    recorder.drain(&mut session);
    assert_eq!(recorder.video.len(), 1);
    assert_eq!(recorder.audio.len(), 1);
    assert_eq!(recorder.audio[0].packet_type, 0x1A);
}
