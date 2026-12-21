Unicode true

!ifndef VERSION
  !define VERSION "1.8.14"
!endif
!ifndef PAYLOAD_DIR
  !define PAYLOAD_DIR "payload"
!endif
!ifndef ICON_FILE
  !define ICON_FILE "..\..\packages\desktop\build\icon.ico"
!endif
!ifndef OUT_FILE
  !define OUT_FILE "Axon-Servidor-${VERSION}-Setup.exe"
!endif

!define APP_NAME "Axon Servidor"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\AxonServidor"
!define UNINST_EXE "Desinstalar-Axon-Servidor.exe"

!include "MUI2.nsh"
!include "FileFunc.nsh"

Name "${APP_NAME} ${VERSION}"
OutFile "${OUT_FILE}"
InstallDir "$LOCALAPPDATA\${APP_NAME}"
InstallDirRegKey HKCU "${UNINST_KEY}" "InstallLocation"
RequestExecutionLevel user
SetCompress off
CRCCheck on
BrandingText "${APP_NAME} ${VERSION}"
ShowInstDetails show
ShowUnInstDetails show


!define MUI_ICON "${ICON_FILE}"
!define MUI_UNICON "${ICON_FILE}"
!define MUI_ABORTWARNING

!define MUI_WELCOMEPAGE_TITLE "Bem-vindo ao ${APP_NAME} ${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "Este instalador coloca o Axon Servidor completo e pronto para usar no seu computador.$\r$\n$\r$\nSerão criados na sua Área de Trabalho os atalhos com o ícone do Axon para ligar o servidor, abrir o Painel do Dono e desligar com segurança.$\r$\n$\r$\nClique em Avançar para continuar."

!define MUI_FINISHPAGE_TITLE "${APP_NAME} instalado!"
!define MUI_FINISHPAGE_TEXT "Os atalhos com o ícone do Axon já estão na sua Área de Trabalho:$\r$\n$\r$\n  • Axon Servidor (ligar o servidor)$\r$\n  • Desligar Axon Servidor (desligar com segurança)$\r$\n  • Axon - Painel Admin (abrir o Painel do Dono)$\r$\n$\r$\nVocê pode abrir o Axon Servidor agora para concluir o assistente inicial de 3 passos."
!define MUI_FINISHPAGE_RUN "$INSTDIR\Axon Servidor.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Abrir o Axon Servidor agora"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "PortugueseBR"

VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=${LANG_PORTUGUESEBR} "ProductName" "${APP_NAME}"
VIAddVersionKey /LANG=${LANG_PORTUGUESEBR} "CompanyName" "Axon"
VIAddVersionKey /LANG=${LANG_PORTUGUESEBR} "FileDescription" "Instalador único do Axon Servidor ${VERSION}"
VIAddVersionKey /LANG=${LANG_PORTUGUESEBR} "FileVersion" "${VERSION}.0"
VIAddVersionKey /LANG=${LANG_PORTUGUESEBR} "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=${LANG_PORTUGUESEBR} "LegalCopyright" "Axon (AGPL-3.0)"

