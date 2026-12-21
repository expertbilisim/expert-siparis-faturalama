Unicode true
RequestExecutionLevel user
SetCompressor /SOLID lzma

!define APPNAME "Expert Sipariş Faturalama"
!define EXENAME "ExpertSiparisFaturalama.exe"
!define SETUPNAME "ExpertSiparisFaturalama-Setup.exe"

Name "${APPNAME}"
OutFile "dist/${SETUPNAME}"
InstallDir "$LOCALAPPDATA\Expert Siparis Faturalama"
InstallDirRegKey HKCU "Software\ExpertBilgisi\SiparisFaturalama" "InstallDir"
BrandingText "Expert Bilişim"

Page directory
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Section "Kurulum" SecInstall
  SetOutPath "$INSTDIR"
  File "dist\${EXENAME}"
  File "baslat.vbs"
  WriteUninstaller "$INSTDIR\Kaldir.exe"
  WriteRegStr HKCU "Software\ExpertBilgisi\SiparisFaturalama" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ExpertSiparisFaturalama" "DisplayName" "${APPNAME}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ExpertSiparisFaturalama" "UninstallString" '"$INSTDIR\Kaldir.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ExpertSiparisFaturalama" "DisplayVersion" "0.1.7"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ExpertSiparisFaturalama" "Publisher" "Expert Bilişim"
  CreateDirectory "$SMPROGRAMS\Expert Bilişim"
  CreateShortCut "$SMPROGRAMS\Expert Bilişim\${APPNAME}.lnk" "$INSTDIR\${EXENAME}"
  CreateShortCut "$DESKTOP\${APPNAME}.lnk" "$INSTDIR\${EXENAME}"
SectionEnd

Section "Uninstall"
  Delete "$INSTDIR\${EXENAME}"
  Delete "$INSTDIR\baslat.vbs"
  Delete "$INSTDIR\Kaldir.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\Expert Bilişim\${APPNAME}.lnk"
  RMDir "$SMPROGRAMS\Expert Bilişim"
  Delete "$DESKTOP\${APPNAME}.lnk"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\ExpertSiparisFaturalama"
  DeleteRegKey HKCU "Software\ExpertBilgisi\SiparisFaturalama"
SectionEnd
