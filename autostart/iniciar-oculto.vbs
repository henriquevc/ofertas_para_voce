Set fso = CreateObject("Scripting.FileSystemObject")
scriptDir = fso.GetParentFolderName(WScript.ScriptFullName)
batPath = fso.BuildPath(scriptDir, "iniciar-bot.bat")

Set WshShell = CreateObject("WScript.Shell")
WshShell.Run """" & batPath & """", 0, False
