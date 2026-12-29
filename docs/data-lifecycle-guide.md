# 데이터 생성 · 저장 · 삭제 — 코드 따라가기 가이드

> 이 문서는 **프로젝트(폴더)** 와 **API 화면에서의 “선택한 응답”** 이 어디서 만들어지고, 어디에 쓰이고, 어떻게 지워지는지 **파일 이름과 함수 이름**으로 정리합니다.  
> 아래 **「PDF로 보기」** 를 참고하면 같은 내용을 PDF로 저장해 볼 수 있습니다.

---

## 1. 먼저 알아두면 좋은 것: 두 갈래 저장소

앱은 **렌더러(React)** 에서 `src/libs/projects/store.ts` 를 통해 데이터를 다룹니다.  
그 안에서 **디스크 API가 있으면 Electron**, 없으면 **브라우저 localStorage** 로 갈립니다.

| 구분 | 언제? | 실제 저장 |
|------|--------|-----------|
| **A. 디스크 (Electron)** | `window.api.projects` 가 있거나, `ipcRenderer.invoke("project-fs:…")` 를 쓸 수 있을 때 | `{userData}/DummyBridge-projects/{폴더명}/project.json` 등 |
| **B. localStorage 폴백** | 위 API가 없을 때 (브라우저만 띄운 경우 등) | 프로젝트 저장 키에 JSON 배열 통째로 |

분기 코드 위치: **`src/libs/projects/store.ts`** 의 `getProjectsApi()`, `addProject`, `deleteProjects`, `updateProjectFavorite`, `hydrateProjects`.

---

## 2. 코드 지도 (어떤 파일을 보면 되나요?)

| 역할 | 파일 경로 |
|------|-----------|
| **목록·생성·삭제·즐겨찾기 (UI에서 쓰는 진입점)** | `src/libs/projects/store.ts` |
| **디스크에 폴더/JSON 읽기·쓰기 (메인 프로세스)** | `src/electron/main/project-fs.ts` |
| **렌더러 → 메인 IPC 노출 (preload)** | `src/electron/preload/index.ts` |
| **앱 시작 시 디스크에서 목록 채우기** | `src/electron/renderer/App.tsx` → `hydrateProjects()` |
| **프로젝트 생성 모달에서 저장 버튼** | `src/components/main/CreateProjectModal.tsx` → `addProject()` |
| **카드에서 즐겨찾기·삭제** | `src/components/main/ProjectCard.tsx` → `updateProjectFavorite()`, `deleteProjects()` |
| **폴더별 API 응답 선택** | `src/libs/projects/mock-selection.ts` (`mockResponseValuesByApi`) |
| **그 응답을 고를 때 저장하는 화면** | `src/app/api/page.tsx`, `src/app/api/json/page.tsx` |
| **폴더 구조 설명(주석)** | `src/libs/project-fs/layout.ts` |

---

## 3. 생성 (Create)

### 3.1 사용자가 “프로젝트 만들기”를 누르면

1. **`CreateProjectModal`** 이 `addProject({ name, description, isFavorite })` 를 호출합니다.  
   - 파일: `src/components/main/CreateProjectModal.tsx`

2. **`addProject`** (`store.ts`)  
   - 이름이 비어 있으면 `{ ok: false, error: "empty-name" }` 로 끝.  
   - **디스크 모드**: `disk.create(input)` → 내부적으로 IPC **`project-fs:create`**.  
   - **localStorage 모드**: `createProjectRecord()` 로 객체를 만들고, 기존 배열에 붙인 뒤 **`writeLegacyList(next)`** 로 통째로 저장.

### 3.2 Electron에서 실제로 디스크에 생기는 것

**`project-fs:create`** (`src/electron/main/project-fs.ts`, `handle("project-fs:create", …)`)

- 루트: `getProjectsRoot()` → `join(app.getPath("userData"), "DummyBridge-projects")`
- 새 폴더: 이름 슬러그 기반 + 충돌 시 `project-2`, `project-3` … (`uniqueFolderName`)
- 생성 작업:
  - `{folderName}/apis/` 디렉터리
  - **`project.json`** ← id, name, description, 날짜, isFavorite, folderName 등 전부 기록
  - **`apis/index.json`** ← 빈 배열 `[]` 로 시작

성공 시 렌더러는 **`projectsCache`** 를 최신화하고 **`notifyProjectsChanged()`** 이벤트로 LNB·홈 등이 다시 그려집니다.

---

## 4. 저장 / 수정 (Save — “다시 쓰기”에 해당하는 것들)

### 4.1 즐겨찾기만 바꿀 때

- **`updateProjectFavorite(projectId, isFavorite)`** (`store.ts`)
- **디스크**: IPC **`project-fs:updateFavorite`** → 해당 폴더의 **`project.json`** 을 읽어서 `isFavorite` 만 고쳐 다시 `writeFile`.
- **localStorage**: 배열에서 해당 프로젝트만 수정 후 **`writeLegacyList(list)`**.

호출 예: **`ProjectCard.tsx`** (즐겨찾기 토글).

### 4.2 프로젝트 목록 전체를 메모리에 맞추는 것

- **`hydrateProjects()`** (`store.ts`): 앱 기동 시 한 번(또는 필요 시) 디스크 `list` 또는 localStorage 를 읽어 **`projectsCache`** 채움.  
- 예전 프로필에 디스크 폴더 기록이 있으면 비어 있는 목록도 사용자가 저장한 상태로 유지합니다. 브라우저에만 저장한 폴더는 첫 이전에서 API와 응답을 함께 옮깁니다.
- 이미 이전한 폴더는 ID로 확인합니다. 같은 저장 폴더명을 쓰는 별도 ID는 `-2`, `-3` 순서로 분리하고, 이전해 온 연결 설정도 새 경로를 따릅니다.

