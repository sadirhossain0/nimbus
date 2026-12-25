; The Windows installer, of Nimbus and of Nimbus TV. setup.sh runs it, with NAME, VERSION, FILES, ICON and OUT.
; It installs for the person who runs it, so Windows doesn't ask for an administrator. An app that updates itself runs it
; with  --updated /S  and, to start again afterwards, --force-run: the same words as the installers there are now.
Unicode true
!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"

!define GONE "Software\Microsoft\Windows\CurrentVersion\Uninstall\${NAME}"
Name "${NAME}"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\${NAME}"
InstallDirRegKey HKCU "${GONE}" "InstallLocation"
RequestExecutionLevel user
; What's inside is packed already.
SetCompressor /SOLID lzma
ManifestDPIAware true
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${NAME}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "FileDescription" "${NAME} Setup"
VIAddVersionKey "LegalCopyright" "Nimbus"

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\${NAME}.exe"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

!ifdef OLD
Var Old
Var All
!endif
Var Updated
Var Again
Function .onInit
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "--updated" $R1
  ${IfNot} ${Errors}
    StrCpy $Updated 1
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "--force-run" $R1
  ${IfNot} ${Errors}
    StrCpy $Again 1
  ${EndIf}
!ifdef OLD
  ; The app this one replaces: in its folder, unless someone chose another one.
  ReadRegStr $Old HKCU "Software\${OLD}" "InstallLocation"
  ${IfNot} ${FileExists} "$Old\Uninstall ${NAME}.exe"
    StrCpy $Old ""
  ${EndIf}
  ${If} $Old != ""
  ${AndIf} $INSTDIR == "$LOCALAPPDATA\Programs\${NAME}"
    StrCpy $INSTDIR $Old
  ${EndIf}
  ; Or installed for everyone on this computer.
  SetRegView 64
  ReadRegStr $All HKLM "Software\${OLD}" "InstallLocation"
  SetRegView lastused
  ${IfNot} ${FileExists} "$All\Uninstall ${NAME}.exe"
    StrCpy $All ""
  ${EndIf}
!endif
  ClearErrors
FunctionEnd

; Windows doesn't let go of a program that runs. One that updates itself is about to close: it gets 20 seconds.
!macro Closed un
Function ${un}Closed
  StrCpy $R2 0
  ${Do}
    ${IfNot} ${FileExists} "$INSTDIR\${NAME}.exe"
      ${ExitDo}
    ${EndIf}
    ClearErrors
    FileOpen $R3 "$INSTDIR\${NAME}.exe" a
    ${IfNot} ${Errors}
      FileClose $R3
      ${ExitDo}
    ${EndIf}
    ${If} $R2 >= 40
      ${If} ${Silent}
        SetErrorLevel 2
        Abort "${NAME} is still open."
      ${EndIf}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "${NAME} is still open. Close it, also in the corner by the clock, and try again." IDRETRY +2
      Abort
      StrCpy $R2 36
    ${EndIf}
    Sleep 500
    IntOp $R2 $R2 + 1
  ${Loop}
  ClearErrors
FunctionEnd
!macroend
!insertmacro Closed ""
!insertmacro Closed "un."

Section
  Call Closed
!ifdef OLD
  ${If} $Old != ""
    ; Its own uninstaller, as its updates run it: what the app kept stays, and so do the shortcuts.
    ; It ends every program that runs from the folder, so it's started from another one, or it would end itself.
    InitPluginsDir
    CopyFiles /SILENT "$Old\Uninstall ${NAME}.exe" "$PLUGINSDIR\earlier.exe"
    ExecWait '"$PLUGINSDIR\earlier.exe" /S /KEEP_APP_DATA --updated /currentuser --keep-shortcuts _?=$Old' $R4
    ${If} ${FileExists} "$Old\resources\app.asar"
      SetErrorLevel 2
      Abort "The earlier ${NAME} couldn't be removed."
    ${EndIf}
    Delete "$Old\Uninstall ${NAME}.exe"
    RMDir "$Old"
    ClearErrors
  ${EndIf}
  ${If} $All != ""
    ; Windows asks for an administrator, as it did for that one's updates. Someone who says no keeps what they have. Its shortcuts go with it.
    ClearErrors
    ExecShellWait "runas" "$All\Uninstall ${NAME}.exe" "/S /KEEP_APP_DATA /allusers" SW_HIDE
    ${IfNot} ${Errors}
      ; It goes on from another place, and has 60 seconds for it.
      ${For} $R4 1 120
        ${IfNot} ${FileExists} "$All\resources\app.asar"
          ${ExitFor}
        ${EndIf}
        Sleep 500
      ${Next}
    ${EndIf}
    ${If} ${FileExists} "$All\resources\app.asar"
      SetErrorLevel 2
      Abort "The earlier ${NAME} couldn't be removed."
    ${EndIf}
    StrCpy $Updated ""
    ClearErrors
  ${EndIf}
!endif
  SetOutPath "$INSTDIR"
  File /r "${FILES}\*.*"
  ${If} ${Errors}
    SetErrorLevel 2
    Abort "The files couldn't be put in $INSTDIR."
  ${EndIf}
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\${NAME}.lnk" "$INSTDIR\${NAME}.exe"
  ; Someone who threw it away doesn't get it back with every update.
  ${If} $Updated != 1
    CreateShortcut "$DESKTOP\${NAME}.lnk" "$INSTDIR\${NAME}.exe"
  ${EndIf}
  WriteRegStr HKCU "${GONE}" "DisplayName" "${NAME}"
  WriteRegStr HKCU "${GONE}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${GONE}" "Publisher" "Nimbus"
  WriteRegStr HKCU "${GONE}" "DisplayIcon" "$INSTDIR\${NAME}.exe"
  WriteRegStr HKCU "${GONE}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${GONE}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${GONE}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${GONE}" "NoModify" 1
  WriteRegDWORD HKCU "${GONE}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${GONE}" "EstimatedSize" $0
  ${If} $Again == 1
    Exec '"$INSTDIR\${NAME}.exe"'
  ${EndIf}
SectionEnd

; Only what was put here goes: the folder can be one that someone chose, with other things in it. The sign-in and the settings stay.
Section "Uninstall"
  Call un.Closed
  !include "${REMOVE}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  Delete "$SMPROGRAMS\${NAME}.lnk"
  Delete "$DESKTOP\${NAME}.lnk"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${NAME}"
  DeleteRegKey HKCU "${GONE}"
SectionEnd
