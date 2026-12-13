# Local network transport

Direct local network access for TizenCameraV380 on Samsung Tizen 10 TVs. This layer moves raw bytes only. Protocol, authentication, discovery parsing and media framing belong to the Rust module.

## Layout

| Path | Purpose |
| --- | --- |
| `web/transport/` | JavaScript shipped in the app: client API, worker, worker core, native bridge, shared validation |
| `transport/native/tizen_camera_socket_shim.c` | Thin generic C socket adapter compiled with the Samsung Emscripten SDK |
| `transport/sdk/` | SDK discovery, verification and build stage (cache outside the repository) |
| `transport/tests/` | Node tests with a simulated network, the Samsung glue and a stub of the Tizen Sockets Extension |
| `transport/native/tests/` | Native adapter test against real loopback sockets |
| `transport/probe/` | Read-only TV probe widget sources |
| `scripts/build-tv.sh` | Explicit deployable build (baseline app plus native module) |
| `scripts/build-transport-probe.sh` | Builds the read-only probe widget |
| `scripts/test-transport.sh` | Runs every transport test |

No generated binary is tracked. The native module is generated into `dist/` and the SDK lives in the user cache.

## Design

```
page / Rust glue ──Promise API──▶ transportClient.js ──postMessage──▶ transportWorker.js
                                                                        │
                                              transportCore.js (sockets, queues, timers, policy)
                                                                        │
                                              transportNativeBridge.js (heap marshalling)
                                                                        │
                       tizenCameraSockets.js (Samsung Emscripten module, wasm embedded)
                                                                        │
                                              Tizen Sockets Extension (tizentvwasm)
```

* The Tizen Sockets Extension cannot be called from the page thread, so the Emscripten module runs inside a dedicated worker. It is built without pthreads, so no `SharedArrayBuffer` is needed.
* The C adapter exposes plain numeric calls (`ct_tcp_open`, `ct_connect`, `ct_send`, `ct_receive_from`, ...). Every socket is non-blocking and errors are normalized to stable negative codes. It contains no protocol knowledge.
* The worker core never blocks. It probes sockets with non-blocking calls and sleeps with timers between probes (`pollSliceMs`, default 5 ms). It does not use `poll()`: in the Samsung SDK 1.39.4.7 the non-pthread `poll()` is a JavaScript busy loop, and only the pthread build reaches the host side blocking poll. A successful read is followed by the next attempt immediately, so sustained streams are not limited by the interval.
* Each client owns a session. Disposing a session closes its sockets. `createPort()` hands another worker its own session over a `MessagePort`, so protocol code can run in a different worker than the page.
* Reads and writes are queued per connection in FIFO order. Cancelling uses a standard `AbortSignal`; the worker response decides the outcome, so a read that completed before the abort arrived still delivers its data. If the worker does not acknowledge a cancel within `cancelGraceMs`, the request rejects with `aborted` on the host and the endpoint is invalidated.
* The host bounds every wait on the worker. Initialization is limited by `initTimeoutMs`. A request with an operation timeout is limited by that timeout plus `requestOverheadMs`; `tcpClose`, `stats` and `dispose` use `controlDeadlineMs`. A `read` or `write` called without `timeoutMs` keeps its explicit indefinite semantics and has no host deadline: it settles on data, close, abort, a worker error or disposal. All bundled callers pass timeouts.
* A worker `error` or `messageerror` event, a missed deadline or an unacknowledged cancel invalidates the endpoint. Pending requests reject at once with `worker-failed` or `worker-timeout`, `transport.usable` becomes `false`, the worker is asked to close every socket of the session (`close` message) and is terminated after the acknowledgement or `teardownMs`. A new `create` starts a fresh worker. Closing a worker session that owns the worker also closes the sessions of attached ports. An attached endpoint that is invalidated or disposed is closed on its side; an owner that is disposed leaves attached peers to detect it by their own deadlines or to call `dispose`.
* A `tcpConnect` that finishes after its signal aborted closes the new socket and rejects with `aborted`.
* Policy is enforced in the client for fast failure and again in the worker. Only IPv4 literals are accepted. TCP targets must be private, link-local (or loopback when `allowLoopback` is set). UDP multicast targets must be in `224.0.0.0/24` or `239.0.0.0/8`. UDP broadcast targets must be `255.255.255.255` or a private or link-local address. There is no DNS, no listening socket, no unicast UDP mode and nothing that scans a subnet. Limits: 32 sockets, 4 UDP destinations, 5 sends, 1472 byte payload, 15 s UDP window.

