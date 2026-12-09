Option Explicit
Dim sh, fso, klasor, exe
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
klasor = fso.GetParentFolderName(WScript.ScriptFullName)
exe = klasor & "\SiparisKontrol.exe"
If fso.FileExists(exe) Then
  sh.CurrentDirectory = klasor
  sh.Run """" & exe & """", 1, False
Else
  MsgBox "SiparisKontrol.exe bulunamadı.", 16, "Sipariş Kontrol"
End If
