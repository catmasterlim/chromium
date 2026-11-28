# Prepared Chromium build helpers

이 디렉터리는 `scripts/prepare.py`가 Chromium 소스의 `simpbrowser/`로 복사합니다.
이 경량 저장소 안에서 빌드 스크립트를 직접 실행하지 마세요. 저장소 루트 README의
준비 단계를 먼저 실행해야 합니다.

# SimpBrowser 0.6.0

Chromium 160.0.8156.0 fork with YouTube quality controls and independent ad options.
The bundled module is v6. See [YOUTUBE.md](YOUTUBE.md) for usage and diagnostics.

Default options: official skip-button automation on; request/data blocking, muting,
and forced seeking off. Auto-skip waits a fresh random 0–1.3 seconds and uses a
private, target-checked Blink activation callback without transient user activation.
Alt+Shift+Y shows the settings. AAC/H.264 support is enabled.

## Windows

Use Chromium's [Windows setup](../docs/windows_build_instructions.md), Node.js 24+,
and depot_tools on PATH (or `SIMPBROWSER_DEPOT_TOOLS`). Visual Studio is located
with vswhere; `vs2026_install` overrides it.

```powershell
.\build-release.cmd
.\verify-release.cmd
.\SimpBrowser-Release.cmd
```

`build.cmd` builds a component Debug browser in out/SimpBrowser.
`build-youtube.cmd` incrementally builds and tests that development browser.
Release uses out/Release. Close browsers from that output directory before building.

## Ubuntu / Linux x86-64

Use Chromium's [Linux setup](../docs/linux/build_instructions.md): a separate
Linux gclient checkout of this tag and its pinned dependencies, depot_tools,
`build/install-build-deps.sh`, `gclient runhooks`, and Node.js 24+.
Use a Linux filesystem, at least 100 GB free space, and preferably 16+ GB RAM.
Do not sync Linux dependencies into a Windows checkout.

```bash
export SIMPBROWSER_DEPOT_TOOLS=/absolute/path/to/depot_tools
export SIMPBROWSER_JOBS=4
bash simpbrowser/build-release-linux.sh
bash simpbrowser/verify-linux.sh
python3 simpbrowser/package-linux.py
```

Release outputs to out/ReleaseLinux. The verified archive and SHA-256 checksum are
written to simpbrowser/dist. Extract it and run `./SimpBrowser.sh` as a regular
user. The profile defaults to `${XDG_CONFIG_HOME:-$HOME/.config}/simpbrowser`;
`SIMPBROWSER_PROFILE` can override it. Keep all packaged runtime files together.
The scripts retain Chromium's sandbox; they never add `--no-sandbox`.

## Verification and release scope

All browser tests use `--mute-audio` and disposable profiles. Shared Node tests
select the platform binary and kill only their own process group on Linux.
`--release` selects the release build; `--build-dir=NAME` overrides the output name.

Windows module v6: 44 feature checks and 5 smoke checks passed on 2026-11-25.
The reported video/profile also passed an actual ad skip followed by sustained
1920×1080 playback, with request/data blocking disabled. Linux artifacts must pass
the same suite before packaging; this source tag alone does not claim Linux validation.

Logs, raw test reports, profiles, local configuration and build products are
ignored. Publish only the versioned runtime archive, checksum and source tag;
never upload cookies, user profiles or diagnostic capture directories.
