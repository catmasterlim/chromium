@echo off
setlocal
if not exist "%~dp0..\out\Release\chrome.exe" (
  echo SimpBrowser Release is not built yet, or the build was interrupted.
  echo Run "%~dp0build-release.cmd" and wait for a successful build.
  echo Build log: "%~dp0logs\release-build.log"
  echo The development build is available through SimpBrowser.cmd.
  echo.
  if /i not "%~1"=="--no-pause" pause
  exit /b 1
)
start "" "%~dp0..\out\Release\chrome.exe" --user-data-dir="%~dp0profiles\SimpBrowser-Release" --no-first-run https://www.youtube.com/
