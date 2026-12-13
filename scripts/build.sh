#!/usr/bin/env bash
set -euo pipefail

project_dir=$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
cd -- "$project_dir"

target=wasm32-unknown-unknown
target_dir="$project_dir/target"
web_dir="$project_dir/web"
app_dir="$project_dir/dist/app"
wasm_file="$target_dir/$target/release/tizen_camera_v380.wasm"

if ! command -v cargo >/dev/null 2>&1; then
    printf 'Cargo not found in PATH.\n' >&2
    exit 1
fi

if [[ ! -d "$web_dir" ]]; then
    printf 'Web directory not found: %s\n' "$web_dir" >&2
    exit 1
fi

cargo build --locked --release --target "$target" --target-dir "$target_dir"

if [[ ! -f "$wasm_file" ]]; then
    printf 'WebAssembly file not found: %s\n' "$wasm_file" >&2
    exit 1
fi

mkdir -p -- "$project_dir/dist"
staging_dir=$(mktemp -d "$project_dir/dist/.staging.XXXXXX")
trap 'rm -rf -- "$staging_dir"' EXIT

mkdir -- "$staging_dir/app"
cp -R -- "$web_dir/." "$staging_dir/app/"
cp -- "$wasm_file" "$staging_dir/app/tizen_camera_v380.wasm"

rm -rf -- "$app_dir"
mv -T -- "$staging_dir/app" "$app_dir"
