<p align="center">
  <img src="docs/assets/cover.webp" width="100%" alt="Illustration of a TV showing a home's front entrance, with a security camera beside it">
  <br>
  <sub><i>Concept illustration.</i></sub>
</p>

<h1 align="center">TizenCameraV380</h1>

<p align="center">
  <strong>Your front-door camera, live on the living room TV.</strong>
  <br>
  Watch a V380-compatible camera with sound on your Samsung TV over your local network.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Samsung%20Tizen-10-1428A0?style=flat-square" alt="Samsung Tizen 10">
  <img src="https://img.shields.io/badge/V380-compatible-344A60?style=flat-square" alt="V380-compatible cameras">
  <img src="https://img.shields.io/badge/Local%20network-2E7D5B?style=flat-square" alt="Local network">
</p>

---

## Compatibility

Camera discovery, live H.264 video, and audio have been tested on a **Samsung UN70U8500FGXZD running Tizen 10** with a camera configured in V380 Pro. Compatibility can vary by camera firmware. Keep the camera and TV on the same local network.

This is an independent open-source project and is not affiliated with Samsung or V380.

## Install on your TV

### Build the TV package

The build is tested on Linux x86-64. Use stable Rust with `rustup`, plus Python 3, `curl`, `zip`, `unzip`, and `libxml2`. The TV build downloads the Samsung Emscripten SDK on first use if it cannot find a local copy. [SDK setup and cache options](transport/README.md#samsung-emscripten-sdk)

```sh
git clone https://github.com/diegoeduardo-dev/TizenCameraV380.git
cd TizenCameraV380
rustup target add wasm32-unknown-unknown
bash scripts/build-tv.sh

package_dir="$(mktemp -d)"
(cd dist/app && zip -qr "$package_dir/TizenCameraV380.wgt" .)
printf '%s\n' "$package_dir/TizenCameraV380.wgt"
```

### Enable Developer Mode

Connect the computer and TV to the same network. Open **Apps** on the TV, go to **App Settings**, and enter `12345` using the remote or on-screen keypad. Turn on **Developer Mode**, enter the computer's local IP address as the **Host PC IP**, and restart the TV. Find the TV's own IP address in its network settings. [Samsung Developer Mode guide](https://developer.samsung.com/smarttv/develop/getting-started/using-sdk/tv-device.html)

### Sign and install with Apps2Samsung

Install Apps2Samsung CLI on the computer. In the same terminal, replace the example address with your TV's IP and run the installer. [Apps2Samsung downloads](https://github.com/Apps2Samsung/Apps2Samsung/releases)

```sh
apps2samsung-cli install "$package_dir/TizenCameraV380.wgt" --tv 192.168.1.50 --samsung-cert --launch
```

In the Apps2Samsung desktop app, select your TV, choose **Samsung** signing under **Settings → Installing**, then choose **Install a file** on the **Install** tab and select the `TizenCameraV380.wgt` package.

The app needs a Samsung signing profile for your TV. Apps2Samsung prompts you to sign in to Samsung when it needs to create a certificate and reuses a valid profile that covers the TV. Keep a backup of that profile and reuse the original author certificate for updates. You can also create and manage a Samsung TV certificate with Tizen Studio's Certificate Manager. [Apps2Samsung certificate FAQ](https://github.com/Apps2Samsung/Apps2Samsung/wiki/FAQ#certificates) · [Samsung certificate guide](https://developer.samsung.com/smarttv/develop/getting-started/setting-up-sdk/creating-certificates.html)

## Watch your camera

1. Open **TizenCameraV380** and select **Add camera**. Use **Find cameras** to run the search again.
2. Pick your camera to fill its IP address. If the result has no **Device ID**, enter the ID shown for the device in V380 Pro. You can also enter the local IPv4 address manually.
3. Choose **Continue to login**, enter the camera's username and device password, then choose **Save and watch**. Camera metadata is stored locally and passwords are kept in the Tizen Key Manager (`tizen.keymanager`) rather than `localStorage`.

Use the language selector on the home screen to switch between **English (US)** and **Português (Brasil)**.

## Tests

```sh
cargo test
bash scripts/test-transport.sh --with-sdk
```