## API

Load `transportShared.js` then `transportClient.js` as classic scripts, in a page or in a worker via `importScripts`. The namespace is `TizenCameraV380.transport`.

```js
const transport = await TizenCameraV380.transport.create({ pollSliceMs: 5, allowLoopback: false });
transport.info;
const port = transport.createPort();
const other = await TizenCameraV380.transport.attach(port);
await transport.dispose();
```

`create` options: `workerUrl` and `nativeUrl` (default: next to `transportClient.js`), `pollSliceMs` (1 to 100), `allowLoopback` (tests only), and the host deadlines `initTimeoutMs` (default 8000), `requestOverheadMs` (2000), `controlDeadlineMs` (3000), `cancelGraceMs` (1000) and `teardownMs` (500), each 10 to 60000. `attach(port, options)` accepts the same deadline options. `transport.usable` is `false` once the endpoint was disposed or invalidated. A failed `attach` closes the port. `info` is `{ abi, emscripten, allowLoopback, limits }`. `stats()` returns `{ probes, pauses, openDescriptors }`.

### TCP

```js
const connection = await transport.tcpConnect({ host, port, timeoutMs: 5000, signal });
connection.id; connection.remoteAddress; connection.remotePort; connection.isClosed;
const bytes = await connection.read({ maxBytes: 16384, timeoutMs, signal });
await connection.write(bytes, { timeoutMs, signal });
await connection.close();
```

* `read` resolves with a `Uint8Array` of at least one byte, or `null` at orderly end of stream. A timeout or abort rejects and leaves the connection usable without losing data.
* `write` resolves after every byte was accepted by the kernel (at most 1 MiB per call). A timeout or abort destroys the connection because a partial frame may have been sent.
* `close` is idempotent and rejects pending reads and writes with `closed`.
* A fatal read error closes the connection and `isClosed` becomes `true`.

### UDP

```js
const result = await transport.udpExchange({
    mode: "multicast",
    destinations: [{ host: "239.255.255.250", port: 3702 }],
    payload,
    localPort: 0,
    timeoutMs: 2500,
    maxDatagrams: 16,
    idleMs: null,
    sendCount: 1,
    sendIntervalMs: 250,
    multicastTtl: 1,
    signal
});
result.datagrams;
result.sentCount;
result.localPort;
result.timedOut;
result.elapsedMs;
```

`datagrams` holds `{ data: Uint8Array, address: "a.b.c.d", port }` in arrival order. Silence is a normal outcome: `datagrams` is empty and `timedOut` is `true`. The socket exists only for the duration of the call. `broadcast` mode enables `SO_BROADCAST`; `multicast` mode sets the TTL and disables loopback. `idleMs` ends the call early once at least one reply arrived and the sends are done. `timedOut` is `false` when the call ended because of `maxDatagrams` or `idleMs`.

### Errors

`TransportError` has `code`, `errno` (raw native value or `null`) and `operation`. Codes: `aborted` (name `AbortError`), `timeout`, `closed`, `connection-refused`, `unreachable`, `connection-reset`, `permission-denied`, `address-not-allowed`, `invalid-argument`, `limit-exceeded`, `address-in-use`, `native-unavailable`, `sockets-unavailable`, `worker-failed`, `worker-timeout`, `socket-error`.

`native-unavailable` means the baseline build was used and the native module is not packaged. `sockets-unavailable` means the module loaded outside a Tizen TV worker.

## Build

Baseline build, unchanged and independent of the network SDK. It ships the JavaScript but not the native module, so `create` rejects with `native-unavailable`:

```sh
scripts/build.sh
```

Deployable build with the network transport:

```sh
scripts/build-tv.sh
```

It builds the native module first, runs `scripts/build.sh`, adds `dist/app/transport/native/tizenCameraSockets.js` and fails if any required file is missing. The privilege `http://tizen.org/privilege/internet` is declared in `web/config.xml`.

### Samsung Emscripten SDK

Tested with Samsung Emscripten 1.39.4.7 (`emscripten-1.39.4.7-linux64.zip`). The build resolves the SDK in this order:

