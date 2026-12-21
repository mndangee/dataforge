#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

fail() {
  echo "$1" >&2
  exit 1
}

[[ "$(uname -s)" == Darwin ]] || fail "Mac에서 실행해 주세요."
arch="${1:-arm64}"
mode="${2:-release}"
case "$arch" in
  arm64) app="dist/mac-arm64/DummyBridge.app" ;;
  x64) app="dist/mac/DummyBridge.app" ;;
  *) fail "지원하는 아키텍처는 arm64와 x64입니다." ;;
esac

version=$(node -p 'require("./package.json").version')
case "$mode" in
  test) suffix="-test" ;;
  release) suffix="" ;;
  *) fail "test 또는 release를 지정해 주세요." ;;
esac
zip="dist/DummyBridge-${version}-macos-${arch}${suffix}.zip"

if [[ "${3:-}" != --prebuilt ]]; then
  npm run build
fi

# Sign during packaging. Launching the app never needs a signing identity.
CSC_IDENTITY_AUTO_DISCOVERY=false node_modules/.bin/electron-builder \
  --mac dir "--$arch" --publish never -c.mac.identity=- -c.mac.notarize=false
[[ -d "$app" ]] || fail "빌드한 앱을 찾을 수 없습니다."

# Keep previous packages intact until the exact ZIP to be distributed passes verification.
stage=$(mktemp -d dist/.mac-bundle.XXXXXXXX)
trap 'rm -rf "$stage"' EXIT
folder="DummyBridge-$arch-macos"
bundle="$stage/$folder"
mkdir "$bundle"
ditto "$app" "$bundle/DummyBridge.app"
cp distribution/mac/{open.mac.command,README-MAC.txt} "$bundle/"
chmod +x "$bundle/open.mac.command"
ditto -c -k --sequesterRsrc --keepParent "$bundle" "$stage/bundle.zip"

ditto -x -k "$stage/bundle.zip" "$stage/unpacked"
copy="$stage/unpacked/$folder"
[[ -x "$copy/open.mac.command" ]] || fail "압축 해제 후 실행 파일의 권한을 확인해 주세요."
cmp "$copy/open.mac.command" distribution/mac/open.mac.command
cmp "$copy/README-MAC.txt" distribution/mac/README-MAC.txt
codesign --verify --deep --strict -R '=identifier "io.github.mndangee.dummybridge"' "$copy/DummyBridge.app"
/bin/zsh -n "$copy/open.mac.command"
if ! codesign -d --verbose=3 "$copy/DummyBridge.app" 2>&1 | grep -Fx 'Signature=adhoc' >/dev/null; then
  fail "ZIP 안의 앱에서 로컬 서명을 확인하지 못했습니다."
fi
mv -f "$stage/bundle.zip" "$zip"
echo "Mac ZIP 생성 완료  $zip"
