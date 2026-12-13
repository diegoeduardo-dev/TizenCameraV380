#!/usr/bin/env bash
set -euo pipefail

script_dir=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
project_dir=$(CDPATH= cd -- "$script_dir/../.." && pwd -P)
source "$script_dir/sdk-env.sh"

output_dir=$project_dir/dist/transport-native
while [[ $# -gt 0 ]]; do
    case $1 in
        --output-dir)
            [[ $# -ge 2 ]] || { printf 'Missing value for --output-dir.\n' >&2; exit 2; }
            output_dir=$2
            shift 2
            ;;
        *)
            printf 'Unknown argument: %s\n' "$1" >&2
            exit 2
            ;;
    esac
done

source_file=$project_dir/transport/native/tizen_camera_socket_shim.c
module_file=$output_dir/tizenCameraSockets.js
exported_functions='["_malloc","_free"]'
runtime_methods='["UTF8ToString"]'

sdk_ensure
mkdir -p -- "$output_dir"
staging_dir=$(mktemp -d "$output_dir/.build.XXXXXX")
trap 'rm -rf -- "$staging_dir"' EXIT

sdk_run_emcc \
    -Os -std=c11 -Wall -Wextra -Werror \
    "-DCT_SDK_VERSION=\"$sdk_version\"" \
    -s ENVIRONMENT_MAY_BE_TIZEN=1 \
    -s WASM=1 \
    -s MODULARIZE=1 \
    -s EXPORT_NAME=createTizenCameraSocketModule \
    -s SINGLE_FILE=1 \
    -s ALLOW_MEMORY_GROWTH=1 \
    -s ASSERTIONS=0 \
    -s "EXPORTED_FUNCTIONS=$exported_functions" \
    -s "EXPORTED_RUNTIME_METHODS=$runtime_methods" \
    "$source_file" \
    -o "$staging_dir/tizenCameraSockets.js"

[[ -s $staging_dir/tizenCameraSockets.js ]] || { printf 'Native module was not produced.\n' >&2; exit 1; }
mv -f -- "$staging_dir/tizenCameraSockets.js" "$module_file"
printf 'Built %s with Samsung Emscripten %s.\n' "$module_file" "$sdk_version"
