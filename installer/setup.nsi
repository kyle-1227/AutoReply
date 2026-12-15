Unicode True
!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"
!include "WinVer.nsh"
!include "FileFunc.nsh"
!include "StrFunc.nsh"
${StrStr}
${StrTrimNewLines}

!ifndef APP_VERSION
  !error "APP_VERSION is required"
!endif
!ifndef PAYLOAD
  !error "PAYLOAD is required"
!endif
Name "AutoReply"
OutFile "${OUTPUT}"
InstallDir "$LOCALAPPDATA\AutoReply"
InstallDirRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AutoReply" "InstallLocation"
RequestExecutionLevel user
SetCompressor zlib
VIProductVersion "${APP_VERSION}.0"
VIAddVersionKey "ProductName" "AutoReply"
VIAddVersionKey "LegalCopyright" "AutoReply"
VIAddVersionKey "FileDescription" "AutoReply 安装程序"
VIAddVersionKey "FileVersion" "${APP_VERSION}"
VIAddVersionKey "ProductVersion" "${APP_VERSION}"

Var KeyInput
Var KeyValue
Var Dialog
Var Isolated
Var AutoUpdate
Var LibreLanguages
Var LibreMs
Var LibreId
Var LibreTh
Var LibreVi
Var LibreTl
Var LibreZt
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
Page custom KeyPage KeyPageLeave
Page custom LibrePage LibrePageLeave
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_TEXT "安装完成。请在 Chrome 或 Edge 扩展管理页加载安装目录中的 extension 文件夹。可从开始菜单的 AutoReply 启动本地翻译。"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

!macro CheckNotRunning
  ${If} $AutoUpdate == 1
    nsExec::ExecToStack '"$INSTDIR\AutoReplyHost.exe" --in-use'
    Pop $0
    Pop $1
    ${If} $0 != 0
      SetErrorLevel 20
      Abort
    ${EndIf}
  ${ElseIf} $Isolated != 1
  System::Call 'kernel32::OpenMutexW(i 0x100000, i 0, w "Local\AutoReply.Component.InUse") p.r0'
  ${If} $0 != 0
    System::Call 'kernel32::CloseHandle(p r0)'
    IfSilent +2
    MessageBox MB_OK|MB_ICONINFORMATION "AutoReply 正在使用。请先暂停任务并关闭使用插件的店铺环境，再运行安装或卸载程序。"
    SetErrorLevel 20
    Abort
  ${EndIf}
  ${EndIf}
!macroend

Function .onInit
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "/ISOLATED" $R1
  ${IfNot} ${Errors}
    StrCpy $Isolated 1
  ${EndIf}
  ClearErrors
  ${GetOptions} $R0 "/AUTOUPDATE" $R1
  ${IfNot} ${Errors}
    StrCpy $AutoUpdate 1
  ${EndIf}
  ${IfNot} ${RunningX64}
    MessageBox MB_OK|MB_ICONSTOP "当前安装包适用于 Windows 10 / 11 x64。"
    Abort
  ${EndIf}
  ${IfNot} ${AtLeastWin10}
    MessageBox MB_OK|MB_ICONSTOP "当前安装包需要 Windows 10 / 11。"
    Abort
  ${EndIf}
  ReadRegDWORD $0 HKLM "SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full" "Release"
  ${If} $0 < 528040
    MessageBox MB_OK|MB_ICONSTOP "请先安装或启用 Windows 的 .NET Framework 4.8，再运行安装程序。"
    Abort
  ${EndIf}
  !insertmacro CheckNotRunning
FunctionEnd
Function un.onInit
  !insertmacro CheckNotRunning
FunctionEnd

