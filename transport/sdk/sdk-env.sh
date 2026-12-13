#!/usr/bin/env bash

sdk_version=1.39.4.7
sdk_archive_name=emscripten-1.39.4.7-linux64.zip
sdk_archive_url=https://developer.samsung.com/smarttv/file/a5013a65-af11-4b59-844f-2d34f14d19a9
sdk_archive_sha256=448c61e0ffdcc013536600eeb2e764abfa4ec49177489a563be27e3d2a5d8f4e
sdk_archive_bytes=223487079

sdk_cache_root=${TIZEN_CAMERA_CACHE_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/TizenCameraV380}/samsung-emscripten
sdk_install_dir=$sdk_cache_root/$sdk_version
sdk_toolchain_dir=$sdk_install_dir/toolchain
sdk_python=${TIZEN_CAMERA_PYTHON:-python3}

sdk_fail() {
    printf 'sdk: %s\n' "$*" >&2
    return 1
}

sdk_log() {
    printf 'sdk: %s\n' "$*" >&2
}

sdk_is_valid_root() {
    local root=$1
    local version_file=$root/fastcomp/emscripten/emscripten-version.txt
    [[ -f $version_file ]] || return 1
    [[ $(tr -d '"[:space:]' <"$version_file") == "$sdk_version" ]] || return 1
    [[ -f $root/fastcomp/emscripten/src/library_tizen_sockfs.js ]] || return 1
    [[ -x $root/fastcomp/fastcomp/bin/clang ]] || return 1
    [[ -x $root/node/12.9.1_64bit/bin/node ]] || return 1
}

sdk_check_platform() {
    local system machine
    system=$(uname -s)
    machine=$(uname -m)
    if [[ $system != Linux || $machine != x86_64 ]]; then
        sdk_fail "The Samsung Emscripten $sdk_version toolchain is only prepared for Linux x86_64 (found $system $machine). Set TIZEN_CAMERA_EMSDK_DIR to an installed copy."
    fi
}

sdk_verify_archive() {
    local archive=$1
    local actual_bytes actual_sha
    [[ -f $archive ]] || return 1
    actual_bytes=$(stat -c %s -- "$archive")
    if [[ $actual_bytes != "$sdk_archive_bytes" ]]; then
        sdk_log "Archive size $actual_bytes does not match the expected $sdk_archive_bytes bytes."
        return 1
    fi
    actual_sha=$(sha256sum -- "$archive" | cut -d ' ' -f 1)
    if [[ $actual_sha != "$sdk_archive_sha256" ]]; then
        sdk_log "Archive SHA-256 $actual_sha does not match the pinned $sdk_archive_sha256."
        return 1
    fi
    unzip -tq -- "$archive" >/dev/null || return 1
    if unzip -Z1 -- "$archive" | grep -Eq '(^/|(^|/)\.\.(/|$))'; then
        sdk_log "Archive contains unsafe paths."
        return 1
    fi
}

sdk_fetch_archive() {
    local archive=$1
    local partial=$archive.part
    if [[ ${TIZEN_CAMERA_SDK_DOWNLOAD:-1} == 0 ]]; then
        sdk_fail "Samsung Emscripten $sdk_version is not installed and downloads are disabled (TIZEN_CAMERA_SDK_DOWNLOAD=0)."
        return 1
    fi
    command -v curl >/dev/null 2>&1 || { sdk_fail "curl is required to download the SDK."; return 1; }
    mkdir -p -- "$(dirname -- "$archive")"
    sdk_log "Downloading $sdk_archive_name ($sdk_archive_bytes bytes) from developer.samsung.com."
    curl --fail --location --silent --show-error --proto '=https' --tlsv1.2 --output "$partial" "$sdk_archive_url" || {
        rm -f -- "$partial"
        sdk_fail "Download failed."
        return 1
    }
    if ! sdk_verify_archive "$partial"; then
        rm -f -- "$partial"
        sdk_fail "Downloaded archive failed verification."
        return 1
    fi
    mv -T -- "$partial" "$archive"
}

sdk_extract_archive() {
    local archive=$1
    local partial=$sdk_install_dir.partial
    command -v unzip >/dev/null 2>&1 || { sdk_fail "unzip is required to extract the SDK."; return 1; }
    rm -rf -- "$partial"
    mkdir -p -- "$partial"
    sdk_log "Extracting the SDK into $sdk_install_dir."
    unzip -q -- "$archive" -d "$partial" || {
        rm -rf -- "$partial"
        sdk_fail "Extraction failed."
        return 1
    }
    if ! sdk_is_valid_root "$partial/emscripten-release-bundle/emsdk"; then
        rm -rf -- "$partial"
        sdk_fail "Extracted SDK does not have the expected layout."
        return 1
    fi
    rm -rf -- "$sdk_install_dir"
    mkdir -p -- "$sdk_install_dir"
    mv -T -- "$partial/emscripten-release-bundle/emsdk" "$sdk_install_dir/emsdk"
    rm -rf -- "$partial"
}

