# V380 core WebAssembly boundary

The Rust core is sans-I/O. It never opens a socket, never reads a clock and never draws. A host (the Web Worker plus the Samsung socket module) performs I/O and feeds events in; the core returns an ordered queue of commands and media items. The module has no imports, so `WebAssembly.instantiate(bytes)` works without an import object.

All integers are little-endian. All pointers and lengths are `i32` on the wasm side (`u32` lengths). All times are `f64` milliseconds from one monotonic host clock (for example `performance.now()`); the core never goes backwards if the host does.

## Versions

| Export | Signature | Value |
| --- | --- | --- |
| `tizen_camera_v380_version` | `() -> u32` | `1` (unchanged) |
| `v380_abi_version` | `() -> u32` | `1` |

## Memory

| Export | Signature | Notes |
| --- | --- | --- |
| `v380_alloc` | `(len: u32) -> ptr` | Zero-filled. Returns `0` for `len == 0` or `len > 8 MiB`. |
| `v380_free` | `(ptr, len: u32) -> void` | `len` must equal the allocation length. |
| `v380_object_count` | `() -> u32` | Live discovery and session handles. Must return to `0` after cleanup. |

The host owns every buffer it passes in. The core copies inputs during the call and never keeps a pointer. Reallocation of `memory.buffer` can happen on any call: re-read `memory.buffer` after each export call.

## Error codes

| Code | Name | Meaning |
| --- | --- | --- |
| `0` | `OK` | |
| `-1` | `INVALID_HANDLE` | Unknown, freed or reused handle. |
| `-2` | `INVALID_ARGUMENT` | Null pointer, oversize input, bad enum value, non-finite or negative time. |
| `-3` | `BUFFER_TOO_SMALL` | Output buffer too small. Nothing was consumed. |
| `-4` | `STALE` | Event ignored: wrong state, wrong connection, or the session is terminal. Safe to drop. |
| `-5` | `LIMIT` | Handle table full (64 live objects). |
| `-10` | `INVALID_ADDRESS` | Port 0, `0.0.0.0`, broadcast, multicast, or invalid time. |
| `-11` | `USERNAME_TOO_LONG` | More than 32 bytes. |
| `-12` | `PASSWORD_TOO_LONG` | More than 48 bytes. |
| `-13` | `INVALID_CHARACTER` | NUL or non-ASCII byte in username or password. |

Handles are positive `i32`. A handle carries a generation, so a freed handle is rejected even after its slot is reused.

## Discovery

Probes:

| Export | Signature |
| --- | --- |
| `v380_probe_encode` | `(kind: u32, random_ptr, out_ptr, out_cap: u32) -> i32` |
| `v380_probe_target` | `(kind: u32, out_ptr) -> i32` |

`kind`: `1` V380, `2` ONVIF WS-Discovery. `random_ptr` points to 16 random bytes (required for `2`, ignored for `1`; it seeds the MessageID). `v380_probe_encode` writes the datagram and returns its length. `v380_probe_target` writes 8 bytes and returns `8`: `ipv4[4]`, destination port `u16`, local bind port `u16` (`0` means any).

| Kind | Destination | Local bind | Notes |
| --- | --- | --- | --- |
| `1` | `255.255.255.255:10008` | UDP `10009`, `SO_BROADCAST` | Datagram is `NVDEVSEARCH^100`. |
| `2` | `239.255.255.250:3702` | any | Join the group with `IP_ADD_MEMBERSHIP` only to hear `Hello`. Probe replies are unicast. |

Collecting candidates (one object per scan, accepts many cameras):

| Export | Signature | Returns |
| --- | --- | --- |
| `v380_discovery_new` | `() -> handle` | |
| `v380_discovery_feed` | `(h, src_ip_ptr, src_port: u32, data_ptr, len: u32) -> i32` | Number of candidates added or changed (`>= 0`). Garbage is ignored and returns `0`. |
| `v380_discovery_count` | `(h) -> i32` | Candidate count (max 64). |
| `v380_discovery_get` | `(h, index: u32, out_ptr, out_cap: u32) -> i32` | Encoded length. |
| `v380_discovery_clear` | `(h) -> i32` | |
| `v380_discovery_free` | `(h) -> i32` | |

`src_ip_ptr` points to 4 bytes of the datagram source address. The core uses the datagram source as the connect target and never the address printed inside the payload. V380 datagrams over 1024 bytes and ONVIF datagrams over 16 KiB are ignored.

Candidate record (`v380_discovery_get`):

