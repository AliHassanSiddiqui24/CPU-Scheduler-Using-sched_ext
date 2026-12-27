@echo off
rem Double-click: opens the presentation page.
rem With Docker Desktop running it is live, without Docker it shows a recording.
setlocal
cd /d "%~dp0"
title Scheduler presentation

docker info >nul 2>&1
if errorlevel 1 (
    echo Docker Desktop is not running, so the page opens with the recorded run.
    echo For the real machine: start Docker Desktop, wait until it is ready, try again.
    start "" "%~dp0ui\index.html"
    ping -n 7 127.0.0.1 >nul
    exit /b 0
)

docker image inspect osproject-testvm >nul 2>&1
if errorlevel 1 (
    echo First start on this PC: building the image. This needs internet and takes some minutes.
    docker build -t osproject-testvm testvm || goto :failed
)

echo Starting the test machine...
"%ProgramFiles%\Git\bin\bash.exe" ui/start.sh >nul || goto :failed
for /l %%i in (1,1,30) do (
    curl -s -o nul http://127.0.0.1:8765/ && goto :open
    ping -n 2 127.0.0.1 >nul
)
:failed
echo.
echo The test machine did not start. The page opens with the recorded run instead.
echo Details: docker logs osproject-ui
start "" "%~dp0ui\index.html"
pause
exit /b 1

:open
start "" http://127.0.0.1:8765/
echo.
echo The page is open: http://127.0.0.1:8765/
echo Linux 7.0 needs about 10 more seconds to boot.
echo.
echo KEEP THIS WINDOW OPEN. Press a key when the presentation is over.
pause >nul
docker rm -f osproject-ui >nul
echo Stopped.
ping -n 3 127.0.0.1 >nul