sdk_locate() {
    sdk_check_platform || return 1
    if [[ -n ${TIZEN_CAMERA_EMSDK_DIR:-} ]]; then
        if ! sdk_is_valid_root "$TIZEN_CAMERA_EMSDK_DIR"; then
            sdk_fail "TIZEN_CAMERA_EMSDK_DIR is not a Samsung Emscripten $sdk_version install: $TIZEN_CAMERA_EMSDK_DIR"
            return 1
        fi
        sdk_emsdk_dir=$TIZEN_CAMERA_EMSDK_DIR
        return 0
    fi
    if sdk_is_valid_root "$sdk_install_dir/emsdk"; then
        sdk_emsdk_dir=$sdk_install_dir/emsdk
        return 0
    fi

    local archive=${TIZEN_CAMERA_EMSCRIPTEN_ARCHIVE:-$sdk_cache_root/archives/$sdk_archive_name}
    if sdk_verify_archive "$archive"; then
        :
    elif [[ -n ${TIZEN_CAMERA_EMSCRIPTEN_ARCHIVE:-} ]]; then
        sdk_fail "TIZEN_CAMERA_EMSCRIPTEN_ARCHIVE failed verification."
        return 1
    else
        sdk_fetch_archive "$archive" || return 1
    fi
    sdk_extract_archive "$archive" || return 1
    sdk_emsdk_dir=$sdk_install_dir/emsdk
}

sdk_find_xml2_library() {
    local candidate
    candidate=$(ldconfig -p 2>/dev/null | awk '/libxml2\.so\.[0-9]+ / { print $NF; exit }')
    if [[ -z $candidate ]]; then
        for candidate in /usr/lib/libxml2.so.* /usr/lib64/libxml2.so.* /usr/lib/x86_64-linux-gnu/libxml2.so.*; do
            [[ -f $candidate ]] && break
            candidate=
        done
    fi
    printf '%s' "$candidate"
}

sdk_prepare_toolchain() {
    local emsdk=$sdk_emsdk_dir
    local toolchain=$sdk_toolchain_dir
    local clang=$emsdk/fastcomp/fastcomp/bin/clang
    mkdir -p -- "$toolchain/cache" "$toolchain/tmp"

    cat >"$toolchain/em.cfg" <<CONFIG
import os
ROOT = '$emsdk/fastcomp'
EMSCRIPTEN_ROOT = os.path.join(ROOT, 'emscripten')
LLVM_ROOT = os.path.join(ROOT, 'fastcomp', 'bin')
BINARYEN_ROOT = ROOT
EMSCRIPTEN_NATIVE_OPTIMIZER = os.path.join(ROOT, 'bin', 'optimizer')
NODE_JS = '$emsdk/node/12.9.1_64bit/bin/node'
JS_ENGINES = [NODE_JS]
COMPILER_ENGINE = NODE_JS
TEMP_DIR = '$toolchain/tmp'
CONFIG

    local library_path=
    if ldd "$clang" 2>/dev/null | grep -q 'libxml2\.so\.2 => not found'; then
        local xml2
        xml2=$(sdk_find_xml2_library)
        if [[ -z $xml2 ]]; then
            sdk_fail "The SDK compiler needs libxml2.so.2 and no libxml2 library was found. Install libxml2 or a libxml2 legacy package."
            return 1
        fi
        mkdir -p -- "$toolchain/compat-libs"
        ln -sf -- "$xml2" "$toolchain/compat-libs/libxml2.so.2"
        library_path=$toolchain/compat-libs
        sdk_log "Using $xml2 as libxml2.so.2 for the SDK compiler."
    fi

    local python_path=
    if ! "$sdk_python" -c 'import distutils.spawn' >/dev/null 2>&1; then
        mkdir -p -- "$toolchain/python-compat/distutils"
        : >"$toolchain/python-compat/distutils/__init__.py"
        cat >"$toolchain/python-compat/distutils/spawn.py" <<'PYTHON'
import shutil


def find_executable(executable, path=None):
    return shutil.which(executable, path=path)
PYTHON
        python_path=$toolchain/python-compat
        sdk_log "Using a distutils.spawn compatibility module for $("$sdk_python" --version 2>&1)."
    fi

    sdk_env=(
        "EM_CONFIG=$toolchain/em.cfg"
        "EM_CACHE=$toolchain/cache"
        "EMCC_SKIP_SANITY_CHECK=1"
        "LD_LIBRARY_PATH=${library_path}${library_path:+${LD_LIBRARY_PATH:+:}}${LD_LIBRARY_PATH:-}"
        "PYTHONPATH=${python_path}${python_path:+${PYTHONPATH:+:}}${PYTHONPATH:-}"
        "PYTHONDONTWRITEBYTECODE=1"
    )
}

sdk_run_emcc() {
    local errors status
    errors=$(mktemp)
    set +e
    env "${sdk_env[@]}" "$sdk_python" "$sdk_emsdk_dir/fastcomp/emscripten/emcc.py" "$@" 2>"$errors"
    status=$?
    set -e
    grep -v -e 'no version information available' -e '^cache:INFO:' "$errors" >&2 || true
    rm -f -- "$errors"
    return "$status"
}

sdk_ensure() {
    sdk_locate || return 1
    sdk_prepare_toolchain || return 1
}
