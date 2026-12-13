#!/usr/bin/env bash
set -euo pipefail

project_dir=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
cd -- "$project_dir"

usage() {
    cat <<'USAGE'
Usage: scripts/build-transport-probe.sh [options]

Builds a read-only transport probe widget directory in dist/transport-probe.
It never reads credentials and sends no authentication or camera control traffic.

Options:
  --camera-host IPV4        Enables the TCP connect, read and close tests against this host.
  --camera-port PORT        TCP port for those tests (default 8800).
  --refused-port PORT       Enables a connection-refused test on this closed port of the camera host.
  --expect-onvif            Fails the WS-Discovery test when no ProbeMatches reply arrives.
  --broadcast-port PORT     Enables a UDP broadcast exchange test (also needs --broadcast-payload-hex).
  --broadcast-host IPV4     Broadcast destination (default 255.255.255.255).
  --broadcast-payload-hex H Payload bytes for the broadcast exchange, supplied by the caller.
  --poll-slice-ms N         Probe interval in milliseconds, 1 to 100 (default 5).
  --cycles N                Connect and close cycles, 1 to 50 (default 5).
  --reveal-addresses        Shows full source addresses instead of masked ones.
USAGE
}

is_ipv4() { [[ $1 =~ ^(0|[1-9][0-9]{0,2})(\.(0|[1-9][0-9]{0,2})){3}$ ]]; }
is_port() { [[ $1 =~ ^[0-9]{1,5}$ ]] && (( $1 >= 1 && $1 <= 65535 )); }
require_value() { [[ $# -ge 2 ]] || { printf 'Missing value for %s.\n' "$1" >&2; exit 2; }; }

camera_host=
camera_port=8800
refused_port=
expect_onvif=false
broadcast_host=255.255.255.255
broadcast_port=
broadcast_payload=
poll_slice=5
cycles=5
reveal=false

while [[ $# -gt 0 ]]; do
    case $1 in
        --camera-host) require_value "$@"; camera_host=$2; shift 2 ;;
        --camera-port) require_value "$@"; camera_port=$2; shift 2 ;;
        --refused-port) require_value "$@"; refused_port=$2; shift 2 ;;
        --expect-onvif) expect_onvif=true; shift ;;
        --broadcast-host) require_value "$@"; broadcast_host=$2; shift 2 ;;
        --broadcast-port) require_value "$@"; broadcast_port=$2; shift 2 ;;
        --broadcast-payload-hex) require_value "$@"; broadcast_payload=$2; shift 2 ;;
        --poll-slice-ms) require_value "$@"; poll_slice=$2; shift 2 ;;
        --cycles) require_value "$@"; cycles=$2; shift 2 ;;
        --reveal-addresses) reveal=true; shift ;;
        -h|--help) usage; exit 0 ;;
        *) printf 'Unknown argument: %s\n' "$1" >&2; usage >&2; exit 2 ;;
    esac
done

if [[ -n $camera_host ]] && ! is_ipv4 "$camera_host"; then printf 'Invalid --camera-host.\n' >&2; exit 2; fi
if ! is_port "$camera_port"; then printf 'Invalid --camera-port.\n' >&2; exit 2; fi
if [[ -n $refused_port ]]; then
    is_port "$refused_port" || { printf 'Invalid --refused-port.\n' >&2; exit 2; }
    [[ -n $camera_host ]] || { printf '--refused-port needs --camera-host.\n' >&2; exit 2; }
fi
if ! is_ipv4 "$broadcast_host"; then printf 'Invalid --broadcast-host.\n' >&2; exit 2; fi
if [[ -n $broadcast_port ]]; then
    is_port "$broadcast_port" || { printf 'Invalid --broadcast-port.\n' >&2; exit 2; }
    [[ $broadcast_payload =~ ^([0-9a-fA-F]{2})+$ ]] || { printf '--broadcast-port needs a valid --broadcast-payload-hex.\n' >&2; exit 2; }
fi
[[ $poll_slice =~ ^[0-9]+$ ]] && (( poll_slice >= 1 && poll_slice <= 100 )) || { printf 'Invalid --poll-slice-ms.\n' >&2; exit 2; }
[[ $cycles =~ ^[0-9]+$ ]] && (( cycles >= 1 && cycles <= 50 )) || { printf 'Invalid --cycles.\n' >&2; exit 2; }

probe_dir=$project_dir/dist/transport-probe
staging_dir=$(mktemp -d "${TMPDIR:-/tmp}/tizen-camera-v380-probe.XXXXXX")
trap 'rm -rf -- "$staging_dir"' EXIT

"$project_dir/transport/sdk/build-native.sh" --output-dir "$staging_dir/native"

mkdir -p -- "$staging_dir/widget/transport/native" "$staging_dir/widget/probe"
cp -- "$project_dir/web/transport/"*.js "$staging_dir/widget/transport/"
cp -- "$staging_dir/native/tizenCameraSockets.js" "$staging_dir/widget/transport/native/tizenCameraSockets.js"
cp -- "$project_dir/transport/probe/index.html" "$project_dir/transport/probe/config.xml" "$staging_dir/widget/"
cp -- "$project_dir/transport/probe/probeSuite.js" "$project_dir/transport/probe/probe.js" "$staging_dir/widget/probe/"

{
    printf 'window.TRANSPORT_PROBE_CONFIG = {\n'
    printf '    "cameraHost": "%s",\n' "$camera_host"
    printf '    "cameraPort": %s,\n' "$camera_port"
    printf '    "refusedPort": %s,\n' "${refused_port:-0}"
    printf '    "expectOnvif": %s,\n' "$expect_onvif"
    if [[ -n $broadcast_port ]]; then
        printf '    "broadcast": { "host": "%s", "port": %s, "payloadHex": "%s" },\n' "$broadcast_host" "$broadcast_port" "$broadcast_payload"
    else
        printf '    "broadcast": null,\n'
    fi
    printf '    "pollSliceMs": %s,\n' "$poll_slice"
    printf '    "cycles": %s,\n' "$cycles"
    printf '    "revealAddresses": %s\n' "$reveal"
    printf '};\n'
} >"$staging_dir/widget/probe.config.js"

rm -rf -- "$probe_dir"
mkdir -p -- "$project_dir/dist"
mv -T -- "$staging_dir/widget" "$probe_dir"
printf 'Transport probe ready in %s\n' "$probe_dir"
