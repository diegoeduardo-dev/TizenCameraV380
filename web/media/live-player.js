"use strict";

globalThis.TizenCameraMedia = (() => {
    const maxAccessUnitBytes = 2 * 1024 * 1024;
    const maxPendingVideoBytes = 8 * 1024 * 1024;
    const maxPendingFrames = 12;
    const maxDecodeQueue = 8;
    const audioLead = 0.04;
    const maxAudioQueue = 0.25;
    const maxAudioSources = 32;
    const annexBPrefix = new Uint8Array([0, 0, 0, 1]);

    function nextNal(bytes, from) {
        for (let index = from; index + 2 < bytes.length; index++) {
            if (bytes[index] !== 0 || bytes[index + 1] !== 0) continue;
            if (bytes[index + 2] === 1) return { start: index, payload: index + 3 };
            if (bytes[index + 2] === 0 && bytes[index + 3] === 1) {
                return { start: index, payload: index + 4 };
            }
        }
        return null;
    }

    function readUnsignedGolomb(nal, offset, count) {
        let zeros = 0;
        let remaining = 0;
        let byte = 0;

        function readBit() {
            if (remaining === 0) {
                if (zeros === 2 && nal[offset] === 3) {
                    offset++;
                    zeros = 0;
                }
                if (offset >= nal.length) throw new Error("Truncated H.264 header.");
                byte = nal[offset++];
                zeros = byte === 0 ? Math.min(zeros + 1, 2) : 0;
                remaining = 8;
            }
            return (byte >> --remaining) & 1;
        }

        return Array.from({ length: count }, () => {
            let leadingZeros = 0;
            while (readBit() === 0) {
                if (++leadingZeros > 30) throw new Error("Invalid H.264 header.");
            }
            let value = 1;
            for (let index = 0; index < leadingZeros; index++) value = value * 2 + readBit();
            return value - 1;
        });
    }

    function storeParameterSet(map, id, nal, spsId) {
        const current = map.get(id);
        if (current?.nal.length === nal.length && current.nal.every((byte, index) => byte === nal[index])) {
            return current;
        }
        const entry = { nal: nal.slice(), spsId };
        map.set(id, entry);
        return entry;
    }

    function inspectAccessUnit(bytes, sequenceSets, pictureSets) {
        let start = nextNal(bytes, 0);
        if (!start || bytes.subarray(0, start.start).some((byte) => byte !== 0)) {
            throw new Error("Expected an H.264 Annex-B access unit.");
        }

        let picture = null;
        let prefixEnd = 0;
        let previousSps = null;
        let previousPps = null;
        let previousPpsSps = null;
        while (start && !picture) {
            const next = nextNal(bytes, start.payload);
            let end = next?.start ?? bytes.length;
            while (end > start.payload && bytes[end - 1] === 0) end--;
            const nal = bytes.subarray(start.payload, end);
            if (!nal.length || nal[0] & 0x80) throw new Error("Invalid H.264 NAL unit.");

            const type = nal[0] & 31;
            if (type === 9 && prefixEnd === 0) prefixEnd = next?.start ?? bytes.length;
            if (type === 7) {
                const [id] = readUnsignedGolomb(nal, 4, 1);
                if (id > 31 || nal.length > 4096) throw new Error("Invalid H.264 SPS.");
                previousSps = storeParameterSet(sequenceSets, id, nal);
            } else if (type === 8) {
                const [id, spsId] = readUnsignedGolomb(nal, 1, 2);
                if (id > 255 || spsId > 31 || nal.length > 4096) throw new Error("Invalid H.264 PPS.");
                previousPps = storeParameterSet(pictureSets, id, nal, spsId);
                previousPpsSps = previousSps;
            } else if (type === 1 || type === 5) {
                const [, , ppsId] = readUnsignedGolomb(nal, 1, 3);
                const pps = pictureSets.get(ppsId);
                const sps = pps && sequenceSets.get(pps.spsId);
                picture = { key: type === 5, sps, pps, hasParameterSets: pps === previousPps && sps === previousPpsSps };
            }
            start = next;
        }

        if (!picture) return null;
        return { ...picture, prefixEnd };
    }

    function withParameterSets(bytes, { sps, pps, prefixEnd }) {
        const data = new Uint8Array(bytes.length + 8 + sps.nal.length + pps.nal.length);
        data.set(bytes.subarray(0, prefixEnd));
        let offset = prefixEnd;
        for (const { nal } of [sps, pps]) {
            data.set(annexBPrefix, offset);
            offset += annexBPrefix.length;
            data.set(nal, offset);
            offset += nal.length;
        }
        data.set(bytes.subarray(prefixEnd), offset);
        return data;
    }

    function createAudio(onError, getVideoClock) {
        let context;
        let gain;
        let enabled = false;
        let muted = false;
        let closed = false;
        let enableRequest = 0;
        let tail = 0;
        let clock;
        const sources = new Set();

        function reset() {
            for (const source of sources) {
                source.onended = null;
                source.stop();
                source.disconnect();
            }
            sources.clear();
            tail = 0;
            clock = null;
        }

        async function setAudioEnabled(value) {
            if (closed) return false;
            const request = ++enableRequest;
            enabled = Boolean(value);
            if (!enabled) {
                reset();
                return true;
            }
            try {
                if (!context) {
                    const AudioContext = globalThis.AudioContext ?? globalThis.webkitAudioContext;
                    if (!AudioContext) throw new Error("Web Audio is unavailable.");
                    context = new AudioContext();
                    gain = context.createGain();
                    gain.gain.value = muted ? 0 : 1;
                    gain.connect(context.destination);
                }
                if (context.state !== "running") await context.resume();
                return request === enableRequest && context.state === "running";
            } catch (error) {
                if (request === enableRequest) {
                    enabled = false;
                    onError?.(error);
                }
                return false;
            }
        }

        function setMuted(value) {
            muted = Boolean(value);
            if (gain) gain.gain.value = muted ? 0 : 1;
        }

        function pushAudio(samples, sampleRate, timestampUs) {
            if (!enabled || context?.state !== "running" || sources.size >= maxAudioSources) return false;
            const signedSamples = samples instanceof Int16Array;
            const bytes = samples instanceof Uint8Array && samples.byteLength % 2 === 0;
            if ((!signedSamples && !bytes) || !Number.isInteger(sampleRate) || sampleRate < 8000 || sampleRate > 96000) {
                return false;
            }
            const length = samples.byteLength / 2;
            const duration = length / sampleRate;
            if (!length || duration > maxAudioQueue) return false;

            const now = context.currentTime;
            let start = Math.max(tail, now + audioLead);
            if (timestampUs !== undefined) {
                if (!Number.isSafeInteger(timestampUs) || timestampUs < 0) return false;
                if (!clock || tail <= now) {
                    const video = getVideoClock();
                    if (!video) return false;
                    const videoAge = (performance.now() - video.presentedAt) / 1000;
                    clock = { timestampUs: video.timestampUs, time: now + audioLead - videoAge };
                }
                start = clock.time + (timestampUs - clock.timestampUs) / 1e6;
                if (Math.abs(tail - start) < 0.005 && tail > now) start = tail;
            }

            const playAt = Math.max(now, tail, start);
            const offset = playAt - start;
            if (offset >= duration || start + duration > now + maxAudioQueue) return false;

            try {
                const buffer = context.createBuffer(1, length, sampleRate);
                const output = buffer.getChannelData(0);
                const view = signedSamples ? null : new DataView(samples.buffer, samples.byteOffset, samples.byteLength);
                for (let index = 0; index < length; index++) {
                    output[index] = (view ? view.getInt16(index * 2, true) : samples[index]) / 32768;
                }

                const source = context.createBufferSource();
                source.buffer = buffer;
                source.connect(gain);
                source.onended = () => {
                    sources.delete(source);
                    source.disconnect();
                };
                source.start(playAt, offset);
                sources.add(source);
                tail = start + duration;
                return true;
            } catch (error) {
                onError?.(error);
                return false;
            }
        }

        function close() {
            if (closed) return;
            closed = true;
            enabled = false;
            enableRequest++;
            reset();
            if (context && context.state !== "closed") context.close().catch(() => {});
        }

        return { pushAudio, setAudioEnabled, setMuted, reset, close };
    }

    function createLivePlayer(canvas, { onFrame, onVideoError, onAudioError } = {}) {
        const display = canvas.getContext("2d", { alpha: false });
        if (!display) throw new Error("A 2D canvas context is unavailable.");

        const sequenceSets = new Map();
        const pictureSets = new Map();
        let session;
        let closed = false;
        let unsupportedConfig;
        let missingDecoderReported = false;
        let lastTimestamp;
        let videoClock;
        const audio = createAudio(onAudioError, () => videoClock);

        function stopDecoder() {
            const decoder = session?.decoder;
            session = null;
            if (decoder && decoder.state !== "closed") decoder.close();
        }

        function fail(error) {
            stopDecoder();
            onVideoError?.(error);
        }

        function displayFrame(active, frame) {
            const { timestamp: timestampUs, displayWidth: width, displayHeight: height } = frame;
            try {
                if (session !== active) return;
                const bytes = active.inFlight.shift() ?? 0;
                active.pendingBytes -= bytes;
                if (canvas.width !== width) canvas.width = width;
                if (canvas.height !== height) canvas.height = height;
                display.drawImage(frame, 0, 0, width, height);
                videoClock = { timestampUs, presentedAt: performance.now() };
            } catch (error) {
                fail(error);
                return;
            } finally {
                frame.close();
            }
            onFrame?.();
        }

        function decode(active, chunk) {
            active.inFlight.push(chunk.byteLength);
            active.decoder.decode(chunk);
        }

        async function startDecoder(active, config) {
            try {
                const { supported } = await VideoDecoder.isConfigSupported(config);
                if (session !== active) return;
                if (!supported) {
                    unsupportedConfig = active.configKey;
                    throw new Error(`The device cannot decode ${config.codec} with WebCodecs.`);
                }
                active.decoder = new VideoDecoder({
                    output: (frame) => displayFrame(active, frame),
                    error: (error) => {
                        if (session === active) fail(error);
                    },
                });
                active.decoder.configure(config);
                for (const chunk of active.pending) decode(active, chunk);
                active.pending.length = 0;
            } catch (error) {
                if (session === active) fail(error);
            }
        }

        function pushVideo(bytes, { timestampUs, codec, codedWidth, codedHeight } = {}) {
            if (closed) return false;
            if (typeof globalThis.VideoDecoder !== "function" || typeof globalThis.EncodedVideoChunk !== "function") {
                if (!missingDecoderReported) {
                    missingDecoderReported = true;
                    onVideoError?.(new Error("WebCodecs video decoding is unavailable."));
                }
                return false;
            }
            if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > maxAccessUnitBytes) {
                stopDecoder();
                return false;
            }

            try {
                const picture = inspectAccessUnit(bytes, sequenceSets, pictureSets);
                if (!picture) return true;
                if (!Number.isSafeInteger(timestampUs) || timestampUs < 0 || timestampUs < lastTimestamp) {
                    stopDecoder();
                    return false;
                }
                if (!picture.sps || !picture.pps) {
                    stopDecoder();
                    return false;
                }

                const { sps, pps, key } = picture;
                if (session && (session.sps !== sps || session.pps !== pps)) stopDecoder();
                if (session && (
                    session.inFlight.length + session.pending.length >= maxPendingFrames ||
                    session.pendingBytes + bytes.length > maxPendingVideoBytes ||
                    session.decoder?.decodeQueueSize >= maxDecodeQueue
                )) stopDecoder();
                if (!session && !key) return false;

                if (!session) {
                    const profile = Array.from(sps.nal.subarray(1, 4), (value) => value.toString(16).padStart(2, "0")).join("");
                    const config = { codec: codec ?? `avc1.${profile}`, optimizeForLatency: true };
                    if (codedWidth !== undefined && codedHeight !== undefined) {
                        config.codedWidth = codedWidth;
                        config.codedHeight = codedHeight;
                    }
                    const configKey = JSON.stringify(config);
                    if (configKey === unsupportedConfig) return false;
                    session = { configKey, sps, pps, pending: [], inFlight: [], pendingBytes: 0 };
                    void startDecoder(session, config);
                }

                const data = key && !picture.hasParameterSets ? withParameterSets(bytes, picture) : bytes;
                const chunk = new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp: timestampUs, data });
                session.pendingBytes += chunk.byteLength;
                if (session.decoder) decode(session, chunk);
                else session.pending.push(chunk);
                lastTimestamp = timestampUs;
                return true;
            } catch (error) {
                fail(error);
                return false;
            }
        }

        function reset() {
            if (closed) return;
            stopDecoder();
            sequenceSets.clear();
            pictureSets.clear();
            lastTimestamp = undefined;
            videoClock = undefined;
            unsupportedConfig = undefined;
            missingDecoderReported = false;
            audio.reset();
            display.clearRect(0, 0, canvas.width, canvas.height);
        }

        function close() {
            if (closed) return;
            reset();
            closed = true;
            audio.close();
        }

        return { pushVideo, pushAudio: audio.pushAudio, setAudioEnabled: audio.setAudioEnabled, setMuted: audio.setMuted, reset, close };
    }

    return { createLivePlayer };
})();
