@echo off
rem Starts DrXDesk and opens it in the default browser. Close this window to stop it.
cd /d "%~dp0"
node scripts\desk.mjs %*
if errorlevel 1 pause
