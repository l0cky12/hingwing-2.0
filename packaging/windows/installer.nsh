; An update runs the old uninstaller before customInstall, so the scheme is written again after it is removed.
!macro customInstall
  WriteRegStr SHELL_CONTEXT "Software\Classes\highwing" "" "URL:Highwing"
  WriteRegStr SHELL_CONTEXT "Software\Classes\highwing" "URL Protocol" ""
  WriteRegStr SHELL_CONTEXT "Software\Classes\highwing\DefaultIcon" "" "$appExe,0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\highwing\shell\open\command" "" '"$appExe" "%1"'
!macroend

!macro customUnInstall
  DeleteRegKey SHELL_CONTEXT "Software\Classes\highwing"
  ; An update runs this uninstaller too, and must keep the installer it is running from.
  ${ifNot} ${isUpdated}
    RMDir /r "$LOCALAPPDATA\highwing-updater"
  ${endIf}
!macroend
