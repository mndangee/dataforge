#!/bin/zsh
set -eu
app="${0:A:h}/DummyBridge.app"
if [[ ! -d "$app" || -L "$app" ]]; then
  print -u2 'DummyBridge.app과 open.mac.command를 같은 폴더에 두고 실행해 주세요.'
  exit 1
fi
print 'DummyBridge 앱을 확인하고 있습니다.'
if ! /usr/bin/codesign --verify --deep --strict -R '=identifier "io.github.mndangee.dummybridge"' "$app"; then
  print -u2 'DummyBridge 앱의 서명을 확인할 수 없습니다. 사용한 ZIP을 확인해 주세요.'
  exit 1
fi
print 'DummyBridge를 실행합니다.'
if ! /usr/bin/open "$app"; then
  print -u2 '앱을 열지 못했습니다. 위 오류와 macOS가 표시한 메시지를 확인해 주세요.'
  exit 1
fi
