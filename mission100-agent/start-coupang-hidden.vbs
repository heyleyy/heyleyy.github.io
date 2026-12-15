' Starts the Coupang PC Worker without a window (used by Windows Startup).
' To stop it: Task Manager -> end "workerd.exe" and "node.exe" (wrangler), or restart the PC.
Set fso = CreateObject("Scripting.FileSystemObject")
here = fso.GetParentFolderName(WScript.ScriptFullName)
Set sh = CreateObject("WScript.Shell")
sh.CurrentDirectory = here & "\worker"
sh.Environment("PROCESS")("PATH") = "C:\Program Files\nodejs;" & sh.Environment("PROCESS")("PATH")
' 0 = hidden window, False = do not wait
sh.Run "cmd /c npx wrangler dev --port 8787 --ip 127.0.0.1 > """ & here & "\worker\pc-worker.log"" 2>&1", 0, False
