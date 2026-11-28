# SimpBrowser

기존 `catmasterlim/chromium` 저장소의 **독립 브랜치 `simpbrowser-build`**입니다.
Chromium 전체 이력과 연결되지 않으며, **변경 패치와 빌드 도구만** 관리합니다.
현재 버전은 **0.6.0 / YouTube 모듈 v6**입니다.

- 원본: Chromium `99d4d5285e50ae5c7d225cb583d8a4b257f736ec` (160.0.8156.0)
- 기능: 화질 고정, 독립 광고 옵션, 0~1.3초 무작위 대기 후 공식 스킵 버튼 네이티브 클릭
- 기본값: 자동 스킵 켜짐, 광고 요청 차단·음소거·강제 이동 꺼짐
- 원본 코드·Git 이력·의존성·컴파일 산출물·프로필은 이 저장소에 포함하지 않습니다.

## 구조

| 경로 | 내용 |
| --- | --- |
| `chromium.json` | 원본 커밋, 패치 및 도구의 SHA-256, 이전 포크의 출처 |
| `patches/` | Chromium에 적용하는 변경분 |
| `tooling/` | 준비된 소스의 `simpbrowser/`로 복사하는 빌드·실행·검증 도구 |
| `scripts/prepare.py` | 원본의 지정 커밋만 얕게 받고 패치를 적용하는 준비 도구 |
| `work/` | 로컬 원본·의존성·빌드 결과. Git에서 제외 |

## 준비

Python 3.11 이상과 Git이 필요합니다. 아래 명령은 처음 실행할 때 **빌드용 Chromium
원본을 내려받습니다**. 이 프로젝트의 Git clone 용량과 전체 빌드 다운로드 용량은 다릅니다.

```bash
git clone --single-branch --branch simpbrowser-build https://github.com/catmasterlim/chromium.git SimpBrowser
cd SimpBrowser
python scripts/prepare.py
```

기본 작업 폴더는 `work/chromium/src`입니다. `--work-dir /absolute/build/path`로
별도 위치를 지정할 수 있습니다. 경로에는 공백을 넣지 마세요.
같은 레시피로 다시 실행해도 패치를 중복 적용하지 않습니다. 다른 원본 버전이나
사용자 수정이 발견되면 덮어쓰지 않고 중지합니다. `--verify-only`로 적용된 소스를 확인합니다.

## Windows 빌드

Chromium의 Visual Studio C++/ATL 및 Windows SDK 환경과 depot_tools를 준비합니다.
Node.js 24 이상은 브라우저 테스트에 필요합니다.

```powershell
python scripts/prepare.py --sync --depot-tools C:\tools\depot_tools
cd work\chromium\src\simpbrowser
.\build-release.cmd
.\verify-release.cmd
.\SimpBrowser-Release.cmd
```

## Ubuntu / Linux x86-64 빌드

Linux 파일시스템에 별도 작업 폴더를 사용합니다. Chromium 공식 요구사항은
[Linux 빌드 안내](https://chromium.googlesource.com/chromium/src/+/99d4d5285e50ae5c7d225cb583d8a4b257f736ec/docs/linux/build_instructions.md)를 확인하세요.
최초 전체 빌드에는 여전히 많은 디스크 공간과 시간이 필요합니다.

```bash
python3 scripts/prepare.py
sudo bash work/chromium/src/build/install-build-deps.sh --no-prompt --no-arm --no-chromeos-fonts
python3 scripts/prepare.py --sync --depot-tools /absolute/path/to/depot_tools
export SIMPBROWSER_DEPOT_TOOLS=/absolute/path/to/depot_tools
export SIMPBROWSER_JOBS=4
bash work/chromium/src/simpbrowser/build-release-linux.sh
bash work/chromium/src/simpbrowser/verify-linux.sh
python3 work/chromium/src/simpbrowser/package-linux.py
```

검증된 Linux 패키지는 `work/chromium/src/simpbrowser/dist/`에 생성됩니다.
패키지에는 원본 커밋과 이 레시피의 커밋·해시를 기록합니다. 프로필·로그는 포함하지 않습니다.
Linux 빌드와 배포는 자동 재개되지 않습니다.

## 검증과 이관 이력

```bash
python -m unittest discover -s tests -v
```

현재 패치는 이전 [Chromium 포크의 simpbrowser-v0.6.0](https://github.com/catmasterlim/chromium/tree/simpbrowser-v0.6.0)에서 추출했습니다.
그 버전은 Windows에서 기능 검사 44개와 기본 검사 5개를 통과했고, 실제 광고 자동
스킵과 1080p 재생도 확인했습니다. Linux 실행 파일은 아직 빌드·검증되지 않았습니다.
이관 검증은 패치의 원본 적용 가능 여부, 기존 기능과의 일치, 준비 도구의 안전한 재실행을 확인합니다.
기존 `main`·`simpbrowser` 브랜치와 기존 태그·릴리스는 유지합니다.
전체 이력을 받지 않으려면 clone할 때 위의 `--single-branch` 옵션을 사용하세요.

사용법·상세 동작은 [tooling/YOUTUBE.md](tooling/YOUTUBE.md)를 참고하세요.
Chromium의 라이선스는 [LICENSE](LICENSE), 각 변경 파일의 저작권 표시는 패치 안에 유지합니다.

이관 시 준비 도구 테스트 8개를 통과했습니다. 원본 커밋의 임시 인덱스에 패치를
적용한 결과가 기존 검증 버전의 10개 변경 파일과 정확히 일치함을 확인했습니다.
이 검증은 Chromium 전체 다운로드나 중지한 Linux 빌드를 재개하지 않습니다.
