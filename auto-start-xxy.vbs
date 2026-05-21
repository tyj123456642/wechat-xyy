Set WshShell = CreateObject("WScript.Shell")
WshShell.Run "cmd /c cd /d ""F:\QQ聊天记录\~\wechat-xxy"" && pm2 start index.mjs --name xxy --update-env", 0, False
Set WshShell = Nothing
