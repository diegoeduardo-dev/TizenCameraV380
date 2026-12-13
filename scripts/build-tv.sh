#!/usr/bin/env bash
set -euo pipefail

project_dir=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
cd -- "$project_dir"

app_dir=$project_dir/dist/app
native_dir=$app_dir/transport/native

staging_dir=$(mktemp -d "${TMPDIR:-/tmp}/tizen-camera-v380-native.XXXXXX")
trap 'rm -rf -- "$staging_dir"' EXIT

"$project_dir/transport/sdk/build-native.sh" --output-dir "$staging_dir"

"$project_dir/scripts/build.sh"

mkdir -p -- "$native_dir"
cp -- "$staging_dir/tizenCameraSockets.js" "$native_dir/tizenCameraSockets.js"

for required in \
    "$app_dir/tizen_camera_v380.wasm" \
    "$app_dir/transport/transportWorker.js" \
    "$app_dir/transport/transportClient.js" \
    "$native_dir/tizenCameraSockets.js"; do
    if [[ ! -s $required ]]; then
        printf 'Deployable build is incomplete, missing: %s\n' "$required" >&2
        exit 1
    fi
done

printf 'Deployable build ready in %s\n' "$app_dir"