Function KeyPage
  !insertmacro MUI_HEADER_TEXT "模型账户（可选）" "现在填写 OpenRouter API Key，也可安装后在插件的“模型账户”填写。"
  nsDialogs::Create 1018
  Pop $Dialog
  ${NSD_CreateLabel} 0 0 100% 32u "OpenRouter API Key 只加密保存在当前电脑，不保存在插件或店铺资料中。"
  Pop $0
  ${NSD_CreateLabel} 0 46u 100% 12u "OpenRouter API Key"
  Pop $0
  ${NSD_CreatePassword} 0 62u 100% 14u ""
  Pop $KeyInput
  ${If} ${FileExists} "$INSTDIR\config\openrouter-key.dat"
    ${NSD_CreateLabel} 0 86u 100% 25u "已保存账户凭据。留空保留原值，填写新 Key 则替换。"
    Pop $0
  ${Else}
    ${NSD_CreateLabel} 0 86u 100% 25u "可留空完成安装，之后在插件中填写 API Key。"
    Pop $0
  ${EndIf}
  nsDialogs::Show
FunctionEnd

Function KeyPageLeave
  ${NSD_GetText} $KeyInput $KeyValue
FunctionEnd

!macro LibreChoice Handle Code Label Position
  ${NSD_CreateCheckbox} 0 ${Position} 100% 12u "${Label}"
  Pop ${Handle}
  ${StrStr} $1 ",$LibreLanguages," ",${Code},"
  ${If} $1 != ""
    ${NSD_Check} ${Handle}
  ${EndIf}
!macroend

!macro ReadLibreChoice Handle Code
  ${NSD_GetState} ${Handle} $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $LibreLanguages "$LibreLanguages,${Code}"
  ${EndIf}
!macroend

Function LibrePage
  !insertmacro MUI_HEADER_TEXT "LibreTranslate 语言包" "选择需要翻译成简体中文的源语言。"
  StrCpy $LibreLanguages "en,zh,ms"
  IfFileExists "$INSTDIR\config\libretranslate-languages.txt" 0 +4
    FileOpen $0 "$INSTDIR\config\libretranslate-languages.txt" r
    FileRead $0 $LibreLanguages
    FileClose $0
  ${StrTrimNewLines} $LibreLanguages $LibreLanguages
  nsDialogs::Create 1018
  Pop $Dialog
  ${If} $Dialog == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 29u "LibreTranslate 和 Python 运行环境随安装包部署。英语和简体中文是基础语言包，勾选的其他语言包在安装时下载。"
  Pop $0
  !insertmacro LibreChoice $LibreMs ms "马来语" 35u
  !insertmacro LibreChoice $LibreId id "印尼语" 50u
  !insertmacro LibreChoice $LibreTh th "泰语" 65u
  !insertmacro LibreChoice $LibreVi vi "越南语" 80u
  !insertmacro LibreChoice $LibreTl tl "他加禄语" 95u
  !insertmacro LibreChoice $LibreZt zt "繁体中文" 110u
  ${NSD_CreateLabel} 0 132u 100% 27u "首次下载请保持联网。之后可重新运行安装向导更改语言选择。"
  Pop $0
  nsDialogs::Show
FunctionEnd

Function LibrePageLeave
  StrCpy $LibreLanguages "en,zh"
  !insertmacro ReadLibreChoice $LibreMs ms
  !insertmacro ReadLibreChoice $LibreId id
  !insertmacro ReadLibreChoice $LibreTh th
  !insertmacro ReadLibreChoice $LibreVi vi
  !insertmacro ReadLibreChoice $LibreTl tl
  !insertmacro ReadLibreChoice $LibreZt zt
FunctionEnd

!macro StopBundledLibre
  ${If} ${FileExists} "$INSTDIR\runtime\libretranslate\python.exe"
    ; Use this setup's stop logic even when the previous launcher is missing or outdated.
    InitPluginsDir
    File "/oname=$PLUGINSDIR\stop-libretranslate.ps1" "${PAYLOAD}\server\start-libretranslate.ps1"
    nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$PLUGINSDIR\stop-libretranslate.ps1" -Stop -InstallRoot "$INSTDIR"'
    Pop $0
    Pop $1
    ${If} $0 != 0
      MessageBox MB_OK|MB_ICONSTOP "未能停止本次安装目录中的 LibreTranslate，请关闭它后重试。" /SD IDOK
      SetErrorLevel 20
      Abort
    ${EndIf}
  ${EndIf}