1. `TIZEN_CAMERA_EMSDK_DIR`, an existing install (must report 1.39.4.7 and contain the Samsung sockets library).
2. The user cache `${TIZEN_CAMERA_CACHE_DIR:-${XDG_CACHE_HOME:-~/.cache}/TizenCameraV380}/samsung-emscripten/1.39.4.7/emsdk`.
3. The archive from `TIZEN_CAMERA_EMSCRIPTEN_ARCHIVE` or from the cache, otherwise a download from developer.samsung.com over HTTPS.

Archives are verified by size (223487079 bytes), a pinned SHA-256 (`448c61e0ffdcc013536600eeb2e764abfa4ec49177489a563be27e3d2a5d8f4e`, computed from the official download because Samsung does not publish a checksum), ZIP integrity and path safety before extraction. Set `TIZEN_CAMERA_SDK_DOWNLOAD=0` to forbid downloads. Only Linux x86_64 is prepared.

The SDK predates current hosts. The build generates two shims inside the cache when needed and never modifies the SDK: a `distutils.spawn` module for Python 3.12 or newer (`TIZEN_CAMERA_PYTHON` selects the interpreter) and a `libxml2.so.2` link to the installed libxml2 for the bundled compiler.

`transport/sdk/emcc.sh` runs the SDK compiler directly. Build output is reproducible: two builds produced the same SHA-256.

## Tests

```sh
scripts/test-transport.sh
scripts/test-transport.sh --with-sdk
```

* The native adapter is compiled for the host and exercised with real loopback TCP and UDP sockets, including refused connects, end of stream, source addresses, bind conflicts and the broadcast and multicast options.
* The JavaScript tests drive the core with a simulated network and a virtual clock: round trips, partial writes, back pressure, timeouts, cancellation, queues, sessions, limits, policy, multicast and broadcast exchanges and the client and worker boundary.
* With the SDK built, the real Samsung Emscripten glue runs in Node against a stub of `tizentvwasm` backed by the same simulated network. This exercises the Samsung sockets layer, address conversion, option encoding and error translation end to end. The stub is a model of the documented extension, not the TV.

## Read-only TV probe

```sh
scripts/build-transport-probe.sh --camera-host <camera ipv4> --expect-onvif
tizen package -t wgt -s "<profile>" -- dist/transport-probe
```

Package id `TzCamPrb01.TransportProbe`, separate from the app. The probe never reads credentials and never writes camera protocol data. Tests:

| Test | Checks |
| --- | --- |
| `environment` | Module loads in the TV worker, ABI, SDK version |
| `udp-silence-timing` | UDP window ends within 1450 to 2000 ms with no datagrams |
| `udp-cancel-latency` | Abort of a 10 s UDP exchange settles in under 600 ms |
| `onvif-ws-discovery` | Standard WS-Discovery probe to `239.255.255.250:3702`, counts `ProbeMatches` replies (fails when none and `--expect-onvif` is set) |
| `tcp-connect-read-close` | Connect, a read timeout without data loss, second read, close, no leaked descriptor (nothing is written) |
| `tcp-connect-cycles` | Repeated connect and close, descriptor count returns to zero |
| `tcp-connect-refused` | Optional, `--refused-port`: expects `connection-refused` and reports the raw `errno` |
| `udp-broadcast-exchange` | Optional, caller supplied `--broadcast-port` and `--broadcast-payload-hex` |

Results appear on screen and as one console line starting with `TRANSPORT_PROBE_RESULT` followed by JSON, also stored in `window.__transportProbeResults`. Source addresses are masked as `x.x.c.d` unless `--reveal-addresses` is used. Compare `probesDuringFirstRead` with the expected `1500 / pollSliceMs` to confirm that the worker does not spin.

## Known limits

* The packaged probe passed worker startup, ONVIF discovery, and TCP connection checks on a Samsung UN70U8500FGXZD running Tizen 10. The integrated app also discovered the camera and played live video and audio on that TV. The TCP refusal and UDP broadcast probe cases were skipped in that run.
* There is no interface selection; multicast and broadcast traffic leaves through the default route. A TV with both Ethernet and Wi-Fi up may pick the other interface.
* Each probe interval can add up to `pollSliceMs` of latency to the first byte after a quiet period.
* The app connects the Rust `wasm32-unknown-unknown` module to this transport through [the discovery bridge](../web/services/lanRuntime.js) and [the session bridge](../web/services/lanSession.js).
