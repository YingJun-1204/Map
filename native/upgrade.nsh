; 2.0.0 and 2.0.1 used a different NSIS product name.
!define OLD_MANJI_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\漫迹 2"
!define MUI_CUSTOMFUNCTION_GUIINIT RestoreManjiDirectory
Var ManjiOldDir

Function RestoreManjiDirectory
  ReadRegStr $R0 HKCU "${OLD_MANJI_KEY}" "Publisher"
  ReadRegStr $R1 HKCU "${OLD_MANJI_KEY}" "MainBinaryName"
  ReadRegStr $R2 HKCU "Software\yingzhengyu\漫迹 2" ""
  ReadRegStr $R3 HKCU "${OLD_MANJI_KEY}" "InstallLocation"
  ${If} $R0 == "yingzhengyu"
  ${AndIf} $R1 == "Manji.exe"
  ${AndIf} $R2 != ""
  ${AndIf} $R3 == '$\"$R2$\"'
  ${AndIf} ${FileExists} "$R2\Manji.exe"
    StrCpy $ManjiOldDir $R2
    ReadRegStr $R4 HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\漫迹" "UninstallString"
    ${If} $R4 == ""
    ${AndIf} $INSTDIR == "$LOCALAPPDATA\漫迹"
      StrCpy $INSTDIR $ManjiOldDir
    ${EndIf}
  ${EndIf}
FunctionEnd

!macro NSIS_HOOK_PREINSTALL
  ; Silent installers skip GUI initialization. Respect explicit /D paths.
  ${If} ${Silent}
    StrCpy $R5 $INSTDIR
    Call RestoreManjiDirectory
    ${If} $CmdLineInstallDir != ""
      StrCpy $INSTDIR $R5
    ${EndIf}
    SetOutPath "$INSTDIR"
  ${EndIf}
!macroend

!macro MigrateManjiLink folder
  !insertmacro IsShortcutTarget "${folder}\漫迹 2.lnk" "$INSTDIR\Manji.exe"
  Pop $R0
  ${If} $R0 == 1
    ${If} ${FileExists} "${folder}\漫迹.lnk"
      !insertmacro IsShortcutTarget "${folder}\漫迹.lnk" "$INSTDIR\Manji.exe"
      Pop $R1
      ${If} $R1 == 1
        Delete "${folder}\漫迹 2.lnk"
      ${EndIf}
    ${Else}
      Rename "${folder}\漫迹 2.lnk" "${folder}\漫迹.lnk"
    ${EndIf}
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ${If} $ManjiOldDir != ""
  ${AndIf} $ManjiOldDir == $INSTDIR
    !insertmacro MigrateManjiLink "$DESKTOP"
    !insertmacro MigrateManjiLink "$SMPROGRAMS"
    DeleteRegKey HKCU "${OLD_MANJI_KEY}"
    DeleteRegKey HKCU "Software\yingzhengyu\漫迹 2"
  ${EndIf}
!macroend
