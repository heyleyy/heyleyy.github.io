@echo off
REM Starts the Coupang PC Worker automatically (hidden) every time you log in to Windows.
REM Run once. To undo: delete "Mission100 Coupang PC Worker" from the folder opened by  shell:startup
set "VBS=%~dp0start-coupang-hidden.vbs"
powershell -NoProfile -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Startup')+'\Mission100 Coupang PC Worker.lnk'); $s.TargetPath='wscript.exe'; $s.Arguments='\"%VBS%\"'; $s.WorkingDirectory='%~dp0'; $s.Save()"
echo Installed. The PC Worker will start hidden at every login.
start "" wscript.exe "%VBS%"
echo Started it now as well. You can close this window.
pause
