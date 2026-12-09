@echo off
rem Opens the local add page: paste a Spotify link to add a list.
rem Needs Node (the same one npm run add uses). Close this window to stop.
cd /d "%~dp0"
node scripts\add-server.mjs --open
if errorlevel 1 pause
