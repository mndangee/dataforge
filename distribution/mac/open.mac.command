#!/bin/zsh
set -eu
export LC_ALL=C

folder=${0:A:h}
app="$folder/DummyBridge.app"
bundle_id=io.github.mndangee.dummybridge

if [[ ! -d "$app" || -L "$app" ]]; then
  print -u2 'DummyBridge.app과 open.mac.command를 같은 폴더에 두고 실행해 주세요.'
  exit 1
fi
if ! /usr/bin/codesign --verify --deep --strict -R "=identifier \"$bundle_id\"" "$app"; then
  print -u2 '앱을 검증할 수 없습니다. 공식 릴리즈에서 ZIP을 다시 받아 주세요.'
  exit 1
fi

# Only prepare a downloaded, ad hoc signed copy. Leave other launches to macOS.
if ! /usr/bin/xattr -p com.apple.quarantine "$app" >/dev/null 2>&1; then
  exec /usr/bin/open "$app"
fi
signature=$(/usr/bin/codesign -d --verbose=3 "$app" 2>&1)
if ! /usr/bin/grep -qx 'Signature=adhoc' <<< "$signature"; then
  exec /usr/bin/open "$app"
fi

# A managed Mac or an unexpected policy verdict always uses the system opener.
enrollment=$(/usr/bin/profiles status -type enrollment 2>/dev/null) || exec /usr/bin/open "$app"
if ! /usr/bin/grep -qx 'MDM enrollment: No' <<< "$enrollment" ||
   ! /usr/bin/grep -qx 'Enrolled via DEP: No' <<< "$enrollment"; then
  exec /usr/bin/open "$app"
fi
for policy in '/Library/Managed Preferences/com.apple.systempolicy.control' "/Library/Managed Preferences/$(/usr/bin/id -un)/com.apple.systempolicy.control" /Library/Preferences/com.apple.systempolicy.control; do
  if [[ $(/usr/bin/defaults read "$policy" DisableOverride 2>/dev/null || true) == 1 ]]; then
    exec /usr/bin/open "$app"
  fi
done
if verdict=$(/usr/sbin/spctl --assess --type execute --verbose=4 "$app" 2>&1); then
  exec /usr/bin/open "$app"
elif [[ "$verdict" != "$app: rejected" ]]; then
  exec /usr/bin/open "$app"
fi

cdhash=$(/usr/bin/sed -n 's/^CDHash=//p' <<< "$signature")
[[ "$cdhash" =~ '^[0-9a-f]{40}$' ]] || exit 1
trusted=$(/usr/bin/defaults read "$bundle_id" ApprovedMacReleaseCDHash 2>/dev/null || true)

if [[ "$trusted" != "$cdhash" ]]; then
  # Trust originates outside the download. The release ZIP seals the executable
  # whose CodeDirectory, in turn, seals the resources and nested code above.
  version=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app/Contents/Info.plist")
  [[ "$version" =~ '^[0-9]+\.[0-9]+\.[0-9]+$' ]] || exec /usr/bin/open "$app"
  case $(/usr/bin/lipo -archs "$app/Contents/MacOS/DummyBridge") in
    arm64) arch=arm64 ;;
    x86_64) arch=x64 ;;
    *) exec /usr/bin/open "$app" ;;
  esac
  name="DummyBridge-${version}-macos-${arch}.zip"
  archive="$folder/../$name"
  [[ -f "$archive" ]] || archive="$HOME/Downloads/$name"
  if [[ ! -t 0 || ! -f "$archive" ]]; then
    print -u2 "공식 $name 파일을 다운로드 폴더에 두고 터미널에서 실행하면 이 빌드를 확인할 수 있습니다."
    exec /usr/bin/open "$app"
  fi
  print "이 Mac에서 DummyBridge $version의 첫 실행을 허용하려면 아래 공식 릴리즈에 표시된 Mac ZIP의 SHA-256을 붙여 넣으세요."
  print "https://github.com/mndangee/dataforge/releases/tag/v$version"
  print '확인 후 이 앱만 로컬 서명하고 다운로드 격리 표시를 해제합니다. Enter만 누르면 macOS 기본 방식으로 엽니다.'
  IFS= read -r expected || exit 1
  [[ -n "$expected" ]] || exec /usr/bin/open "$app"
  expected=${expected#sha256:}
  [[ "$expected" =~ '^[[:xdigit:]]{64}$' ]] || { print -u2 'SHA-256은 64자리 16진수입니다.'; exit 1; }
  actual=$(/usr/bin/shasum -a 256 < "$archive")
  if [[ "${actual%% *}" != "${expected:l}" ]]; then
    print -u2 'ZIP이 공식 SHA-256과 일치하지 않습니다.'
    exit 1
  fi
  tempdir=$(/usr/bin/mktemp -d)
  trap '/bin/rm -f "$tempdir/DummyBridge"; /bin/rmdir "$tempdir"' EXIT
  /usr/bin/unzip -p "$archive" "DummyBridge-$arch-macos/DummyBridge.app/Contents/MacOS/DummyBridge" > "$tempdir/DummyBridge"
  reference=$(/usr/bin/codesign -d --verbose=3 "$tempdir/DummyBridge" 2>&1)
  if ! /usr/bin/grep -qx "CDHash=$cdhash" <<< "$reference"; then
    print -u2 '현재 앱이 확인한 릴리즈의 앱과 일치하지 않습니다.'
    exit 1
  fi
  /bin/rm -f "$tempdir/DummyBridge"
  /bin/rmdir "$tempdir"
  trap - EXIT
fi

# Re-sign only the outer bundle and preserve the Electron runtime entitlements.
/usr/bin/codesign --force --sign - --preserve-metadata=identifier,entitlements,flags,requirements,runtime "$app"
/usr/bin/codesign --verify --deep --strict -R "=identifier \"$bundle_id\" and cdhash H\"$cdhash\"" "$app"
/usr/bin/xattr -d com.apple.quarantine "$app"
if [[ "$trusted" != "$cdhash" ]]; then
  /usr/bin/defaults write "$bundle_id" ApprovedMacReleaseCDHash -string "$cdhash"
fi
exec /usr/bin/open "$app"
