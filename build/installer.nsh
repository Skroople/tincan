; Adds one page with shortcut and startup choices to the Windows setup.
; Automatic updates run silently, so they skip the page and leave the earlier choices alone.

!define RUN_KEY "Software\Microsoft\Windows\CurrentVersion\Run"
!define RUN_APPROVED_KEY "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run"

; Installs for the current user only, so Windows never asks for an administrator.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!ifndef BUILD_UNINSTALLER
  Var DesktopBox
  Var MenuBox
  Var StartupBox
  Var WantDesktop
  Var WantMenu
  Var WantStartup

  !macro customPageAfterChangeDir
    Page custom ChoicesShow ChoicesLeave

    Function ChoicesShow
      ${if} ${isUpdated}
        Abort
      ${endIf}
      ; A first install suggests both shortcuts. Installing again shows what is there now.
      ${if} $WantDesktop == ""
        StrCpy $WantDesktop ${BST_CHECKED}
        StrCpy $WantMenu ${BST_CHECKED}
        StrCpy $WantStartup ${BST_UNCHECKED}
        ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" InstallLocation
        ${if} $0 != ""
          ${ifNot} ${FileExists} "$DESKTOP\${SHORTCUT_NAME}.lnk"
            StrCpy $WantDesktop ${BST_UNCHECKED}
          ${endIf}
          ${ifNot} ${FileExists} "$SMPROGRAMS\${SHORTCUT_NAME}.lnk"
            StrCpy $WantMenu ${BST_UNCHECKED}
          ${endIf}
        ${endIf}
        ReadRegStr $0 HKCU "${RUN_KEY}" "${APP_ID}"
        ${if} $0 != ""
          StrCpy $WantStartup ${BST_CHECKED}
        ${endIf}
      ${endIf}

      !insertmacro MUI_HEADER_TEXT "Shortcuts and startup" "Choose how you want to open ${PRODUCT_NAME}."
      nsDialogs::Create 1018
      Pop $0
      ${NSD_CreateCheckbox} 0 0 100% 14u "Add a shortcut to the &desktop"
      Pop $DesktopBox
      ${NSD_SetState} $DesktopBox $WantDesktop
      ${NSD_CreateCheckbox} 0 20u 100% 14u "Add a shortcut to the Start &menu"
      Pop $MenuBox
      ${NSD_SetState} $MenuBox $WantMenu
      ${NSD_CreateCheckbox} 0 40u 100% 14u "&Start ${PRODUCT_NAME} when I sign in to Windows"
      Pop $StartupBox
      ${NSD_SetState} $StartupBox $WantStartup
      ${NSD_CreateLabel} 0 66u 100% 24u "You can change startup later in ${PRODUCT_NAME}, under Settings, App. Updates install by themselves."
      Pop $0
      nsDialogs::Show
    FunctionEnd

    Function ChoicesLeave
      ${NSD_GetState} $DesktopBox $WantDesktop
      ${NSD_GetState} $MenuBox $WantMenu
      ${NSD_GetState} $StartupBox $WantStartup
    FunctionEnd
  !macroend

  !macro applyShortcut WANTED LINK
    ${if} ${WANTED} == ${BST_CHECKED}
      ${ifNot} ${FileExists} "${LINK}"
        CreateShortCut "${LINK}" "$appExe" "" "$appExe" 0 "" "" "${APP_DESCRIPTION}"
        ClearErrors
        WinShell::SetLnkAUMI "${LINK}" "${APP_ID}"
      ${endIf}
    ${else}
      WinShell::UninstShortcut "${LINK}"
      Delete "${LINK}"
    ${endIf}
  !macroend

  !macro customInstall
    ; Empty when the page was never shown, as in a silent install.
    ${if} $WantDesktop != ""
      !insertmacro applyShortcut $WantDesktop "$newDesktopLink"
      !insertmacro applyShortcut $WantMenu "$newStartMenuLink"
      ${if} $WantMenu != ${BST_CHECKED}
        StrCpy $launchLink "$appExe"
      ${endIf}
      ; The same entry that the switch in the app's settings uses.
      ${if} $WantStartup == ${BST_CHECKED}
        WriteRegStr HKCU "${RUN_KEY}" "${APP_ID}" '"$appExe" --hidden'
        DeleteRegValue HKCU "${RUN_APPROVED_KEY}" "${APP_ID}"
      ${else}
        DeleteRegValue HKCU "${RUN_KEY}" "${APP_ID}"
      ${endIf}
      System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
    ${endIf}
  !macroend
!endif

!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "${RUN_KEY}" "${APP_ID}"
    DeleteRegValue HKCU "${RUN_APPROVED_KEY}" "${APP_ID}"
  ${endIf}
!macroend