!macroend

Function PrepareLibre
  ${If} $LibreLanguages == ""
    ; Silent updates keep an existing preference and leave model downloads to first launch.
    IfFileExists "$INSTDIR\config\libretranslate-languages.txt" 0 +2
      Return
    StrCpy $LibreLanguages "en,zh,ms"
  ${EndIf}
  CreateDirectory "$INSTDIR\config"
  ClearErrors
  FileOpen $0 "$INSTDIR\config\libretranslate-languages.tmp" w
  ${IfNot} ${Errors}
    FileWrite $0 $LibreLanguages
    FileClose $0
  ${EndIf}
  StrCpy $1 0
  ${IfNot} ${Errors}
    System::Call 'kernel32::MoveFileExW(w "$INSTDIR\config\libretranslate-languages.tmp", w "$INSTDIR\config\libretranslate-languages.txt", i 9) i.r1'
  ${EndIf}
  ${If} $1 == 0
    Delete "$INSTDIR\config\libretranslate-languages.tmp"
    MessageBox MB_OK|MB_ICONSTOP "语言包选择保存失败，请检查目录权限和磁盘空间。" /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  IfSilent done
  DetailPrint "正在准备选中的 LibreTranslate 语言包…"
  nsExec::ExecToLog /TIMEOUT=900000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "$INSTDIR\server\start-libretranslate.ps1" -Prepare'
  Pop $0
  ${If} $0 != 0
    DetailPrint "语言包下载尚未完成。联网后可从开始菜单启动本地翻译以继续下载。"
    MessageBox MB_OK|MB_ICONEXCLAMATION "AutoReply 已安装。部分语言包尚未下载成功，联网后可从开始菜单选择 AutoReply → 启动本地翻译继续。"
  ${EndIf}
  done:
FunctionEnd

Function SaveKey
  ${If} $KeyValue == ""
    Return
  ${EndIf}
  ; CryptProtectData uses UTF-16 bytes; the launcher decrypts with CurrentUser.
  StrCpy $0 $KeyValue
  StrLen $2 $0
  IntOp $2 $2 * 2
  System::Call '*(&w${NSIS_MAX_STRLEN} r0) p.r1'
  System::Call '*(i r2, p r1) p.r3'
  System::Call '*(i 0, p 0) p.r4'
  System::Call 'crypt32::CryptProtectData(p r3, p 0, p 0, p 0, p 0, i 1, p r4) i.r5'
  ${If} $5 = 0
    MessageBox MB_OK|MB_ICONSTOP "无法加密保存 Key，安装未完成。"
    SetErrorLevel 1
    Abort
  ${EndIf}
  System::Call '*$4(i.r6, p.r7)'
  CreateDirectory "$INSTDIR\config"
  System::Call 'kernel32::CreateFileW(w "$INSTDIR\config\openrouter-key.tmp", i 0x40000000, i 0, p 0, i 2, i 0x80, p 0) p.r8'
  System::Call 'kernel32::WriteFile(p r8, p r7, i r6, *i.r9, p 0) i.r5'
  System::Call 'kernel32::CloseHandle(p r8)'
  System::Call 'kernel32::LocalFree(p r7)'
  System::Free $1
  System::Free $3
  System::Free $4
  StrCpy $0 ""
  StrCpy $KeyValue ""
  ${If} $5 = 0
  ${OrIf} $9 != $6
    Delete "$INSTDIR\config\openrouter-key.tmp"
    MessageBox MB_OK|MB_ICONSTOP "Key 保存失败，安装未完成。"
    SetErrorLevel 1
    Abort
  ${EndIf}
  System::Call 'kernel32::MoveFileExW(w "$INSTDIR\config\openrouter-key.tmp", w "$INSTDIR\config\openrouter-key.dat", i 9) i.r5'
  ${If} $5 = 0
    Delete "$INSTDIR\config\openrouter-key.tmp"
    MessageBox MB_OK|MB_ICONSTOP "无法更新 Key，原有凭据未被替换。"
    SetErrorLevel 1
    Abort
  ${EndIf}
