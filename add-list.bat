@echo off
rem Starts the local add page and opens it in the browser.
rem Needs Node. Close this window to stop.
cd /d "%~dp0"
node scripts\add-server.mjs --open
if errorlevel 1 pause