Section "Axon Servidor" SecMain
  SectionIn RO

  SetOutPath "$INSTDIR"

  ; Instala todo o pacote pré-compilado preservando axon.conf existente
  File /r /x axon.conf /x axon.ico "${PAYLOAD_DIR}\*.*"
  File "/oname=$INSTDIR\axon.ico" "${ICON_FILE}"

  IfFileExists "$INSTDIR\axon.conf" +2 0
    File "/oname=$INSTDIR\axon.conf" "${PAYLOAD_DIR}\axon.conf"

  WriteUninstaller "$INSTDIR\${UNINST_EXE}"

  ; Atalhos na Área de Trabalho (WorkingDirectory = $INSTDIR, ícone oficial do Axon)
  SetOutPath "$INSTDIR"
  CreateShortcut "$DESKTOP\Axon Servidor.lnk" "$INSTDIR\Axon Servidor.exe" "" "$INSTDIR\axon.ico" 0 SW_SHOWNORMAL "" "Liga o servidor Axon e mostra o link para os amigos"
  CreateShortcut "$DESKTOP\Desligar Axon Servidor.lnk" "$INSTDIR\Axon Servidor.exe" "--desligar" "$INSTDIR\axon.ico" 0 SW_SHOWNORMAL "" "Desliga o servidor Axon com segurança"
  CreateShortcut "$DESKTOP\Axon - Painel Admin.lnk" "$INSTDIR\Axon Servidor.exe" "--painel" "$INSTDIR\axon.ico" 0 SW_SHOWNORMAL "" "Abre o painel do dono do seu servidor Axon"

  ; Atalhos no Menu Iniciar
  CreateDirectory "$SMPROGRAMS\${APP_NAME}"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\Axon Servidor.lnk" "$INSTDIR\Axon Servidor.exe" "" "$INSTDIR\axon.ico" 0 SW_SHOWNORMAL "" "Liga o servidor Axon e mostra o link para os amigos"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\Desligar Axon Servidor.lnk" "$INSTDIR\Axon Servidor.exe" "--desligar" "$INSTDIR\axon.ico" 0 SW_SHOWNORMAL "" "Desliga o servidor Axon com segurança"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\Axon - Painel Admin.lnk" "$INSTDIR\Axon Servidor.exe" "--painel" "$INSTDIR\axon.ico" 0 SW_SHOWNORMAL "" "Abre o painel do dono do seu servidor Axon"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\Atualizar Axon Servidor.lnk" "$INSTDIR\Axon Servidor.exe" "--atualizar" "$INSTDIR\axon.ico" 0 SW_SHOWNORMAL "" "Verifica e instala atualizações do Axon Servidor"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\Pasta do Axon Servidor.lnk" "$INSTDIR" "" "$INSTDIR\axon.ico" 0 SW_SHOWNORMAL "" "Abre a pasta do Axon Servidor"
  CreateShortcut "$SMPROGRAMS\${APP_NAME}\Desinstalar Axon Servidor.lnk" "$INSTDIR\${UNINST_EXE}" "" "$INSTDIR\axon.ico" 0 SW_SHOWNORMAL "" "Remove o Axon Servidor do computador"

  ; Registro no Adicionar ou Remover Programas (por usuário)
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0

  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${APP_NAME} ${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "Axon"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\axon.ico"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\${UNINST_EXE}"'
  WriteRegStr HKCU "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\${UNINST_EXE}" /S'
  WriteRegStr HKCU "${UNINST_KEY}" "URLInfoAbout" "https://github.com/skarL007/axon"
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "EstimatedSize" "$0"

  ; Atualiza cache de ícones da Área de Trabalho imediatamente
  System::Call 'shell32.dll::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
SectionEnd

Section "Uninstall"
  ; Remove atalhos da Área de Trabalho e Menu Iniciar
  Delete "$DESKTOP\Axon Servidor.lnk"
  Delete "$DESKTOP\Desligar Axon Servidor.lnk"
  Delete "$DESKTOP\Axon - Painel Admin.lnk"
  RMDir /r "$SMPROGRAMS\${APP_NAME}"

  ; Remove arquivos do programa (preservando dados do servidor em sistema\ ou ACESSOS.txt se existirem)
  Delete "$INSTDIR\Axon Servidor.exe"
  Delete "$INSTDIR\axon.ico"
  Delete "$INSTDIR\axon.png"
  Delete "$INSTDIR\Axon.cmd"
  Delete "$INSTDIR\Desligar Axon.cmd"
  Delete "$INSTDIR\Zerar Axon.cmd"
  Delete "$INSTDIR\Axon Servidor.command"
  Delete "$INSTDIR\Axon - Painel Admin.command"
  Delete "$INSTDIR\Desligar Axon Servidor.command"
  Delete "$INSTDIR\axon.sh"
  Delete "$INSTDIR\LEIA-ME.txt"
  Delete "$INSTDIR\LICENSE"
  Delete "$INSTDIR\NOTICE"
  Delete "$INSTDIR\${UNINST_EXE}"
  RMDir /r "$INSTDIR\imagens"
  RMDir /r "$INSTDIR\scripts"
  RMDir /r "$INSTDIR\codigo-fonte"

  ; Só remove axon.conf se ainda não houver servidor inicializado (sistema\ ou ACESSOS.txt)
  IfFileExists "$INSTDIR\sistema\*.*" keep_data 0
  IfFileExists "$INSTDIR\ACESSOS.txt" keep_data 0
  Delete "$INSTDIR\axon.conf"
  keep_data:

  ; Remove a pasta apenas se estiver vazia (nunca apaga dados do usuário)
  RMDir "$INSTDIR"

  DeleteRegKey HKCU "${UNINST_KEY}"
  System::Call 'shell32.dll::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
SectionEnd