FunctionEnd

Section "AutoReply"
  !insertmacro CheckNotRunning
  !insertmacro StopBundledLibre
  ; Remove retired source files owned by AutoReply.
  Delete "$INSTDIR\extension\backend.js"
  Delete "$INSTDIR\server\azure-translator.js"
  Delete "$INSTDIR\scripts\start-libretranslate.ps1"
  SetOutPath "$INSTDIR"
  File /r "${PAYLOAD}\*"
  Call SaveKey
  ${If} $EXEPATH != "$INSTDIR\AutoReplySetup.exe"
    CopyFiles /SILENT "$EXEPATH" "$INSTDIR\AutoReplySetup.exe"
  ${EndIf}
  ${If} $Isolated == 1
    FileOpen $0 "$INSTDIR\.autoreply-isolated" w
    FileWrite $0 "1"
    FileClose $0
  ${Else}
    WriteRegStr HKCU "Software\Microsoft\Edge\NativeMessagingHosts\com.autoreply.workflow" "" "$INSTDIR\native-host.json"
    WriteRegStr HKCU "Software\Google\Chrome\NativeMessagingHosts\com.autoreply.workflow" "" "$INSTDIR\native-host.json"
    WriteRegStr HKCU "Software\Chromium\NativeMessagingHosts\com.autoreply.workflow" "" "$INSTDIR\native-host.json"
    WriteUninstaller "$INSTDIR\Uninstall.exe"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AutoReply" "DisplayName" "AutoReply"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AutoReply" "DisplayVersion" "${APP_VERSION}"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AutoReply" "InstallLocation" "$INSTDIR"
    WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AutoReply" "UninstallString" '"$INSTDIR\Uninstall.exe"'
    CreateDirectory "$SMPROGRAMS\AutoReply"
    CreateShortcut "$SMPROGRAMS\AutoReply\安装说明.lnk" "$INSTDIR\安装说明.md"
    CreateShortcut "$SMPROGRAMS\AutoReply\更新模型账户.lnk" "$INSTDIR\AutoReplySetup.exe"
    CreateShortcut "$SMPROGRAMS\AutoReply\启动本地翻译.lnk" "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" '-NoProfile -NoExit -ExecutionPolicy Bypass -File "$INSTDIR\server\start-libretranslate.ps1"'
  ${EndIf}
  Call PrepareLibre
SectionEnd

Section "Uninstall"
  !insertmacro CheckNotRunning
  !insertmacro StopBundledLibre
  DeleteRegKey HKCU "Software\Microsoft\Edge\NativeMessagingHosts\com.autoreply.workflow"
  DeleteRegKey HKCU "Software\Google\Chrome\NativeMessagingHosts\com.autoreply.workflow"
  DeleteRegKey HKCU "Software\Chromium\NativeMessagingHosts\com.autoreply.workflow"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\AutoReply"
  RMDir /r "$SMPROGRAMS\AutoReply"
  ; Keep the independent extension files usable so it can explain a missing host.
  Delete "$INSTDIR\AutoReplyHost.exe"
  Delete "$INSTDIR\AutoReplySetup.exe"
  Delete "$INSTDIR\native-host.json"
  Delete "$INSTDIR\package.json"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir /r "$INSTDIR\runtime"
  RMDir /r "$INSTDIR\server"
  RMDir /r "$INSTDIR\config"
  RMDir "$INSTDIR"
SectionEnd
