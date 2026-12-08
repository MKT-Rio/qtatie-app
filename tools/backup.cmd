@echo off
REM Qtatie backup for Windows. Writes a full .sql dump into the project's backups\ folder.
REM stdin is redirected from NUL: without a valid handle wrangler's runtime
REM crashes when Task Scheduler starts it with no console.
cd /d "%~dp0.."
node tools\backup.mjs < NUL >> "backups\backup-log.txt" 2>&1
