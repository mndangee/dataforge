# GitHub Release 설명문 템플릿

앱 버전은 `package.json`의 `version`과 맞추고 Git 태그에는 같은 버전 앞에 `v`를 붙입니다.

아래 블록을 복사해 Releases → **Describe this release**에 붙여 넣고, `vX.Y.Z`·날짜·체크리스트만 바꿔 쓰면 됩니다.

---

## vX.Y.Z (YYYY-MM-DD)

### 한 줄 요약

DummyBridge 데스크톱 빌드 — 로컬 모의 API·더미 응답 연결·프로젝트 서버 자동 실행 포함.

### 포함 파일 (Assets)

| 파일 | 설명 |
|------|------|
| `DummyBridge-X.Y.Z-windows-x64.exe` | Windows x64 포터블 실행 파일 |
| `DummyBridge-X.Y.Z-macos-arm64.zip` | macOS Apple Silicon용 앱과 `open.mac.command` |

Assets에는 위 두 파일을 첨부하고, 각 운영체제의 다운로드 링크를 안내합니다. SHA-256은 파일명 아래에서 확인할 수 있습니다.

### 설치 · 실행

- **macOS**에서는 ZIP을 풀고 해당 폴더의 터미널에서 `./open.mac.command`를 실행합니다. 로컬 서명 빌드로 Apple 공증이 없어 macOS에서 첫 실행 승인을 요청할 수 있습니다.
- **Windows**: 내려받은 EXE를 바로 실행합니다. 별도 설치는 필요하지 않습니다.

### 주요 기능 (이번 빌드 기준)

- 프로젝트·API·JSON 응답 관리 (Electron 시 디스크 저장)
- **더미 응답 연결**: 모의 서버 ON/OFF, 포트, 프로토콜 프로필(트랜 ID + responseMessage / 일반 JSON REST)
- **업스트림 자동 실행**: 백엔드 작업 폴더·포트·(선택) Node 경로·커스텀 명령

### 문서

- [README](https://github.com/mndangee/dataforge/blob/master/README.md) — 설치·빌드·다운로드 표
- [프로젝트 전체 동작 가이드](https://github.com/mndangee/dataforge/blob/master/docs/project-full-flow-usage.md)

### Node 관련 (사용자 안내)

- **앱(EXE/ZIP) 실행**: Electron에 런타임이 포함되어 있어 **시스템에 Node가 없어도** 됩니다.
- **업스트림 자동 실행**을 쓰는 경우에만 별도 **Node(또는 설정한 node.exe 경로)**가 필요할 수 있습니다.

### 소스에서 빌드하려면

```bash
git clone https://github.com/mndangee/dataforge.git
cd dataforge
npm install
npm run build:mac   # Mac 로컬 테스트
npm run build:win   # Windows x64
```

산출물은 저장소의 `dist/`에 생성됩니다. Mac의 `-test.zip`은 로컬 테스트용입니다. Mac 배포용 ZIP은 `npm run build:mac:release`로 만듭니다.

### 알려진 제한

- Windows에서 **업스트림 커스텀 명령**은 `cmd /c` 기준으로 실행됩니다. 셸 전용(`sh -lc`) 스크립트는 Mac/Linux에 맞춰 작성하세요.
- 릴리스에 바이너리를 첨부하지 않은 경우, 위 **소스에서 빌드** 절을 안내하세요.

---

## 짧은 버전 (패치·핫픽스용)

```
## v0.1.1

- 수정: …
- 문서: …

**Assets:** macOS `DummyBridge-X.Y.Z-macos-arm64.zip`, Windows `DummyBridge-X.Y.Z-windows-x64.exe`

**문서:** README · docs/project-full-flow-usage.md
```
