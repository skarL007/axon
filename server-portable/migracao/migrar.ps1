# Atualizador de migracao para instalacoes antigas do Axon Servidor (Portatil).
#
# Para quem instalou uma versao anterior do Axon Servidor (sem o motor de
# atualizacao automatica, painel v2 ou assistente novo) e quer migrar sem
# baixar o pacote completo de ~1,5 GB e SEM perder nenhum dado.
#
# Uso:
#   Atualizar-Axon-Servidor.cmd                    (duplo clique; acha sozinho)
#   Atualizar-Axon-Servidor.cmd "C:\pasta\Axon"    (arraste a pasta sobre o .cmd)
#   migrar.ps1 -Pasta "C:\pasta\Axon" [-Sim] [-SemAtualizar]
param(
    [Parameter(Position = 0)]
    [string]$Pasta = '',
    [string[]]$ProcurarEm = @(),
    [switch]$SoProcurarEm,
    [switch]$Sim,
    [switch]$SemAtualizar
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$aqui = Split-Path -Parent $MyInvocation.MyCommand.Path
$carga = Join-Path $aqui 'carga'
$distro = 'axon-portatil'
$sys32 = [Environment]::GetFolderPath([Environment+SpecialFolder]::System)
$wslExe = Join-Path $sys32 'wsl.exe'
$psExe = Join-Path $sys32 'WindowsPowerShell\v1.0\powershell.exe'
$sessaoAtual = [Diagnostics.Process]::GetCurrentProcess().SessionId
$sidAtual = [Security.Principal.WindowsIdentity]::GetCurrent().User

function Fim([string]$texto, [string]$cor = 'Gray', [int]$codigo = 0) {
    Write-Host ''
    if ($texto) { Write-Host "  $texto" -ForegroundColor $cor }
    Write-Host ''
    if (-not $Sim -and -not $SemAtualizar) {
        try { Read-Host '  Aperte Enter para fechar' | Out-Null } catch { }
    }
    exit $codigo
}

function Eh-ReparsePoint([string]$p) {
    if (-not $p -or -not (Test-Path -LiteralPath $p)) { return $false }
    try { return [bool]((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) }
    catch { return $true }
}

function Dono-UsuarioAtual([string]$p) {
    try {
        $acl = Get-Acl -LiteralPath $p
        $dono = $acl.GetOwner([Security.Principal.SecurityIdentifier])
        return ($dono -ne $null -and $dono.Equals($sidAtual))
    } catch {
        return $false
    }
}

function Pasta-Segura([string]$d) {
    if (-not $d -or -not (Test-Path -LiteralPath $d -PathType Container)) { return $false }
    if (Eh-ReparsePoint $d) { return $false }
    $localRoot = ([IO.Path]::GetFullPath($env:LOCALAPPDATA)).TrimEnd('\') + '\'
    $full = [IO.Path]::GetFullPath($d)
    if ($full.StartsWith($localRoot, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    return (Dono-UsuarioAtual $full)
}

function Eh-Instalacao([string]$d) {
    return [bool]($d -and (Pasta-Segura $d) -and (Test-Path -LiteralPath (Join-Path $d 'scripts\Axon.ps1') -PathType Leaf))
}

function Esta-Instalada([string]$d) {
    return (Test-Path -LiteralPath (Join-Path $d 'sistema\ext4.vhdx')) -or
           (Test-Path -LiteralPath (Join-Path $d '.instalado'))
}

function Sem-Prefixo([string]$p) {
    return ($p -replace '^\\\\\?\\', '').TrimEnd('\')
}

function Sha256-Arquivo([string]$p) {
    return (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant()
}

Write-Host ''
Write-Host '  AXON SERVIDOR - atualizador de migracao (seus dados ficam intactos)' -ForegroundColor Cyan
Write-Host ''

if (-not (Test-Path -LiteralPath (Join-Path $carga 'scripts\Axon.ps1') -PathType Leaf)) {
    Fim 'Falta a pasta "carga" ao lado deste arquivo. Extraia o Migrar-Axon-Servidor.zip inteiro antes de abrir.' 'Red' 1
}

# ---- 1. Encontra a instalacao existente -------------------------------------
$tentou = New-Object System.Collections.Generic.List[string]
function Acha-Instalacao {
    if ($Pasta) {
        $p = $Pasta.Trim('"')
        if (-not (Test-Path -LiteralPath $p -PathType Container)) {
            Fim "A pasta informada nao existe: $p" 'Red' 1
        }
        if (Eh-ReparsePoint $p) {
            Fim "A pasta informada e um link simbolico/juncao nao permitido: $p" 'Red' 1
        }
        if (-not (Pasta-Segura $p)) {
            Fim "A pasta informada nao pertence ao usuario atual: $p" 'Red' 1
        }
        if (Test-Path -LiteralPath (Join-Path $p 'scripts\Axon.ps1') -PathType Leaf) {
            return @((Resolve-Path -LiteralPath $p).ProviderPath)
        }
        Fim "A pasta informada nao parece ser uma instalacao do Axon Servidor (falta scripts\Axon.ps1): $p" 'Red' 1
    }

    # (a) Registro do WSL da distro axon-portatil
    $lxss = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss'
    if (-not $SoProcurarEm -and (Test-Path $lxss)) {
        foreach ($k in Get-ChildItem $lxss -ErrorAction SilentlyContinue) {
            $prop = Get-ItemProperty $k.PSPath -ErrorAction SilentlyContinue
            if (-not $prop -or $prop.DistributionName -ne $distro -or -not $prop.BasePath) { continue }
            $dir = Sem-Prefixo $prop.BasePath
            for ($i = 0; $i -lt 3 -and $dir; $i++) {
                if (Eh-Instalacao $dir) { return @($dir) }
                $dir = Split-Path -Parent $dir
            }
            $tentou.Add("registro WSL ($(Sem-Prefixo $prop.BasePath)): sem scripts\Axon.ps1")
        }
    } elseif (-not $SoProcurarEm) {
        $tentou.Add('registro WSL: nenhuma distro axon-portatil registrada')
    }

    # (b) Processo "Axon Servidor.exe" aberto na sessao atual
    $abertos = if ($SoProcurarEm) { @() } else {
        @(Get-Process -Name 'Axon Servidor' -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $sessaoAtual })
    }
    foreach ($proc in $abertos) {
        try {
            $dir = Split-Path -Parent $proc.Path
            if (Eh-Instalacao $dir) { return @($dir) }
        } catch { }
    }

    # (c) Pastas conhecidas
    $raizes = New-Object System.Collections.Generic.List[string]
    foreach ($r in $ProcurarEm) { if ($r) { $raizes.Add($r.Trim('"')) } }
    if (-not $SoProcurarEm) {
        $raizes.Add((Join-Path $env:LOCALAPPDATA 'Axon Servidor'))
        foreach ($d in [IO.DriveInfo]::GetDrives()) {
            try {
                if ($d.DriveType -eq 'Fixed' -and $d.IsReady) {
                    $raizes.Add((Join-Path $d.RootDirectory.FullName 'Axon Servidor'))
                }
            } catch { }
        }
        foreach ($esp in 'Desktop', 'MyDocuments') {
            $raizes.Add([Environment]::GetFolderPath($esp))
        }
        $raizes.Add((Join-Path $env:USERPROFILE 'Downloads'))
        $raizes.Add((Split-Path -Parent $aqui))
        $raizes.Add($aqui)
    }

    $achadas = New-Object System.Collections.Generic.List[string]
    foreach ($r in $raizes) {
        if (-not $r -or -not (Test-Path -LiteralPath $r) -or (Eh-ReparsePoint $r)) { continue }
        $candidatas = @($r) + @(Get-ChildItem -LiteralPath $r -Directory -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -match '^(Axon|axon)' -and -not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) } |
            ForEach-Object { $_.FullName })
        foreach ($c in $candidatas) {
            if ((Eh-Instalacao $c) -and -not ($achadas -contains $c)) { $achadas.Add($c) }
        }
    }
    $tentou.Add('pastas conhecidas (AppData\Local\Axon Servidor, discos locais, Desktop, Documentos, Downloads)')
    return @($achadas | Sort-Object { if (Esta-Instalada $_) { 0 } else { 1 } })
}

$achadas = @(Acha-Instalacao)
if ($achadas.Count -eq 0) {
    Write-Host '  Nao encontrei o Axon Servidor instalado neste PC. Procurei em:' -ForegroundColor Red
    foreach ($t in $tentou) { Write-Host "    - $t" -ForegroundColor Gray }
    Write-Host ''
    Write-Host '  Arraste a pasta do seu Axon Servidor para cima de "Atualizar-Axon-Servidor.cmd",' -ForegroundColor Yellow
    Write-Host '  ou rode:  migrar.ps1 -Pasta "C:\caminho\do\Axon Servidor"' -ForegroundColor Yellow
    Fim 'Nada foi alterado.' 'Red' 1
}

if ($achadas.Count -eq 1 -or $Sim) {
    $alvo = $achadas[0]
} else {
    Write-Host '  Encontrei mais de uma pasta do Axon Servidor:' -ForegroundColor Yellow
    for ($i = 0; $i -lt $achadas.Count; $i++) {
        $marca = if (Esta-Instalada $achadas[$i]) { '  (instalada)' } else { '' }
        Write-Host ("   [{0}] {1}{2}" -f ($i + 1), $achadas[$i], $marca)
    }
    $n = 0
    $resp = Read-Host '  Qual delas voce deseja atualizar? (digite o numero)'
    if (-not [int]::TryParse($resp, [ref]$n) -or $n -lt 1 -or $n -gt $achadas.Count) {
        Fim 'Numero invalido. Nada foi alterado.' 'Red' 1
    }
    $alvo = $achadas[$n - 1]
}

if (-not (Pasta-Segura $alvo)) {
    Fim "Pasta alvo recusada por seguranca (link simbolico ou dono diferente): $alvo" 'Red' 1
}

Write-Host "  Instalacao encontrada: $alvo" -ForegroundColor White
Write-Host '  Preservando 100% dos dados: axon.conf, ACESSOS.txt, sistema\ext4.vhdx e banco SQLite.' -ForegroundColor Gray
Write-Host ''

# Confirmacao ANTES de copiar ou modificar qualquer arquivo
if (-not $Sim) {
    $conf = Read-Host '  Confirmar migracao dos scripts e launcher nesta pasta? (S/n)'
    if ($conf -and $conf -notmatch '^(s|sim|y|yes)$') {
        Fim 'Cancelado pelo usuario. Nada foi alterado.' 'Yellow' 0
    }
}

# ---- 2. Backup dos scripts antigos, copia explicita e checagem SHA-256 ------
$copiados = New-Object System.Collections.Generic.List[hashtable]
$srvRelativos = @(
    'axon-start.sh',
    'axon-update.sh',
    'compose.yaml',
    'Caddyfile',
    'komodo-registrar.sh',
    'painel\painel.py',
    'painel\index.html'
)

try {
    foreach ($subDir in @('scripts', 'scripts\servidor', 'scripts\servidor\painel')) {
        $dCheck = Join-Path $alvo $subDir
        if (Test-Path -LiteralPath $dCheck) {
            if (Eh-ReparsePoint $dCheck) { throw "Subpasta insegura (link simbolico): $dCheck" }
        } else {
            New-Item -ItemType Directory -Force $dCheck | Out-Null
        }
    }

    $antes = Join-Path $alvo 'scripts\antes-da-migracao'
    if (Eh-ReparsePoint $antes) { throw "Pasta de backup insegura (link simbolico): $antes" }
    if (-not (Test-Path -LiteralPath $antes)) {
        New-Item -ItemType Directory -Force $antes | Out-Null
        $velhoPs = Join-Path $alvo 'scripts\Axon.ps1'
        if ((Test-Path -LiteralPath $velhoPs -PathType Leaf) -and -not (Eh-ReparsePoint $velhoPs)) {
            Copy-Item -LiteralPath $velhoPs -Destination (Join-Path $antes 'Axon.ps1') -Force
        }
        foreach ($rel in $srvRelativos) {
            $velhoF = Join-Path $alvo ("scripts\servidor\" + $rel)
            if ((Test-Path -LiteralPath $velhoF -PathType Leaf) -and -not (Eh-ReparsePoint $velhoF)) {
                $bkDest = Join-Path $antes ("servidor\" + $rel)
                New-Item -ItemType Directory -Force (Split-Path -Parent $bkDest) | Out-Null
                Copy-Item -LiteralPath $velhoF -Destination $bkDest -Force
            }
        }
    }

    function Copia-Verificada([string]$orig, [string]$dest) {
        if (Eh-ReparsePoint $orig) { throw "Origem e link simbolico: $orig" }
        if (Eh-ReparsePoint $dest) { throw "Destino e link simbolico: $dest" }
        $shaOrig = Sha256-Arquivo $orig
        New-Item -ItemType Directory -Force (Split-Path -Parent $dest) | Out-Null
        Copy-Item -LiteralPath $orig -Destination $dest -Force
        $shaDest = Sha256-Arquivo $dest
        if ($shaDest -ne $shaOrig) { throw "SHA-256 divergiu ao copiar $dest" }
        Unblock-File -LiteralPath $dest -ErrorAction SilentlyContinue
        $copiados.Add(@{ Dest = $dest; Sha = $shaOrig })
    }

    Copia-Verificada (Join-Path $carga 'scripts\Axon.ps1') (Join-Path $alvo 'scripts\Axon.ps1')
    foreach ($rel in $srvRelativos) {
        $srcF = Join-Path $carga ("scripts\servidor\" + $rel)
        if (-not (Test-Path -LiteralPath $srcF -PathType Leaf)) {
            throw "Falta arquivo obrigatorio na carga: $rel"
        }
        Copia-Verificada $srcF (Join-Path $alvo ("scripts\servidor\" + $rel))
    }

    # Atualiza "Axon Servidor.exe" se veio no pacote de migracao
    $novoExe = Join-Path $carga 'Axon Servidor.exe'
    $exeInst = Join-Path $alvo 'Axon Servidor.exe'
    if (Test-Path -LiteralPath $novoExe -PathType Leaf) {
        if ((Test-Path -LiteralPath $exeInst -PathType Leaf) -and -not (Eh-ReparsePoint $exeInst) -and -not (Test-Path -LiteralPath (Join-Path $antes 'Axon Servidor.exe'))) {
            Copy-Item -LiteralPath $exeInst -Destination (Join-Path $antes 'Axon Servidor.exe') -Force
        }
        if ((Test-Path -LiteralPath $exeInst -PathType Leaf) -and -not (Eh-ReparsePoint $exeInst)) {
            $exeCompleto = (Resolve-Path -LiteralPath $exeInst).ProviderPath
            Get-Process -Name 'Axon Servidor' -ErrorAction SilentlyContinue |
                Where-Object { $_.SessionId -eq $sessaoAtual } |
                ForEach-Object {
                    try { if ($_.Path -ieq $exeCompleto) { $_ | Stop-Process -Force -ErrorAction SilentlyContinue } } catch { }
                }
            Start-Sleep -Milliseconds 800
        }
        Copia-Verificada $novoExe $exeInst
    }

    # Reconfirma SHA-256 de todos os scripts antes de injetar no WSL / executar
    foreach ($item in $copiados) {
        if ((Eh-ReparsePoint $item.Dest) -or ((Sha256-Arquivo $item.Dest) -ne $item.Sha)) {
            throw "Integridade SHA-256 falhou antes da execucao: $($item.Dest)"
        }
    }
} catch {
    Fim "Nao consegui atualizar os arquivos locais: $($_.Exception.Message)" 'Red' 1
}

Write-Host '  OK  Scripts locais e launcher atualizados com SHA-256 verificado (backup em scripts\antes-da-migracao).' -ForegroundColor Green

if ($SemAtualizar) {
    Fim "Migracao local concluida em $alvo (modo -SemAtualizar). Seus dados nao foram tocados." 'Green' 0
}

# ---- 3. Injeta scripts atualizados na distro WSL `axon-portatil` ------------
if (Test-Path -LiteralPath $wslExe -PathType Leaf) {
    $oldEnc = [Console]::OutputEncoding
    [Console]::OutputEncoding = [System.Text.Encoding]::Unicode
    $listaRaw = & $wslExe -l -q 2>&1 | ForEach-Object { "$_" }
    [Console]::OutputEncoding = $oldEnc
    $distros = @((@($listaRaw) -join "`n") -replace "`0", '' -split "`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })

    if ($distros -contains $distro) {
        Write-Host '  -> Sincronizando scripts dentro do sistema do Axon (WSL)...' -ForegroundColor Cyan
        $srvWin = Join-Path $alvo 'scripts\servidor'
        $srvWsl = (& $wslExe -d $distro -u root --exec wslpath -u "$srvWin" 2>$null | Select-Object -First 1)
        if ($srvWsl) {
            $cmdSync = 'set -e; mkdir -p /opt/axon/painel; for f in axon-start.sh axon-update.sh compose.yaml Caddyfile komodo-registrar.sh painel/painel.py painel/index.html; do [ -f "$1/$f" ] || continue; tr -d "\r" < "$1/$f" > "/opt/axon/$f.novo" && mv -f "/opt/axon/$f.novo" "/opt/axon/$f"; done; chmod 755 /opt/axon/*.sh; if [ -d /run/systemd/system ]; then systemctl restart axon-painel.service >/dev/null 2>&1 || true; fi'
            & $wslExe -d $distro -u root --exec sh -c $cmdSync _ "$srvWsl"
            if ($LASTEXITCODE -eq 0) {
                Write-Host '  OK  Scripts do servidor e painel v2 aplicados na distro.' -ForegroundColor Green
            } else {
                Write-Host '  !!  Aviso: nao consegui sincronizar agora (sera aplicado automaticamente no proximo start).' -ForegroundColor Yellow
            }
        }
    }
}

# ---- 4. Dispara atualizacao atomica via Axon.ps1 -Atualizar -----------------
Write-Host ''
Write-Host '  Verificando e baixando a versao mais recente do Axon Servidor' -ForegroundColor White
Write-Host '  (com backup verificado do SQLite, checagem SHA-256 e rollback automatico)...' -ForegroundColor Gray
Write-Host ''

$axonPs1 = Join-Path $alvo 'scripts\Axon.ps1'
& $psExe -NoProfile -ExecutionPolicy Bypass -File $axonPs1 -Atualizar -Gui
$codUpd = $LASTEXITCODE

if ($codUpd -eq 0) {
    Fim 'Migracao e atualizacao concluidas com sucesso! Abra o atalho "Axon Servidor" ou o Painel Admin.' 'Green' 0
} else {
    Write-Host ''
    Write-Host '  !!  Os novos scripts, painel v2 e motor de atualizacao ja foram instalados,' -ForegroundColor Yellow
    Write-Host '      mas a etapa online nao completou (nenhum dado foi perdido).' -ForegroundColor Yellow
    Write-Host '      Abra o "Axon Servidor" para ligar o servidor e use o botao Atualizar no Painel Admin.' -ForegroundColor Yellow
    Fim 'Migracao local pronta; verifique a mensagem acima.' 'Yellow' $codUpd
}
