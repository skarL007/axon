# Axon Servidor (Windows): instala (na primeira vez) e liga o servidor.
#   Axon.ps1                    liga e abre o painel admin no navegador
#   Axon.ps1 -Desligar          desliga
#   Axon.ps1 -Zerar             apaga tudo (contas, mensagens, arquivos) e volta ao zero
#   Axon.ps1 -ChecarAtualizacao consulta o feed e mostra se existe versao nova
#   Axon.ps1 -Atualizar         baixa, verifica SHA-256, faz backup SQLite e atualiza (com rollback)
#   -Gui                        chamado pelo "Axon Servidor.exe": nada de perguntas nem
#                               pausas; erros saem como linhas ERRO=/ERRO_CODIGO= e o
#                               resultado como SITE=/PAINEL= para a janela mostrar.
#   -DesligarConflitos          desliga outras distros WSL com Docker sem perguntar.
#   -IgnorarConflitos           segue mesmo com outra distro Docker ativa (nao recomendado).
param([switch]$Desligar, [switch]$Zerar, [switch]$Atualizar, [switch]$ChecarAtualizacao, [switch]$Gui, [switch]$DesligarConflitos, [switch]$IgnorarConflitos)

# Continue, nao Stop: no PowerShell 5.1 qualquer linha de stderr do wsl.exe
# viraria erro fatal. Cada passo confere o proprio codigo de saida.
$ErrorActionPreference = 'Continue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
# Com WSL_UTF8=1 o wsl.exe -l sairia em UTF-8 e a funcao Distros leria errado.
Remove-Item Env:WSL_UTF8 -ErrorAction SilentlyContinue
if (-not $Gui) { $Host.UI.RawUI.WindowTitle = 'Axon Servidor' }

$Pacote = Split-Path -Parent $PSScriptRoot
$Distro = 'axon-portatil'
$Disco = Join-Path $Pacote 'sistema'
$RaizTar = Join-Path $Pacote 'imagens\axon-distro.tar.gz'
$ImagensTar = Join-Path $Pacote 'imagens\axon-imagens.tar.gz'
$WslExe = [IO.Path]::Combine($env:SystemRoot, 'System32', 'wsl.exe')
$NotepadExe = [IO.Path]::Combine($env:SystemRoot, 'System32', 'notepad.exe')

function Passo($t) { Write-Host "-> $t" -ForegroundColor Cyan }
function Ok($t) { Write-Host "   OK  $t" -ForegroundColor Green }
function Aviso($t) { Write-Host "   !!  $t" -ForegroundColor Yellow }
function Pausa { if (-not $Gui) { Write-Host ''; Read-Host 'Aperte Enter para fechar' | Out-Null } }
function Falha($t, $codigo = 'GERAL') {
    Write-Host ''
    Write-Host "Nao deu certo: $t" -ForegroundColor Red
    if ($Gui) {
        Write-Output ('ERRO_CODIGO=' + $codigo)
        Write-Output ('ERRO=' + ($t -replace "`r?`n\s*", ' '))
    }
    Pausa
    exit 1
}

# wsl.exe escreve em UTF-16; isto roda e devolve o texto limpo + codigo de saida.
function Wsl16 {
    $old = [Console]::OutputEncoding
    [Console]::OutputEncoding = [System.Text.Encoding]::Unicode
    $out = & $WslExe @args 2>&1 | ForEach-Object { "$_" }
    $codigo = $LASTEXITCODE
    [Console]::OutputEncoding = $old
    $texto = (@($out) -join "`n") -replace "`0", ''
    return @{ Texto = $texto.Trim(); Codigo = $codigo }
}

function Distros([switch]$Rodando) {
    $opcoes = @('-l', '-q'); if ($Rodando) { $opcoes += '--running' }
    $r = Wsl16 @opcoes
    if ($r.Codigo -ne 0) { return @() }
    return @($r.Texto -split "`n" | ForEach-Object { $_.Trim([char]0, ' ', "`r") } | Where-Object { $_ })
}

function Instalada { return (Distros) -contains $Distro }