### 4.3 응답 저장과 원본 파일

- 폴더의 JSON은 `apis/responses-store.json`에 로컬 응답으로 등록합니다. 원본의 상대 경로와 내용 해시를 응답마다 저장하고 선택한 상위 폴더와 작업 공간 ID를 앱의 `import-source-registry.json`에 기록합니다.
- `project-fs:upsertApiResponse`에서 로컬 본문을 저장할 때 `folder-json.ts`가 경로와 원본 변경 여부를 검사합니다. 가져온 폴더에서 새 로컬 응답을 저장하면 상위 폴더와 하위 경로, API에 등록된 트랜 ID로 파일 위치를 결정합니다. 기존 경로와 겹치지 않게 파일을 생성하고 상대 경로와 내용 해시를 기록합니다. 같은 트랜의 추가 파일에는 `.local-2`부터 번호를 붙이고 서버 덤프는 다음 sourceId를 사용합니다. 파일 생성이 실패하면 앱의 저장도 되돌립니다. 직접 만든 빈 폴더와 테스트·에러 응답은 앱에만 저장합니다.
- `persistMockActiveApiResponse`는 폴더와 API별 응답 선택을 앱 설정에 기록합니다. 응답을 선택하거나 삭제할 때 원본 JSON은 변경하지 않습니다.

---

## 5. 삭제 (Delete)

### 5.1 `deleteProjects(projectIds)`

파일: **`src/libs/projects/store.ts`**

1. 선택한 ID로 각 더미 폴더를 찾습니다. 폴더를 찾지 못하면 해당 ID를 실패 결과에 포함합니다.
2. **디스크 모드**: `folderName` 이 있어야 함 → IPC **`project-fs:delete`** 에 폴더명 전달.  
   - 메인: `fs.rm(projectRoot, { recursive: true, force: true })` 로 **폴더 통째 삭제**.
3. 브라우저에서는 선택한 폴더의 API, 응답, 연결 설정과 목록을 함께 정리합니다.
4. 삭제 결과를 모두 받은 뒤 성공한 폴더를 목록에서 한 번에 제거하고 실패한 폴더 이름과 이유를 표시합니다.

UI 예: **`ProjectCard.tsx`** 의 삭제 버튼.

### 5.2 안전장치

- **`project-fs:delete`** 는 폴더명에 `..`, `/`, `\` 가 들어오면 거절 (`isSafeProjectFolderName`).

---

## 6. 흐름을 한 줄로 요약

```
[사용자] 생성/삭제/즐겨찾기
    → store.ts (addProject / deleteProjects / updateProjectFavorite)
        → (Electron) IPC project-fs:* → project-fs.ts 가 파일 시스템 조작
        → (브라우저) localStorage 프로젝트 배열 덮어쓰기
    → notifyProjectsChanged() → 프로젝트 변경 이벤트 → UI 갱신
```

```
[사용자] 응답으로 사용 또는 선택 해제
    → persistMockActiveApiResponse 또는 clearMockActiveApiResponseIfMatches
    → 앱 설정의 mockResponseValuesByApi[폴더 ID][API ID]에 응답 값 또는 null 저장
    → null이면 구버전 선택도 무시하고 다음 요청부터 자동 선택
```

---

## 7. PDF로 보기

같은 폴더의 이 파일(`docs/data-lifecycle-guide.md`)을 PDF로 바꾸는 예시입니다.

### 방법 A — VS Code / Cursor

1. Markdown 미리보기에서 편집기 상단 메뉴 또는 확장 기능으로 **Print / PDF 저장** (환경에 따라 “Markdown PDF” 등 확장 사용).

### 방법 B — Chromium 계열 (인쇄)

1. Markdown 을 HTML 로 렌더링한 뒤 브라우저에서 **인쇄 → PDF로 저장**.  
   - 예: VS Code에서 미리보기 열기 → 브라우저로 복사하거나, `npx serve` 로 볼 수 있는 정적 HTML 이 있으면 인쇄.

### 방법 C — Pandoc (설치되어 있을 때)

```bash
pandoc docs/data-lifecycle-guide.md -o docs/data-lifecycle-guide.pdf
```

### 방법 D — npm 패키지 (한 번에 PDF)

프로젝트 루트에서:

```bash
npx --yes md-to-pdf docs/data-lifecycle-guide.md
```

기본적으로 `docs/data-lifecycle-guide.pdf` 가 생성됩니다(도구 버전에 따라 경로 옵션 확인).

---

## 8. 디버깅 팁

- **“디스크에 저장된 프로젝트가 맞나?”**  
  macOS 예: `~/Library/Application Support/DummyBridge/DummyBridge-projects/`.
- **“UI는 왜 안 바뀌지?”**  
  `notifyProjectsChanged()` 가 빠졌는지, `PROJECTS_CHANGED_EVENT` 를 듣는 컴포넌트가 있는지 확인.
- **“브라우저와 Electron 데이터가 다르다”**  
  서로 다른 저장소(localStorage vs `userData` 폴더)를 쓰기 때문입니다. Electron 첫 실행 시 legacy localStorage 는 **한 번** 마이그레이션될 수 있습니다(`hydrateProjects`).

---

*문서 버전: 저장소 코드 기준으로 작성. IPC 이름·파일 경로가 바뀌면 이 문서와 실제 코드를 함께 확인하세요.*
