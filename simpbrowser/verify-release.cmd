@echo off
setlocal
call "%~dp0build-env.cmd"
if errorlevel 1 exit /b 1
cd /d "%~dp0"
echo running > release-checks.exitcode
node smoke-test.mjs --release > logs\release-smoke-tests.log 2>&1
set "SMOKE_RESULT=%ERRORLEVEL%"
node test-youtube.mjs --release --live %* > logs\release-feature-tests.log 2>&1
set "FEATURE_RESULT=%ERRORLEVEL%"
if not "%SMOKE_RESULT%"=="0" goto failed
if not "%FEATURE_RESULT%"=="0" goto failed
echo 0 > release-checks.exitcode
exit /b 0
:failed
echo 1 > release-checks.exitcode
exit /b 1