# Erros conhecidos do WSL viram uma explicacao que da para seguir.
function ExplicaWsl($texto) {
    if ($texto -match '0x80370102|0x80370114|HCS_E_HYPERV_NOT_INSTALLED|Virtual Machine Platform|Plataforma de M.quina Virtual|virtualiza|BIOS') {
        Falha ("a virtualizacao esta desligada neste PC. Faca as duas coisas e reinicie:`n" +
               "   1. Ligue a virtualizacao na BIOS/UEFI (Intel VT-x / AMD SVM).`n" +
               "   2. Ative 'Plataforma de Maquina Virtual' (botao Instalar WSL faz isso).`n" +
               "   Detalhe do Windows: $texto") 'SEM_VIRTUALIZACAO'
    }
    if ($texto -match '0x8007019e|0x80070422|WSL.*(not|nao|n.o).*(install|habilit|enabled)|wsl --install') {
        Falha "o WSL nao esta instalado/ativado neste PC. Detalhe do Windows: $texto" 'SEM_WSL'
    }
    if ($texto -match '0x80070070|espa.o|disk.*full|not enough space') {
        Falha "falta espaco em disco. Detalhe do Windows: $texto" 'SEM_ESPACO'
    }
}

# O WSL guarda onde fica o disco (sistema\ext4.vhdx). Se a pasta do Axon foi
# movida ou renomeada, aponta o registro para o lugar novo.
function CorrigeLocalDoDisco {
    $chave = Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss' -ErrorAction SilentlyContinue |
        Where-Object { (Get-ItemProperty $_.PSPath).DistributionName -eq $Distro } | Select-Object -First 1
    if (-not $chave) { return }
    $atual = ((Get-ItemProperty $chave.PSPath).BasePath -replace '^\\\\\?\\', '').TrimEnd('\')
    if ($atual -ieq $Disco.TrimEnd('\')) { return }
    if (Test-Path (Join-Path $atual 'ext4.vhdx')) { return }
    if (-not (Test-Path (Join-Path $Disco 'ext4.vhdx'))) {
        Falha ("o disco do Axon nao esta mais em '$atual' nem em '$Disco'.`n" +
               "   Volte a pasta para onde estava ou use 'Zerar Axon' para comecar do zero.") 'DISCO_SUMIU'
    }
    & $WslExe --terminate $Distro *> $null
    Set-ItemProperty $chave.PSPath -Name BasePath -Value $Disco
    Ok 'A pasta do Axon mudou de lugar; o WSL ja foi avisado'
}

function ParaManterVivo {
    Get-CimInstance Win32_Process -Filter "Name='wsl.exe'" -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandLine -match "-d $Distro .*sleep infinity" } |
        ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

Write-Host ''
Write-Host '  AXON  servidor' -ForegroundColor Magenta
Write-Host ''

# ---- pacote completo? -------------------------------------------------------
# Abrir direto de dentro do .zip roda o script numa pasta temporaria, sem as imagens.
if (-not $Desligar -and -not $Zerar -and -not $Atualizar -and -not $ChecarAtualizacao) {
    foreach ($arq in $RaizTar, $ImagensTar) {
        if (-not (Test-Path $arq)) {
            if ($Pacote -like "$([IO.Path]::GetTempPath().TrimEnd('\'))*") {
                Falha ("parece que o Axon foi aberto de dentro do .zip.`n" +
                       "   Clique com o botao direito no Axon-Servidor.zip > Extrair tudo,`n" +
                       "   e abra o 'Axon Servidor.exe' da pasta extraida.") 'DENTRO_DO_ZIP'
            }
            Falha "falta o arquivo $arq. O download veio incompleto: baixe o Axon-Servidor.zip de novo." 'PACOTE_INCOMPLETO'
        }
    }
}

# ---- WSL presente? ---------------------------------------------------------
if (-not (Test-Path -LiteralPath $WslExe)) {
    Falha ("o WSL nao esta instalado neste PC. Use o botao 'Instalar WSL' (ou, no PowerShell`n" +
           "   como administrador: wsl --install --no-distribution), reinicie o PC e abra o Axon de novo.") 'SEM_WSL'
}
$st = Wsl16 --status
if ($st.Codigo -ne 0) {
    $ver = Wsl16 --version
    if ($ver.Codigo -ne 0) {
        ExplicaWsl ($st.Texto + ' ' + $ver.Texto)
        Falha ("o WSL nao esta pronto neste PC. Use o botao 'Instalar WSL' (ou, no PowerShell`n" +
               "   como administrador: wsl --install --no-distribution), reinicie o PC e abra o Axon de novo.`n" +
               "   Detalhe do Windows: $($st.Texto)") 'SEM_WSL'
    }
}
# WSL antigo (o que vem embutido no Windows 10) funciona, mas sem systemd e com
# mais falhas de rede; o da Microsoft Store e o recomendado.
if ((Wsl16 --version).Codigo -ne 0) {
    Aviso 'WSL antigo (embutido no Windows). Se algo falhar, rode no PowerShell: wsl --update'
}

if ($Desligar) {
    Passo 'Desligando o Axon'
    ParaManterVivo
    & $WslExe --terminate $Distro *> $null
    Ok 'Axon desligado'
    if (-not $Gui) { Start-Sleep 2 }
    exit 0
}

function Eh-ReparsePoint([string]$p) {
    if (-not $p -or -not (Test-Path -LiteralPath $p)) { return $false }
    try { return [bool]((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) }
    catch { return $true }
}

if ($Zerar) {
    Write-Host 'Isto APAGA tudo do Axon: contas, mensagens, arquivos enviados,' -ForegroundColor Yellow
    Write-Host 'configuracao do Komodo e senhas. O pacote continua e volta como novo.' -ForegroundColor Yellow
    $r = Read-Host 'Digite ZERAR para confirmar'
    if ($r -cne 'ZERAR') { Write-Host 'Cancelado.'; Start-Sleep 2; exit 0 }
    if (Instalada) {
        ParaManterVivo
        & $WslExe --terminate $Distro *> $null
        $u = Wsl16 --unregister $Distro
        if ($u.Codigo -ne 0) { Falha "o wsl --unregister falhou: $($u.Texto)" }
    }
    if ((Test-Path -LiteralPath $Disco) -and -not (Eh-ReparsePoint $Disco)) {
        Remove-Item -LiteralPath $Disco -Recurse -Force -ErrorAction SilentlyContinue
    }
    $acessosZerar = Join-Path $Pacote 'ACESSOS.txt'
    if ((Test-Path -LiteralPath $acessosZerar) -and -not (Eh-ReparsePoint $acessosZerar)) {
        Remove-Item -LiteralPath $acessosZerar -Force -ErrorAction SilentlyContinue
    }
    Ok 'Axon zerado. Abra o "Axon Servidor" para comecar do zero.'
    Pausa
    exit 0
}

if ($ChecarAtualizacao -or $Atualizar) {
    if (-not (Instalada)) { Falha 'o Axon Servidor ainda nao esta instalado neste PC. Abra o Axon Servidor uma vez primeiro.' 'NAO_INSTALADO' }
    $sub = if ($Atualizar) { 'apply' } else { 'check' }
    Passo (if ($Atualizar) { 'Atualizando o Axon Servidor (backup SQLite + SHA-256 + rollback automatico)' } else { 'Verificando atualizacoes do Axon Servidor' })
    $updLocal = Join-Path $Pacote 'scripts\servidor\axon-update.sh'
    if (Test-Path $updLocal) {
        $updWsl = (& $WslExe -d $Distro -u root --exec wslpath -u "$updLocal" 2>$null | Select-Object -First 1)
        if ($updWsl) {
            & $WslExe -d $Distro -u root --exec sh -c 'tr -d "\r" < "$1" > /opt/axon/axon-update.sh.novo && mv -f /opt/axon/axon-update.sh.novo /opt/axon/axon-update.sh && chmod 755 /opt/axon/axon-update.sh' _ "$updWsl"
        }
    }
    $pkgWsl = (& $WslExe -d $Distro -u root --exec wslpath -u "$Pacote" 2>$null | Select-Object -First 1)
    & $WslExe -d $Distro -u root --exec bash /opt/axon/axon-update.sh $sub --pkg "$pkgWsl"
    $codigoUpd = $LASTEXITCODE
    if ($Atualizar -and $codigoUpd -eq 0) {
        $pendWin = Join-Path $Pacote 'atualizacao\windows-pendente'
        $pendPs1 = Join-Path $pendWin 'Axon.ps1'
        $destPs1 = Join-Path $Pacote 'scripts\Axon.ps1'
        if ((Test-Path -LiteralPath $pendPs1 -PathType Leaf) -and -not (Eh-ReparsePoint $pendWin) -and -not (Eh-ReparsePoint $pendPs1) -and -not (Eh-ReparsePoint $destPs1)) {
            Copy-Item -LiteralPath $pendPs1 -Destination $destPs1 -Force
            Unblock-File -LiteralPath $destPs1 -ErrorAction SilentlyContinue
            Remove-Item -LiteralPath $pendWin -Recurse -Force -ErrorAction SilentlyContinue
        }
        Ok 'Atualizacao concluida.'
    }
    if ($codigoUpd -ne 0) { Falha 'a verificacao/atualizacao falhou (veja as mensagens acima).' 'UPDATE' }
    Pausa
    exit 0
}

# ---- conflito com outro servidor Docker no mesmo PC -----------------------
# Todas as distros WSL2 dividem a mesma rede; dois Docker ao mesmo tempo
# brigam pelas regras de rede.
$outras = Distros -Rodando | Where-Object { $_ -ne $Distro }
foreach ($d in $outras) {
    if ($d -notmatch '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$') { continue }
    & $WslExe -d $d --exec sh -c 'command -v dockerd >/dev/null && pgrep -x dockerd >/dev/null' *> $null
    if ($LASTEXITCODE -ne 0) { continue }
    if ($DesligarConflitos) {
        & $WslExe --terminate $d *> $null; Ok "'$d' desligada"
    } elseif ($IgnorarConflitos) {
        Aviso "A distro WSL '$d' esta rodando Docker; seguindo por causa de -IgnorarConflitos."
    } elseif ($Gui) {
        Falha "a distro WSL '$d' (por exemplo o Docker Desktop) esta rodando Docker. Os dois juntos derrubam a rede um do outro." "CONFLITO:$d"
    } else {
        Aviso "A distro WSL '$d' esta rodando Docker. Os dois juntos derrubam a rede um do outro."
        $r = $null
        try {
            if (-not [Console]::IsInputRedirected) {
                $r = Read-Host "   Desligar '$d' agora para continuar? (s/N)"
            }
        } catch { $r = $null }
        if ($r -and $r -match '^(s|sim)$') {
            & $WslExe --terminate $d *> $null; Ok "'$d' desligada"
        } else {
            Falha "cancelado para nao derrubar a rede da distro '$d'. Desligue '$d' (ou use -DesligarConflitos) e tente de novo." "CONFLITO:$d"
        }
    }
}

# ---- lugar da pasta --------------------------------------------------------
if ($Pacote -like '\\*') {
    Falha "a pasta do Axon esta num caminho de rede ($Pacote). Copie a pasta para um disco deste PC, como C:\Axon." 'LUGAR_RUIM'
}
if (-not (Instalada)) {
    # OneDrive tentaria enviar o disco do servidor (varios GB, sempre mudando)
    # e pode tirar os arquivos grandes do PC; pasta comprimida ou criptografada
    # faz o wsl --import falhar. O "Axon Servidor.exe" ja instala fora disso.
    foreach ($nuvem in @($env:OneDrive, $env:OneDriveConsumer, $env:OneDriveCommercial) | Where-Object { $_ }) {
        if ($Pacote.StartsWith($nuvem.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
            Falha "a pasta do Axon esta dentro do OneDrive ($nuvem). Abra o 'Axon Servidor.exe' (ele instala no lugar certo) ou mova a pasta para C:\Axon." 'LUGAR_RUIM'
        }
    }
    $attr = (Get-Item $Pacote).Attributes
    if ($attr -band ([IO.FileAttributes]::Compressed -bor [IO.FileAttributes]::Encrypted)) {
        Falha 'a pasta do Axon esta comprimida ou criptografada pelo Windows. Mova a pasta para C:\Axon e abra de novo.' 'LUGAR_RUIM'
    }
}

# ---- espaco em disco -------------------------------------------------------
$letra = (Split-Path -Qualifier $Pacote).TrimEnd(':')
$livre = [math]::Round((Get-PSDrive -Name $letra).Free / 1GB, 1)
if (-not (Instalada) -and $livre -lt 12) {
    Falha "so $livre GB livres em ${letra}:. A instalacao precisa de uns 12 GB." 'SEM_ESPACO'
} elseif ($livre -lt 5) {
    Aviso "So $livre GB livres em ${letra}:. Libere espaco: o disco do Axon fica nesta pasta."
}

# ---- instala na primeira vez ----------------------------------------------
if (-not (Instalada)) {
    Passo 'Instalando o sistema do Axon (so na primeira vez, 1 a 3 minutos)'
    New-Item -ItemType Directory -Force $Disco | Out-Null
    $imp = Wsl16 --import $Distro $Disco $RaizTar --version 2
    if ($imp.Codigo -ne 0 -or -not (Instalada)) {
        ExplicaWsl $imp.Texto
        Falha "o wsl --import falhou: $($imp.Texto)" 'IMPORT'
    }
    Ok 'Instalado'
}

CorrigeLocalDoDisco

# Instalacoes antigas: o Docker usava o systemd para criar os cgroups dos
# containers e podia falhar com "Failed to activate service
# 'org.freedesktop.systemd1': timed out". Com o driver cgroupfs ele nao depende
# do systemd para isso. A distro e religada para o Docker ler a configuracao
# nova sem precisar do systemd que pode estar travado.
# grep: 0 = ja atualizado, 1 = falta atualizar; outro codigo = a distro nem
# respondeu, e quem trata isso e o passo seguinte.
& $WslExe -d $Distro -u root --exec grep -q cgroupfs /etc/docker/daemon.json *> $null
if ($LASTEXITCODE -eq 1) {
    Passo 'Atualizando a configuracao do Docker'
    $daemon = @'
{
  "exec-opts": ["native.cgroupdriver=cgroupfs"],
  "bip": "10.231.0.1/24",
  "default-address-pools": [{ "base": "10.232.0.0/16", "size": 24 }],
  "log-driver": "json-file",
  "log-opts": { "max-size": "10m", "max-file": "3" }
}
'@
    # Em base64: pela pipe o PowerShell 5.1 grudaria BOM e CRLF e o Docker nao leria o JSON.
    $b64 = [Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes($daemon.Replace("`r", '')))
    & $WslExe -d $Distro -u root --exec sh -c "echo $b64 | base64 -d > /etc/docker/daemon.json"
    if ($LASTEXITCODE -ne 0) { Falha 'nao consegui atualizar a configuracao do Docker.' }
    ParaManterVivo
    & $WslExe --terminate $Distro *> $null
    Ok 'Docker atualizado'
}

# ---- memoria do WSL --------------------------------------------------------
# Sem isto a VM do WSL guarda o cache de disco que o Linux juntou (imagens,
# arquivos enviados, transmissoes) e so cresce, ate metade da RAM do PC, sem
# devolver nada ao Windows. So acrescenta o que falta no .wslconfig do usuario:
#  - autoMemoryReclaim=dropCache: com a CPU parada, devolve o cache ao Windows;
#  - memory=: teto da VM, so quando o Axon e a unica distro WSL do PC (o
#    .wslconfig vale para todas, e outra pode precisar de mais).
#  - processors=: ate metade dos processadores logicos (minimo 2, maximo 4),
#    tambem so quando o Axon e a unica distro e a chave ainda nao existe.
# sparseVhd fica de fora: a Microsoft desligou por risco de corromper o disco.
function OtimizaWsl {
    $quer = 'sim'
    Get-Content (Join-Path $Pacote 'axon.conf') -ErrorAction SilentlyContinue | ForEach-Object {
        if ($_ -match '^\s*OTIMIZAR_WSL\s*=\s*(\S+)') { $quer = $Matches[1].ToLower() }
    }
    if ($quer -notmatch '^(sim|s|yes|true|1)$') { return }
    $arq = Join-Path $env:USERPROFILE '.wslconfig'
    $linhas = New-Object System.Collections.Generic.List[string]
    if (Test-Path $arq) { foreach ($l in @(Get-Content $arq -Encoding UTF8)) { $linhas.Add($l) } }
    $tem = { param($chave) [bool]($linhas | Where-Object { $_ -match "^\s*$chave\s*=" }) }
    $faltam = @()
    if (-not (& $tem 'autoMemoryReclaim')) {
        $faltam += , @('experimental', '# Axon Servidor: devolve ao Windows a RAM que o WSL so usava de cache', 'autoMemoryReclaim=dropCache')
    }
    $sozinho = @(Distros | Where-Object { $_ -ne $Distro }).Count -eq 0
    if ($sozinho -and -not (& $tem 'memory')) {
        $ramGB = [math]::Floor((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB)
        $teto = [math]::Max(3, [math]::Min(6, [math]::Floor($ramGB / 4)))
        if ($teto -lt [math]::Floor($ramGB / 2)) {
            $faltam += , @('wsl2', "# Axon Servidor: teto de RAM da VM do WSL (o padrao e metade dos ${ramGB} GB do PC)", "memory=${teto}GB")
        }
    }
    if ($sozinho -and -not (& $tem 'processors')) {
        $logicos = [int](Get-CimInstance Win32_ComputerSystem).NumberOfLogicalProcessors
        $cpus = [math]::Max(2, [math]::Min(4, [math]::Floor($logicos / 2)))
        if ($cpus -lt $logicos) {
            $faltam += , @('wsl2', '# Axon Servidor: deixa processadores livres para o Windows e os jogos', "processors=$cpus")
        }
    }
    if ($faltam.Count -eq 0) { return }
    if ((Test-Path $arq) -and -not (Test-Path "$arq.antes-axon")) { Copy-Item $arq "$arq.antes-axon" }
    foreach ($par in $faltam) {
        $i = -1
        for ($j = 0; $j -lt $linhas.Count; $j++) { if ($linhas[$j] -match "^\s*\[\s*$($par[0])\s*\]") { $i = $j; break } }
        if ($i -ge 0) {
            $linhas.Insert($i + 1, $par[2]); $linhas.Insert($i + 1, $par[1])
        } else {
            if ($linhas.Count -gt 0 -and $linhas[$linhas.Count - 1].Trim()) { $linhas.Add('') }
            $linhas.Add("[$($par[0])]"); $linhas.Add($par[1]); $linhas.Add($par[2])
        }
    }
    try {
        [IO.File]::WriteAllText($arq, (($linhas -join "`r`n") + "`r`n"), (New-Object System.Text.UTF8Encoding $false))
    } catch { Aviso "Nao consegui gravar $arq ($($_.Exception.Message)); seguindo sem otimizar o WSL."; return }
    $mudou = ($faltam | ForEach-Object { $_[2] }) -join ', '
    if (@(Distros -Rodando).Count -eq 0) { Ok "Recursos do WSL ajustados ($mudou)" }
    else { Ok "Recursos do WSL ajustados ($mudou); vale quando o WSL reiniciar (por exemplo, ao reiniciar o PC)" }
}
OtimizaWsl

# ---- liga a distro e mantem viva ------------------------------------------
Passo 'Ligando o servidor'
$vivo = Get-CimInstance Win32_Process -Filter "Name='wsl.exe'" |
    Where-Object { $_.CommandLine -match "-d $Distro .*sleep infinity" }
if (-not $vivo) {
    # Sem console nenhum: com Start-Process -WindowStyle Hidden, o Windows
    # Terminal (padrao no Windows 11) pode abrir uma aba visivel, e fechar a
    # aba desligaria o servidor.
    $info = New-Object System.Diagnostics.ProcessStartInfo $WslExe, "-d $Distro -u root --exec sleep infinity"
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    [void][System.Diagnostics.Process]::Start($info)

    # Porta ja usada por outro programa no Windows: o navegador cairia nele.
    $portas = @{ AXON_PORTA = 8090; KOMODO_PORTA = 9121 }
    Get-Content (Join-Path $Pacote 'axon.conf') -ErrorAction SilentlyContinue | ForEach-Object {
        if ($_ -match '^\s*(AXON_PORTA|KOMODO_PORTA)\s*=\s*(\d+)') { $portas[$Matches[1]] = [int]$Matches[2] }
    }
    foreach ($p in @($portas.AXON_PORTA, $portas.KOMODO_PORTA, 8095)) {
        $dono = Get-NetTCPConnection -State Listen -LocalPort $p -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($dono) {
            $nome = (Get-Process -Id $dono.OwningProcess -ErrorAction SilentlyContinue).ProcessName
            if ($nome -notmatch '^(wslrelay|wslhost|wsl|vmmem|vmmemWSL|svchost)$') {
                Aviso "A porta $p ja esta em uso por '$nome'. O Axon vai tentar escolher outra porta livre automaticamente."
            }
        }
    }
}
$prazo = (Get-Date).AddSeconds(90)
do {
    & $WslExe -d $Distro -u root -- true *> $null
    if ($LASTEXITCODE -eq 0) { break }
    Start-Sleep 2
} while ((Get-Date) -lt $prazo)
if ($LASTEXITCODE -ne 0) {
    $t = Wsl16 -d $Distro -u root -- true
    ExplicaWsl $t.Texto
    Falha "o sistema do Axon nao respondeu. Reinicie o PC (ou rode 'wsl --shutdown') e tente de novo. Detalhe: $($t.Texto)" 'DISTRO_MUDA'
}

# ---- sobe os containers ----------------------------------------------------
# Os scripts de servidor vem do pacote (scripts\servidor) e se copiam para a
# distro; assim uma versao nova do pacote atualiza instalacoes antigas.
# --exec: sem shell no meio, que comeria as barras invertidas do caminho do Windows.
$inicio = '/opt/axon/axon-start.sh'
$novo = Join-Path $Pacote 'scripts\servidor\axon-start.sh'
if (Test-Path $novo) {
    $inicio = (& $WslExe -d $Distro -u root --exec wslpath -u "$novo" 2>$null | Select-Object -First 1)
    if (-not $inicio) { $inicio = '/opt/axon/axon-start.sh' }
}
Passo 'Subindo o Axon (na primeira vez carrega as imagens: uns 3 a 8 minutos)'
& $WslExe -d $Distro -u root --exec bash "$inicio" "$Pacote" 2>&1 | ForEach-Object { "$_" } | Tee-Object -Variable saida
if ($LASTEXITCODE -ne 0) { Falha 'o servidor nao subiu (mensagens acima).' 'START' }

$site = (($saida | Where-Object { $_ -match '^SITE=' } | Select-Object -Last 1) -replace '^SITE=', '').Trim()
if (-not $site) { $site = 'http://localhost:8090' }
$acessos = Join-Path $Pacote 'ACESSOS.txt'
$painel = (($saida | Where-Object { $_ -match '^PAINEL=' } | Select-Object -Last 1) -replace '^PAINEL=', '').Trim()
$linkErro = (($saida | Where-Object { $_ -match '^LINK_ERRO=' } | Select-Object -Last 1) -replace '^LINK_ERRO=', '').Trim()

if ($Gui) { exit 0 }  # a janela le SITE=/PAINEL= e cuida do resto

$siteHttpsValido = $site -match '^https://[A-Za-z0-9.-]+(:\d+)?(/[^\s"<>]*)?$'
$siteLocalValido = $site -match '^http://(localhost|127\.0\.0\.1):\d+(/[^\s"<>]*)?$'
$painelValido = $painel -match '^http://127\.0\.0\.1:\d+(/#t=[A-Za-z0-9._~+/=-]+)?$'

Write-Host ''
if ($siteHttpsValido) {
    Write-Host '  ==============================================================' -ForegroundColor Magenta
    Write-Host '   LINK PARA OS AMIGOS:' -ForegroundColor Magenta
    Write-Host "   $site" -ForegroundColor White
    Write-Host '  ==============================================================' -ForegroundColor Magenta
    try { Set-Clipboard -Value $site; Write-Host '   (ja copiado: e so colar no WhatsApp/Discord)' -ForegroundColor Gray } catch { }
} else {
    Ok "Axon no ar so neste PC: $site"
    if ($linkErro) { Aviso "O link publico nao saiu: $linkErro" }
}

Write-Host ''
Write-Host '   Voce e o administrador. O painel admin abre no navegador:' -ForegroundColor Gray
Write-Host '   link para mandar, senhas, convites e opcoes do servidor.' -ForegroundColor Gray
Write-Host '   Pode fechar esta janela; o servidor continua ligado ate "Desligar Axon".' -ForegroundColor Gray
if ($painelValido) {
    Start-Process $painel
} else {
    if ($painel) { Aviso 'URL do painel admin ignorada por formato invalido.' }
    if ((Test-Path -LiteralPath $acessos) -and -not (Eh-ReparsePoint $acessos) -and (Test-Path -LiteralPath $NotepadExe)) {
        Start-Process -FilePath $NotepadExe -ArgumentList ('"' + $acessos + '"')
    }
    if ($siteHttpsValido -or $siteLocalValido) {
        Start-Process $site
    } else {
        Aviso 'URL do servidor ignorada por formato invalido.'
    }
}
Start-Sleep 8
