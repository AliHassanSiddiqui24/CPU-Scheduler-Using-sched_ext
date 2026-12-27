@echo off
rem Double-click: runs the live demo in the Docker test machine.
rem Needs Docker Desktop (running) and Git for Windows. Close VirtualBox first.
cd /d "%~dp0.."
docker info >nul 2>&1
if errorlevel 1 (
    echo Docker Desktop is not running. Start it, wait until it is ready, then try again.
    pause
    exit /b 1
)
docker image inspect osproject-testvm >nul 2>&1
if errorlevel 1 docker build -t osproject-testvm testvm
echo Starting Ubuntu Linux 7.0 in the test machine, about 20 seconds...
set LIMIT=120
"%ProgramFiles%\Git\bin\bash.exe" testvm/run.sh "cp -r /out /tmp/out; uname -sr; BIN=/tmp/out bash scripts/demo.sh"
pause
