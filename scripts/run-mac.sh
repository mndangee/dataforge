#!/usr/bin/env bash
# macOS에서 Apple 개발자 등록·릴리스 DMG 없이 DummyBridge 실행
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "이 스크립트는 macOS에서만 사용할 수 있습니다."
  exit 1
fi

export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
if [[ -s "$NVM_DIR/nvm.sh" ]]; then
  # shellcheck disable=SC1090
  set +u
  . "$NVM_DIR/nvm.sh"
  nvm use
  set -u
fi

usage() {
  cat <<'EOF'
사용법:
  ./run-mac              # 소스에서 개발 모드 실행 (권장, 서명 불필요)
  ./run-mac --app        # 로컬 .app 검증 후 실행
  npm run run:mac
  npm run run:mac:app

--app은 dist/의 앱 무결성을 확인한 뒤 엽니다. 앱이 없으면 소스에서 임시 서명된 앱을 빌드합니다.
EOF
}

find_built_app() {
  local candidates=(
    "dist/mac-arm64/DummyBridge.app"
    "dist/mac/DummyBridge.app"
    "dist/mac-universal/DummyBridge.app"
  )
  local p
  for p in "${candidates[@]}"; do
    if [[ -d "$p" ]]; then
      echo "$p"
      return 0
    fi
  done
  return 1
}

MODE="dev"
case "${1:-}" in
  "" ) MODE="dev" ;;
  --app | --build ) MODE="app" ;;
  -h | --help ) usage; exit 0 ;;
  * )
    echo "알 수 없는 옵션: $1"
    usage
    exit 1
    ;;
esac

if [[ "$MODE" == "dev" ]]; then
  echo "[run-mac] 개발 모드 — npm install 후 소스에서 바로 실행합니다 (Apple 개발자 등록 불필요)."
  echo "[run-mac] 종료: Ctrl+C"
  exec npm run dev
fi

APP_PATH=""
if APP_PATH="$(find_built_app)"; then
  echo "[run-mac] 기존 빌드 사용: $APP_PATH"
else
  echo "[run-mac] .app 이 없어 로컬 임시 서명으로 빌드합니다 (build:mac:unsigned)..."
  npm run build:mac:unsigned
  APP_PATH="$(find_built_app)" || true
fi

if [[ -z "$APP_PATH" || ! -d "$APP_PATH" ]]; then
  echo "[run-mac] dist/ 에 DummyBridge.app 을 찾을 수 없습니다. build:mac:unsigned 로그를 확인하세요."
  exit 1
fi

if ! /usr/bin/codesign --verify --deep --strict "$APP_PATH"; then
  echo "[run-mac] 앱 무결성을 확인할 수 없습니다. npm run build:mac:unsigned로 다시 빌드해 주세요."
  exit 1
fi
exec /usr/bin/open "$APP_PATH"