| Offset | Size | Field |
| --- | --- | --- |
| 0 | 1 | record version (`1`) |
| 1 | 1 | protocol: `1` V380, `2` ONVIF |
| 2 | 1 | flags: bit0 device id, bit1 mac, bit2 advertised ip, bit3 onvif id, bit4 xaddr, bit5 name, bit6 hardware |
| 3 | 4 | source ip |
| 7 | 2 | source port |
| 9 | 4 | device id (valid only if bit0) |
| 13 | 6 | mac (valid only if bit1) |
| 19 | 4 | advertised ip from the payload (valid only if bit2) |
| 23 | … | for each set flag among bits 3 to 6, in that order: `len: u8` then `len` bytes of UTF-8 (onvif id, xaddr, name, hardware) |

Identity rules:

- V380 and ONVIF candidates are separate records. They are never merged, and an ONVIF record never carries a device id or mac. Group by source ip in the UI if needed.
- A V380 device id that is missing or not a valid `u32` stays absent. It is never replaced by `0`.
- V380 records are keyed by mac, or by source ip plus device id when the mac is unknown. ONVIF records are keyed by `onvif id`, normalized to `urn:uuid:<lowercase>` when it is a UUID, otherwise kept as sent.
- A repeated reply from the same device at a new address updates its record in place.
- The ONVIF xaddr is the one matching the source ip, otherwise the first IPv4, otherwise the first URL.

## Session

One session is one connection attempt chain: authenticate on TCP 8800, open the stream on a second TCP 8800 connection, then receive media. A session is single-shot. To retry, free it and create a new one with fresh randomness.

```
v380_session_new(ip_ptr, port: u32, device_id: u32,
                 user_ptr, user_len: u32, pass_ptr, pass_len: u32,
                 random_ptr, stall_timeout_ms: u32, now_ms: f64) -> handle | error
```

`ip_ptr` is 4 bytes. `random_ptr` is 16 bytes from `crypto.getRandomValues`. `stall_timeout_ms == 0` selects 15000; other values are clamped to 1000..120000. The password is encoded immediately and the cleartext is not kept. Credentials are validated, never truncated.

Events (host to core). Every call returns a code; `-4` means "ignored, nothing to do":

| Export | Signature |
| --- | --- |
| `v380_session_connected` | `(h, conn: u32, now_ms: f64) -> i32` |
| `v380_session_connect_failed` | `(h, conn: u32, error: u32, now_ms: f64) -> i32` |
| `v380_session_receive` | `(h, conn: u32, data_ptr, len: u32, now_ms: f64) -> i32` |
| `v380_session_closed` | `(h, conn: u32, now_ms: f64) -> i32` |
| `v380_session_tick` | `(h, now_ms: f64) -> i32` |
| `v380_session_cancel` | `(h) -> i32` |
| `v380_session_free` | `(h) -> i32` |

`conn`: `1` auth connection, `2` stream connection. `error`: `1` timeout, `2` refused, any other value unreachable. `receive` accepts any split: pass bytes exactly as the socket returns them, in order. Call `tick` when `v380_session_deadline` is reached. Ticking more often is harmless.

Output queue (core to host):

| Export | Signature | Returns |
| --- | --- | --- |
| `v380_session_next_len` | `(h) -> i32` | Encoded size of the next item, `0` if empty. |
| `v380_session_poll` | `(h, out_ptr, out_cap: u32) -> i32` | Bytes written, `0` if empty, `-3` if `out_cap` is too small (the item stays queued). |
| `v380_session_state` | `(h) -> i32` | State code. |
| `v380_session_failure` | `(h) -> i32` | Failure reason, `0` if none. |
| `v380_session_failure_detail` | `(h) -> i32` | Reason-specific detail. |
| `v380_session_deadline` | `(h) -> f64` | Absolute deadline in host time, `-1` none, `-2` invalid handle. |
| `v380_session_stats` | `(h, out_ptr, out_cap: u32) -> i32` | `44` bytes: eleven `u32`. |

Call `poll` until it returns `0` after every event. Size the output buffer from `next_len`. The queue is ordered: a media item follows the state change that precedes it.

Item framing: `tag: u8`, `body_len: u32`, then `body_len` bytes.

| Tag | Item | Body |
| --- | --- | --- |
| 1 | `OPEN` | `conn u8`, `ip[4]`, `port u16`, `timeout_ms u32`. Open a TCP connection, then call `connected` or `connect_failed`. |
| 2 | `SEND` | `conn u8`, then bytes to write to that connection, in order. |
| 3 | `CLOSE` | `conn u8`. Close, or abort a connect in progress. Do not report `closed` for a close you were asked to do. |
| 4 | `STATE` | `state u8`, `reason u8`, `detail i32`. |
| 5 | `REPORT` | `device_version u8`, `flags u8` (bit0 communication version, bit1 stream info), `communication_version u16`, `login_result i32`, `width u32`, `height u32`, `max_packet u32`, `audio_frequency u8`, `audio_bits u8`, `audio_channels u8`. Stream info is as reported by the camera and is not validated against the actual video. |
| 6 | `VIDEO` | media meta (below), then one H.264 access unit in Annex-B. |
| 7 | `AUDIO` | media meta (below), then the raw audio payload. |

