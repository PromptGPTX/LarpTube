@echo off
setlocal EnableExtensions EnableDelayedExpansion
title LarpTube Quick Start and Test Launcher
cd /d "%~dp0"

echo ============================================================================
echo   LarpTube Suite Launcher  (Main :3000 ^| Kids :3001 ^| Music :3002 ^| Studio :3003)
echo ============================================================================
echo.

where node >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Node.js 22.5+ is required ^(for built-in node:sqlite^).
  echo         Download Node.js LTS from: https://nodejs.org/
  pause
  exit /b 1
)

for /f "tokens=1-3 delims=." %%a in ('node -p "process.versions.node"') do (
  set "NODE_MAJ=%%a"
  set "NODE_MIN=%%b"
)
if %NODE_MAJ% LSS 22 (
  echo [ERROR] Node.js v%NODE_MAJ%.%NODE_MIN% detected. LarpTube requires Node.js 22.5+ for node:sqlite.
  pause
  exit /b 1
)
if %NODE_MAJ% EQU 22 if %NODE_MIN% LSS 5 (
  echo [ERROR] Node.js v%NODE_MAJ%.%NODE_MIN% detected. LarpTube requires Node.js 22.5+ for node:sqlite.
  pause
  exit /b 1
)

if not exist ".env" (
  if exist ".env.example" (
    echo [SETUP] Creating .env from .env.example...
    copy /Y ".env.example" ".env" >nul
  )
)

if not exist "node_modules" (
  echo [SETUP] Installing dependencies ^(npm install^)...
  call npm install
  if errorlevel 1 (
    echo [ERROR] npm install failed. Check your network connection and Node setup.
    pause
    exit /b 1
  )
)

set "INTERACTIVE_TEST=1"
if /I "%~1"=="test" (
  set "INTERACTIVE_TEST=0"
  goto :RUN_TESTS
)
if /I "%~1"=="dev" goto :START_ONLY

echo Choose launch mode ^(defaults to [1] automatically in 5 seconds^):
echo   [1] Start all 4 LarpTube servers ^& open http://localhost:3000
echo   [2] Start all 4 LarpTube servers in this window ^(no browser pop^)
echo   [3] Run full automated test suite ^(npm test^)
echo   [4] Exit
echo.
choice /C 1234 /N /T 5 /D 1 /M "Select option [1-4]: "
if errorlevel 4 exit /b 0
if errorlevel 3 goto :RUN_TESTS
if errorlevel 2 goto :START_ONLY
goto :START_AND_OPEN

:START_AND_OPEN
echo.
echo [START] Booting LarpTube servers in background window...
start "LarpTube Servers" cmd /k "cd /d "%~dp0" && node server.js"
echo [WAIT]  Waiting for http://localhost:3000/api/health...
node -e "const deadline=Date.now()+20000;(async()=>{while(Date.now()<deadline){try{const r=await fetch('http://localhost:3000/api/health');if(r.ok){console.log('[OK] All 4 apps ready!');process.exit(0)}}catch{}await new Promise(r=>setTimeout(r,400))}console.error('[WARN] Timed out waiting for server.');process.exit(1)})()"
if not errorlevel 1 (
  echo.
  echo   LarpTube Main:   http://localhost:3000
  echo   LarpTube Kids:   http://localhost:3001
  echo   LarpTube Music:  http://localhost:3002
  echo   LarpTube Studio: http://localhost:3003
  echo   Developer API:   http://localhost:3000/api/v1
  echo.
  start "" "http://localhost:3000"
)
echo Press any key to close this launcher ^(the server window keeps running^)...
pause >nul
exit /b 0

:START_ONLY
echo.
echo [START] Starting LarpTube on ports 3000-3003 ^(Ctrl+C to stop^)...
node server.js
pause
exit /b 0

:RUN_TESTS
echo.
echo [TEST] Checking whether LarpTube servers are already listening on :3000...
node -e "fetch('http://localhost:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
set "STARTED_TEMP=0"
if errorlevel 1 (
  echo [TEST] Starting temporary server process for automated smoke tests...
  start "LarpTube Test Server" /MIN cmd /c "cd /d "%~dp0" && node server.js"
  set "STARTED_TEMP=1"
  node -e "const deadline=Date.now()+20000;(async()=>{while(Date.now()<deadline){try{const r=await fetch('http://localhost:3000/api/health');if(r.ok)process.exit(0)}catch{}await new Promise(r=>setTimeout(r,400))}process.exit(1)})()"
  if errorlevel 1 (
    echo [ERROR] Could not start LarpTube server for tests.
    pause
    exit /b 1
  )
)

echo [TEST] Running scripts/smoke-test.js...
call npm test
set "TEST_EXIT=%ERRORLEVEL%"

if "%STARTED_TEMP%"=="1" (
  echo [CLEANUP] Stopping temporary test server...
  taskkill /FI "WINDOWTITLE eq LarpTube Test Server*" /F >nul 2>nul
)

echo.
if "%TEST_EXIT%"=="0" (
  echo [PASS] All LarpTube automated tests passed!
) else (
  echo [FAIL] Smoke tests exited with code %TEST_EXIT%.
)
if "%INTERACTIVE_TEST%"=="1" pause
exit /b %TEST_EXIT%
