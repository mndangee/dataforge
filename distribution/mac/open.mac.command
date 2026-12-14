#!/bin/zsh
set -e

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_PATH="$SCRIPT_DIR/DummyBridge.app"

if [ ! -d "$APP_PATH" ]; then
  echo "DummyBridge.app을 찾을 수 없습니다: $APP_PATH"
  echo "이 파일을 DummyBridge.app과 같은 폴더에 두고 실행해 주세요."
  read -k 1 "?아무 키나 누르면 종료합니다."
  exit 1
fi

if ! /usr/bin/codesign --verify --deep --strict "$APP_PATH"; then
  echo "앱 무결성을 확인할 수 없습니다. 공식 릴리즈에서 ZIP을 다시 받아 주세요."
  exit 1
fi

exec /usr/bin/open "$APP_PATH"
