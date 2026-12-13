#!/usr/bin/env bash
set -euo pipefail

project_dir=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
cd -- "$project_dir"

with_sdk=false
for argument in "$@"; do
    case $argument in
        --with-sdk) with_sdk=true ;;
        *) printf 'Usage: %s [--with-sdk]\n' "$0" >&2; exit 2 ;;
    esac
done

command -v node >/dev/null 2>&1 || { printf 'Node.js 20 or newer is required.\n' >&2; exit 1; }
command -v gcc >/dev/null 2>&1 || { printf 'gcc is required for the native socket adapter test.\n' >&2; exit 1; }

work_dir=$(mktemp -d "${TMPDIR:-/tmp}/tizen-camera-v380-transport-test.XXXXXX")
trap 'rm -rf -- "$work_dir"' EXIT

printf '== Native socket adapter against real loopback sockets\n'
gcc -std=c11 -Wall -Wextra -Werror -O1 "$project_dir/transport/native/tests/shim_host_test.c" -o "$work_dir/shim_host_test"
"$work_dir/shim_host_test"

if [[ $with_sdk == true ]]; then
    printf '== Samsung Emscripten build\n'
    "$project_dir/transport/sdk/build-native.sh"
    export TIZEN_CAMERA_REQUIRE_SDK_TESTS=1
fi

printf '== JavaScript transport tests\n'
node --test --test-timeout=60000 "$project_dir/transport/tests/"
