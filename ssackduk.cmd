@echo off
cd /d "%~dp0"
node -e "const [a,b]=process.versions.node.split(String.fromCharCode(46)).map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)"
if errorlevel 1 (
  echo Node.js 22.18 or newer is required. Install it with: winget install OpenJS.NodeJS
  pause
  exit /b 1
)
node start.ts "%~1"
if errorlevel 1 pause