Media meta (26 bytes): `packet_type u8`, `key u8` (`1` key frame), `frame_id u32`, `frame_kind u16`, `frame_rate u16`, `timestamp u64`, `arrival_ms f64` (host time of the `receive` call that completed the frame).

- `packet_type` is the V380 fragment type as received (`0x00 0x01 0x28 0x29 0x32 0x33` video, `0x16 0x1A` audio). `key` is set for types `0x00 0x28 0x32` or when the access unit contains an IDR slice.
- `frame_id`, `frame_kind`, `frame_rate` and `timestamp` come from the camera's 16-byte inner frame header and are passed through untouched. Their units are not validated on the target camera; use `arrival_ms` for pacing until they are.
- Video starts at the first key frame. After a lost fragment, an oversize or undecodable frame, or a queue overflow, delta frames are dropped until the next key frame.
- Audio is delivered without the inner header and without any decoding. Codec choice belongs to the audio module and depends on `packet_type`.

States (`STATE.state`):

| Code | State | Host action |
| --- | --- | --- |
| 1 | `AuthConnecting` | Waiting for `connected(1)` or `connect_failed(1)`. |
| 2 | `AuthAwaitingResponse` | Login sent; feed bytes of connection 1. |
| 3 | `StreamConnecting` | Waiting for `connected(2)` or `connect_failed(2)`. |
| 4 | `StreamAwaitingLogin` | Stream login sent; feed bytes of connection 2. |
| 5 | `Streaming` | Media items flow. |
| 6 | `Failed` | Terminal. `reason` and `detail` are set. |
| 7 | `Closed` | Terminal. Result of `cancel`. |

After a terminal state every event returns `-4`. Call `free`.

Deadlines in the host clock: connect 5 s, auth response 5 s, stream login response 5 s, then `stall_timeout_ms` since the last received byte while streaming. The stream login response is complete at 412 bytes, or at 8 or more bytes after 500 ms of silence.

Failure reasons (`reason`, `detail`):

| Code | Reason | detail | Retry advice |
| --- | --- | --- | --- |
| 1 | `ConnectTimeout` | error code | Re-locate the camera, then retry with backoff. |
| 2 | `ConnectRefused` | error code | Re-locate the camera, then retry with backoff. |
| 3 | `ConnectFailed` | error code | Re-locate the camera, then retry with backoff. |
| 4 | `AuthTimeout` | 0 | Retry with backoff. |
| 5 | `InvalidUsername` | 1011 | Do not retry. Ask the user. |
| 6 | `InvalidPassword` | 1012 | Do not retry. Ask the user. |
| 7 | `InvalidDeviceId` | 1018 | Do not retry. Ask for the device id or re-run discovery. |
| 8 | `AuthRejected` | result code | Unknown result; retry once, then ask the user. |
| 9 | `Protocol` | command or `-1` | Retry with backoff. |
| 10 | `StreamLoginTimeout` | 0 | Retry with backoff. |
| 11 | `StreamRejected` | `-11` or `-12` | Retry with backoff. |
| 12 | `StreamStalled` | 0 | Reconnect. |
| 13 | `PeerClosed` | 0 | Reconnect. |
| 14 | `Desync` | 0 | Reconnect. |
| 15 | `NoDecodableVideo` | device version | The stream flows but no frame decodes. Report; do not loop. |

Stats order (`u32`, saturating): `bytes_in`, `video_frames`, `key_frames`, `audio_frames`, `incomplete_frames`, `rejected_frames`, `dropped_before_key`, `ignored_fragments`, `skipped_bytes`, `control_frames`, `queue_overflows`.

## Bounds

| Bound | Value |
| --- | --- |
| Fragment payload | 20000 bytes |
| Assembled video frame | 1 MiB |
| Assembled audio frame | 64 KiB |
| Resynchronization scan | 64 KiB of consecutive unrecognized bytes, then `Desync` |
| Queued media | 4 MiB and 256 items |
| Live handles | 64 |
| Candidates per discovery object | 64 |

When the queued media bound is hit, the queued media is dropped, the control items are kept, and video waits for the next key frame. The host should drain the queue after every event to avoid this.

## Host loop

```
h = v380_session_new(...)
drain(h)
on connect result:           connected / connect_failed, then drain
on socket bytes:             receive, then drain
on socket close by the peer: closed, then drain
on deadline or timer:        tick, then drain
on user stop:                cancel, drain, free
```

`drain` calls `poll` until `0` and executes `OPEN`, `SEND` and `CLOSE` in order, forwards `VIDEO` and `AUDIO` to the player and the audio module, and reacts to `STATE`.
