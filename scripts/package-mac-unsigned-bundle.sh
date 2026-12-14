#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "macOS 배포 묶음은 Mac에서 생성해야 합니다."
  exit 1
fi

ARCH="${1:-arm64}"
case "$ARCH" in
  arm64)
    BUILD_SCRIPT="build:mac:unsigned:arm64"
    APP_PATH="dist/mac-arm64/DummyBridge.app"
    ;;
  x64)
    BUILD_SCRIPT="build:mac:unsigned:x64"
    APP_PATH="dist/mac/DummyBridge.app"
    ;;
  *)
    echo "지원하지 않는 아키텍처입니다: $ARCH (arm64 또는 x64)"
    exit 1
    ;;
esac

npm run "$BUILD_SCRIPT"

if [[ ! -d "$APP_PATH" ]]; then
  echo "빌드된 앱을 찾을 수 없습니다: $APP_PATH"
  exit 1
fi

BUNDLE_NAME="DummyBridge-$ARCH-macos"
BUNDLE_DIR="dist/$BUNDLE_NAME"
VERSION="$(node -p 'require("./package.json").version')"
ZIP_PATH="dist/DummyBridge-${VERSION}-macos-${ARCH}.zip"

rm -rf "$BUNDLE_DIR"
mkdir -p "$BUNDLE_DIR"

ditto "$APP_PATH" "$BUNDLE_DIR/DummyBridge.app"
cp distribution/mac/open.mac.command "$BUNDLE_DIR/open.mac.command"
cp distribution/mac/README-MAC.txt "$BUNDLE_DIR/README-MAC.txt"
chmod +x "$BUNDLE_DIR/open.mac.command"

codesign --verify --deep --strict "$BUNDLE_DIR/DummyBridge.app"
# Verify the actual ZIP before replacing a previous successful build.
STAGING_DIR="$(mktemp -d dist/.mac-bundle.XXXXXXXX)"
trap 'rm -rf "$STAGING_DIR"' EXIT
STAGED_ZIP="$STAGING_DIR/bundle.zip"
ditto -c -k --sequesterRsrc --keepParent "$BUNDLE_DIR" "$STAGED_ZIP"
unzip -p "$STAGED_ZIP" "$BUNDLE_NAME/open.mac.command" | cmp - distribution/mac/open.mac.command
unzip -p "$STAGED_ZIP" "$BUNDLE_NAME/README-MAC.txt" | cmp - distribution/mac/README-MAC.txt
mv -f "$STAGED_ZIP" "$ZIP_PATH"
# Keep the old local build path usable by release workflows and existing scripts.
ln -sfn "${ZIP_PATH##*/}" "dist/$BUNDLE_NAME.zip"

echo "배포용 ZIP을 만들었습니다: $ZIP_PATH"

