@echo off
cd /d "%~dp0"
node start.js "%~1"
if errorlevel 1 pause
