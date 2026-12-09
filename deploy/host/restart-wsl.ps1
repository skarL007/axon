<#
.SYNOPSIS
  Reinicia o WSL que hospeda o Axon e confere se tudo voltou.

.DESCRIPTION
  O WSL só lê o .wslconfig ao iniciar. Este script aplica as mudanças pendentes
  (por exemplo hostAddressLoopback=true) com um `wsl --shutdown`, sobe a distro
  de novo e espera os contêineres do Axon ficarem saudáveis. O servidor fica
  fora do ar por cerca de dois minutos: rode só quando ninguém estiver usando.

  Depois confere o que motivou a mudança: o Windows precisa alcançar o LiveKit
  pelo IP da LAN do próprio host. Sem isso o navegador deste PC fala com o
  LiveKit dando a volta pelo roteador (hairpin), com perda de pacotes.

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File deploy\host\restart-wsl.ps1
#>
param(
  # Names reach the command line of wsl.exe, so they are limited to the same
  # shape the desktop app accepts, and may not start with a dash.
  [ValidatePattern('^[A-Za-z0-9._][A-Za-z0-9._-]{0,63}$')]
  [string]$Distro = 'axon-wsl',
  [ValidatePattern('^[A-Za-z0-9._][A-Za-z0-9._-]{0,63}$')]
  [string[]]$Containers = @('axon', 'axon-livekit-local', 'axon-tunnel', 'axon-gateway-caddy'),
  [int]$TimeoutSeconds = 300
)

$ErrorActionPreference = 'Stop'

function Get-ContainerHealth([string]$name) {
  if ($name -notmatch '^[A-Za-z0-9._][A-Za-z0-9._-]{0,63}$') { throw "Nome de container invalido: $name" }
  # --exec runs docker directly, with no shell inside the distro.
  $state = wsl.exe -d $Distro -u root --exec docker inspect -f '{{.State.Running}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' $name 2>$null
  if ($LASTEXITCODE -ne 0 -or -not $state) { return 'ausente' }
  return ($state | Select-Object -First 1).Trim()
}

Write-Host "Desligando o WSL (o servidor sai do ar agora)..."
wsl.exe --shutdown
Start-Sleep -Seconds 8

Write-Host "Subindo a distro $Distro..."
wsl.exe -d $Distro -u root --exec true
if ($LASTEXITCODE -ne 0) { throw "A distro $Distro nao iniciou." }

$deadline = (Get-Date).AddSeconds($TimeoutSeconds)
$pending = $Containers
while ($pending.Count -gt 0 -and (Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 5
  $pending = @($Containers | Where-Object {
    $h = Get-ContainerHealth $_
    -not ($h -eq 'true healthy' -or $h -eq 'true none')
  })
  Write-Host ("Aguardando: " + ($(if ($pending.Count) { $pending -join ', ' } else { 'nenhum' })))
}

$failed = $false
foreach ($c in $Containers) {
  $h = Get-ContainerHealth $c
  Write-Host ("{0,-22} {1}" -f $c, $h)
  if (-not ($h -eq 'true healthy' -or $h -eq 'true none')) { $failed = $true }
}

# Caminho direto Windows -> LiveKit pelo IP da LAN (o que hostAddressLoopback libera).
$lan = Get-NetIPAddress -AddressFamily IPv4 |
  Where-Object { $_.PrefixOrigin -in 'Dhcp', 'Manual' -and $_.IPAddress -notlike '169.254.*' -and $_.IPAddress -ne '127.0.0.1' } |
  Select-Object -ExpandProperty IPAddress
$direct = $false
foreach ($ip in $lan) {
  $ok = (Test-NetConnection $ip -Port 7881 -WarningAction SilentlyContinue).TcpTestSucceeded
  Write-Host ("LiveKit em {0}:7881 -> {1}" -f $ip, $(if ($ok) { 'alcancavel' } else { 'NAO alcancavel' }))
  if ($ok) { $direct = $true }
}

if ($failed) {
  Write-Host "RESULTADO: ha conteiner que nao voltou saudavel. Veja acima." -ForegroundColor Red
  exit 1
}
if (-not $direct) {
  Write-Host "RESULTADO: servidor no ar, mas o LiveKit continua inalcancavel pelo IP da LAN (hairpin persiste)." -ForegroundColor Yellow
  exit 2
}
Write-Host "RESULTADO: servidor no ar e LiveKit alcancavel pelo IP da LAN." -ForegroundColor Green
exit 0
