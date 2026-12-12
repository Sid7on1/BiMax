# Install Bimax for Mac

The packaged app includes its coding engine and declares macOS 13 as its minimum.
Use `arm64` for Apple Silicon or `x64` for Intel. The local arm64 build was launched
and tested on a development Mac. The Intel launcher is outside that test result.

## Build from source

Use Node 24.15 or newer within Node 24, Bun, and Apple developer tools. You need
access to the `bimax-mobile` repository used by the app's dependencies. From a
fresh Bimax checkout, prepare the same dependency layout as [CI](../.github/workflows/ci.yml).

```sh
mobile_revision=$(awk '$1 == "BIMAX_MOBILE_REVISION:" { print $2; exit }' .github/workflows/ci.yml)
mkdir -p .deps
git clone --no-checkout https://github.com/Sid7on1/bimax-mobile.git .deps/bimax-mobile
git -C .deps/bimax-mobile checkout --detach "$mobile_revision"
npm ci
npm --prefix .deps/bimax-mobile ci
npm --prefix app ci
bash app/scripts/build-local-mac.sh arm64 --dmg
```

Use `x64` in the last command for Intel. Omit `--dmg` to build just `Bimax.app`.
The [builder](../app/scripts/mac-build.mjs) prints the exact output paths and verifies
the app's local signature. This build uses a local signing identity and is unnotarized.

## Open or replace the app

Open the built app directly, or open the DMG and copy `Bimax.app` to Applications.
For a manual update, quit Bimax and save the previous bundle before replacing it.
The profile lives separately at `~/Library/Application Support/Bimax`.

Sign in. From Welcome, use **Set up a model** to save a provider API key, then
**Open project** to choose a folder. The composer opens in that project. See the
[verified behavior and known issues](STATUS.md) for the local model picker.
