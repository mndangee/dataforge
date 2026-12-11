DummyBridge를 Mac에서 실행하기
============================

1. 다운로드한 ZIP을 풀고 Finder에서 압축을 푼 폴더를 엽니다.
   DummyBridge.app과 open.mac.command가 이 안내 파일 옆에 있는지 확인합니다.
2. ⌘ + 스페이스를 누르고 ‘터미널’을 검색해 엽니다.
3. 터미널에 아래 명령을 입력한 뒤 스페이스를 한 번 누릅니다.

       /bin/zsh

4. Finder에서 open.mac.command 파일을 터미널 창으로 끌어놓습니다.
   파일 경로가 입력되면 Return을 누릅니다. 잠시 후 DummyBridge 창이 열립니다.

이미 압축을 푼 폴더에서 터미널을 열었다면 아래 한 줄을 실행해도 됩니다.

    /bin/zsh ./open.mac.command

‘DummyBridge.app을 찾을 수 없습니다’가 뜨면 ZIP을 다시 풀고 두 파일을 같은 폴더에 둔 채 실행하세요.
arm64 파일은 Apple Silicon(M 시리즈) Mac용이고, x64 파일은 Intel Mac용입니다.
이 ZIP은 Apple 공증 전 빌드입니다. 회사에서 관리하는 Mac에 실행 차단 메시지가 뜨면 관리자에게 문의하세요.
