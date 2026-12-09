# Monta o pacote "Axon-Servidor" (Windows, Linux e Mac) e o Axon-Servidor.zip.
#   powershell -NoProfile -ExecutionPolicy Bypass -File server-portable\instalador\montar.ps1
#
# Entradas:
#   -Imagens   pasta com axon-distro.tar.gz e axon-imagens.tar.gz (gerados por construir.sh)
#   -Fonte     axon-portatil-codigo-fonte.tar.gz (AGPL-3.0, veja construir.sh)
# Saida:
#   <Saida>\Axon-Servidor\   pacote pronto (os .tar.gz entram como hardlink, sem copiar)
#   <Saida>\Axon-Servidor.zip
param(
    [string]$Imagens = '',
    [string]$Fonte = '',
    [string]$Saida = ''
)
$ErrorActionPreference = 'Stop'
$aqui = Split-Path -Parent $MyInvocation.MyCommand.Path
$portatil = Split-Path -Parent $aqui
$repoRoot = Split-Path -Parent $portatil
if (-not $Imagens) { $Imagens = Join-Path $repoRoot 'build-portatil\imagens' }
if (-not $Fonte) { $Fonte = Join-Path $repoRoot 'build-portatil\codigo-fonte\axon-portatil-codigo-fonte.tar.gz' }
if (-not $Saida) { $Saida = Join-Path $repoRoot 'build-portatil\saida' }
$icone = Join-Path $repoRoot 'assets\brand\axon.ico'
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$pkg = Join-Path $Saida 'Axon-Servidor'
$zip = Join-Path $Saida 'Axon-Servidor.zip'
$utf8 = New-Object Text.UTF8Encoding $false

function Texto($origem, $destino, [switch]$Crlf) {
    $t = [IO.File]::ReadAllText($origem).Replace("`r`n", "`n")
    if ($Crlf) { $t = $t.Replace("`n", "`r`n") }
    New-Item -ItemType Directory -Force (Split-Path -Parent $destino) | Out-Null
    [IO.File]::WriteAllText($destino, $t, $utf8)
}

if (Test-Path $pkg) { Remove-Item -Recurse -Force $pkg }
New-Item -ItemType Directory -Force "$pkg\imagens", "$pkg\codigo-fonte", "$pkg\scripts\servidor\painel" | Out-Null

# Windows
& $csc /nologo /warnaserror /target:winexe /optimize+ /codepage:65001 "/win32icon:$icone" `
    /r:System.Windows.Forms.dll /r:System.Drawing.dll "/out:$pkg\Axon Servidor.exe" (Join-Path $aqui 'AxonServidor.cs')
if ($LASTEXITCODE -ne 0) { throw "csc falhou ($LASTEXITCODE)" }
Copy-Item $icone "$pkg\axon.ico"
foreach ($f in 'Axon.cmd', 'Desligar Axon.cmd', 'Zerar Axon.cmd', 'LEIA-ME.txt', 'axon.conf') {
    Texto "$portatil\windows\$f" "$pkg\$f" -Crlf
}
foreach ($legal in 'LICENSE', 'NOTICE') {
    Texto (Join-Path $repoRoot $legal) (Join-Path $pkg $legal) -Crlf
}
Texto "$portatil\windows\scripts\Axon.ps1" "$pkg\scripts\Axon.ps1" -Crlf

# Scripts do servidor (WSL e controle do Linux/Mac): sempre LF.
$srv = "$portatil\distro\rootfs\opt\axon"
foreach ($f in 'axon-start.sh', 'axon-update.sh', 'compose.yaml', 'Caddyfile', 'komodo-registrar.sh', 'painel\painel.py', 'painel\index.html') {
    Texto "$srv\$f" "$pkg\scripts\servidor\$f"
}

# Linux/Mac
foreach ($f in Get-ChildItem "$portatil\unix" -File) {
    if ($f.Extension -eq '.png') { Copy-Item $f.FullName "$pkg\$($f.Name)" } else { Texto $f.FullName "$pkg\$($f.Name)" }
}

# Imagens e codigo-fonte: hardlink (mesmo disco) para nao duplicar 1,5 GB.
foreach ($f in 'axon-distro.tar.gz', 'axon-imagens.tar.gz') {
    $o = Join-Path $Imagens $f
    if (-not (Test-Path $o)) { throw "falta $o" }
    New-Item -ItemType HardLink -Path "$pkg\imagens\$f" -Target $o | Out-Null
}
if (-not (Test-Path $Fonte)) { throw "falta $Fonte" }
New-Item -ItemType HardLink -Path "$pkg\codigo-fonte\$(Split-Path -Leaf $Fonte)" -Target $Fonte | Out-Null

# Zip com permissoes Unix (axon.sh e .command executaveis no Linux/Mac).
$py = (Get-Command python -ErrorAction SilentlyContinue).Source
if (-not $py) { throw 'precisa do python para montar o zip' }
& $py (Join-Path $aqui 'zipar.py') $pkg $zip
if ($LASTEXITCODE -ne 0) { throw "zipar.py falhou ($LASTEXITCODE)" }
Write-Host ("OK: {0} ({1:N0} MB)" -f $zip, ((Get-Item $zip).Length / 1MB))
