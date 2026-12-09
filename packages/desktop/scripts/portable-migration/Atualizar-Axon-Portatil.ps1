<#
  Atualizador único para quem usa o Axon portátil de uma versão que ainda não
  sabe se atualizar sozinha (1.8.0 e anteriores).

  O que faz, nesta ordem:
    1. acha o arquivo portátil antigo (o que está aberto agora, o que você
       arrastou para este script, ou o mais novo achado em Área de Trabalho,
       Downloads, Documentos e na pasta deste script);
    2. lê latest-portable.yml no servidor e baixa o portátil novo, conferindo
       tamanho e sha512 antes de usar;
    3. fecha o Axon, se estiver aberto;
    4. troca o arquivo antigo pelo novo, com o mesmo nome e na mesma pasta, para
       atalhos e fixações continuarem funcionando;
    5. abre o Axon.

  Suas conversas, sua conta e suas configurações ficam em %APPDATA%\Axon, fora
  do arquivo portátil. Este script nunca mexe nessa pasta.

  Depois desta troca o portátil novo se atualiza sozinho: este script é rodado
  uma vez só.

  Parâmetros:
    -OldFile   caminho do portátil antigo (opcional)
    -Yes       não pergunta nada, assume "sim"
    -NoLaunch  não abre o Axon no final
    -Force     troca mesmo que não dê para provar que o servidor tem uma versão
               mais nova (versão igual, mais antiga ou desconhecida do arquivo)
    -FeedUrl   só para testes: este script só baixa do repositório oficial do
               Axon no GitHub (github.com/skarL007/axon, https); outro endereço
               só é aceito se for da própria máquina (loopback)
#>
param(
  [string]$OldFile = '',
  [string]$FeedUrl = 'https://github.com/skarL007/axon/releases/latest/download/',
  [switch]$Yes,
  [switch]$NoLaunch,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

# Nome que o electron-builder dá ao portátil (portable.artifactName).
$FileRe = '^Axon-(\d+\.\d+\.\d+)-win-(x64|arm64)-portable\.exe$'
$Sha512Re = '^[A-Za-z0-9+/]{86}==$'

function Say([string]$text) { Write-Host $text }

function Stop-Script([string]$text) {
  Write-Host ''
  Write-Host ('ERRO: ' + $text) -ForegroundColor Red
  Write-Host 'Nada foi alterado no seu Axon antigo.' -ForegroundColor Yellow
  exit 1
}

function Confirm-Step([string]$question) {
  if ($Yes) { return $true }
  $answer = Read-Host ($question + ' [S/n]')
  return ($answer -eq '' -or $answer -match '^(s|sim|y|yes)$')
}

function Test-CanWrite([string]$dir) {
  $probe = Join-Path $dir ('.axon-teste-' + [Guid]::NewGuid().ToString('N'))
  try {
    [IO.File]::WriteAllBytes($probe, [byte[]]@())
    Remove-Item -LiteralPath $probe -Force
    return $true
  } catch {
    return $false
  }
}

function Get-Arch {
  $native = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  if ($native -eq 'ARM64') { return 'arm64' }
  return 'x64'
}

function Get-Scalar([string]$yml, [string]$key) {
  foreach ($line in ($yml -split "`r?`n")) {
    if ($line -match ('^' + $key + ':\s*(.+?)\s*$')) {
      return $Matches[1].Trim("'", '"')
    }
  }
  return $null
}

function Test-NotReparsePoint([string]$p) {
  if (-not (Test-Path -LiteralPath $p)) { return $true }
  try {
    $item = Get-Item -LiteralPath $p -Force -ErrorAction Stop
    return (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0)
  } catch {
    return $false
  }
}

# Baixa $url sem aceitar mais de $max bytes (nem no cabeçalho, nem pelo que
# realmente chega). Redirecionamentos são recusados por padrão; apenas para o
# feed oficial no GitHub (https://github.com/skarL007/axon/releases/) são
# seguidos redirecionamentos HTTPS estritos para github.com (mesmo repo),
# objects.githubusercontent.com ou release-assets.githubusercontent.com.
# Com $arquivo grava em um arquivo temporário novo (FileMode.CreateNew, sem
# seguir symlinks pré-plantados); sem $arquivo devolve o texto.
function Baixa-Seguro([string]$url, [int64]$max, [string]$arquivo = '') {
  $urlAtual = $url
  $resp = $null
  for ($salto = 0; $salto -lt 4; $salto++) {
    $uriAtual = [Uri]$urlAtual
    $req = [Net.HttpWebRequest]::Create($urlAtual)
    $req.AllowAutoRedirect = $false
    $req.Timeout = 30000
    $req.ReadWriteTimeout = 60000
    $req.UserAgent = 'Atualizar-Axon-Portatil'
    # Sem Cache-Control: evita fechamento prematuro de conexão por proxies/CDNs
    # em downloads grandes.
    try {
      $resp = $req.GetResponse()
    } catch [Net.WebException] {
      $codigo = if ($_.Exception.Response) { [int]$_.Exception.Response.StatusCode } else { 0 }
      if ($codigo -gt 0) { throw ('o servidor respondeu ' + $codigo) }
      throw $_.Exception.Message
    }
    $status = [int]$resp.StatusCode
    if ($status -in @(301, 302, 303, 307, 308)) {
      $loc = $resp.Headers['Location']
      $resp.Close()
      $resp = $null
      $ehGitHub = ($uriAtual.Scheme -eq 'https') -and ($uriAtual.Host -ieq 'github.com')
      if (-not $ehGitHub -or -not $loc) {
        throw ('o servidor respondeu ' + $status + ' (redirecionamentos não são aceitos)')
      }
      $destino = New-Object Uri($uriAtual, $loc)
      $hostOk = ($destino.Scheme -eq 'https') -and $destino.IsDefaultPort -and (
        (($destino.Host -ieq 'github.com') -and $destino.AbsolutePath.StartsWith($PrefixoDoRepo, [StringComparison]::OrdinalIgnoreCase)) -or
        ($destino.Host -ieq 'objects.githubusercontent.com') -or
        ($destino.Host -ieq 'release-assets.githubusercontent.com')
      )
      if (-not $hostOk) {
        throw ('o servidor redirecionou para um endereço não permitido: ' + $destino.Host)
      }
      $urlAtual = $destino.AbsoluteUri
      continue
    }
    break
  }
  if (-not $resp) { throw 'muitos redirecionamentos' }
  try {
    if ([int]$resp.StatusCode -ne 200) { throw ('o servidor respondeu ' + [int]$resp.StatusCode + ' (redirecionamentos não são aceitos)') }
    if ($resp.ContentLength -gt $max) { throw 'o servidor anunciou um arquivo maior do que o permitido' }
    $entrada = $resp.GetResponseStream()
    $saida = if ($arquivo) { [IO.File]::Open($arquivo, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None) } else { New-Object IO.MemoryStream }
    try {
      $buffer = New-Object byte[] 81920
      $total = [int64]0
      while (($n = $entrada.Read($buffer, 0, $buffer.Length)) -gt 0) {
        $total += $n
        if ($total -gt $max) { throw 'o servidor mandou mais bytes do que o permitido' }
        $saida.Write($buffer, 0, $n)
      }
      if ($arquivo) { return $null }
      return [Text.Encoding]::UTF8.GetString($saida.ToArray())
    } finally {
      $saida.Dispose()
      $entrada.Dispose()
    }
  } finally {
    $resp.Close()
  }
}

# Versão (x.y.z) gravada dentro do próprio .exe, que é a que vale: o nome do
# arquivo é do usuário (pode ter sido renomeado) e, depois de uma atualização
# no lugar, continua dizendo a versão antiga.
function Get-VersaoDoExe([string]$arquivo) {
  try {
    $v = (Get-Item -LiteralPath $arquivo -ErrorAction Stop).VersionInfo.FileVersion
    if ($v -match '^(\d+)\.(\d+)\.(\d+)') { return [Version]($Matches[1] + '.' + $Matches[2] + '.' + $Matches[3]) }
  } catch { }
  return $null
}

# --- 0. Endereço do servidor -------------------------------------------------
# O servidor do Axon é fixo (o mesmo de packages/desktop/electron-builder.yml,
# `publish`). Um endereço dado por quem chamou o script, ou lido de um atalho
# adulterado, não pode apontar este script para outro lugar: o sha512 que ele
# confere vem do mesmo servidor de onde baixa, então quem escolhe o servidor
# escolhe o que será instalado. Só a própria máquina (loopback) é aceita além
# dele, para os testes.
$HostDoServidor = 'github.com'
$PrefixoDoRepo = '/skarL007/axon/releases/'
try { $feedUri = [Uri]$FeedUrl } catch { Stop-Script ('FeedUrl inválido: ' + $FeedUrl) }
$loopback = @('localhost', '127.0.0.1', '[::1]') -contains $feedUri.Host
$ehServidorDoAxon = ($feedUri.Scheme -eq 'https') -and ($feedUri.Host -ieq $HostDoServidor) -and $feedUri.IsDefaultPort -and $feedUri.AbsolutePath.StartsWith($PrefixoDoRepo, [StringComparison]::OrdinalIgnoreCase)
$ehLoopbackDeTeste = ($feedUri.Scheme -eq 'http') -and $loopback
if (-not $ehServidorDoAxon -and -not $ehLoopbackDeTeste) {
  Stop-Script ('Este atualizador só baixa de https://' + $HostDoServidor + $PrefixoDoRepo + ' . Endereço recusado: ' + $feedUri.AbsoluteUri)
}
$feedBase = $feedUri.AbsoluteUri
if (-not $feedBase.EndsWith('/')) { $feedBase += '/' }

$arch = Get-Arch
$feedName = if ($arch -eq 'x64') { 'latest-portable.yml' } else { 'latest-portable-' + $arch + '.yml' }

Say ''
Say 'Atualizador do Axon portátil'
Say '---------------------------'

# --- 1. Achar o portátil antigo ---------------------------------------------
# O portátil se desempacota em %TEMP%\nsXXXX.tmp\app\Axon.exe e roda de lá; o
# processo-pai desse Axon.exe é o arquivo portátil de verdade.
$running = @()
foreach ($proc in @(Get-CimInstance Win32_Process -Filter "Name='Axon.exe'" -ErrorAction SilentlyContinue)) {
  if (-not $proc.ExecutablePath -or $proc.ExecutablePath -notmatch '\\ns[^\\]*\.tmp\\app\\Axon\.exe$') { continue }
  $parent = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $proc.ParentProcessId) -ErrorAction SilentlyContinue
  if ($parent -and $parent.ExecutablePath -and $parent.ExecutablePath -notmatch '\\ns[^\\]*\.tmp\\app\\Axon\.exe$') {
    $running += [pscustomobject]@{ Pid = $proc.ProcessId; LauncherPid = $parent.ProcessId; LauncherPath = $parent.ExecutablePath }
  }
}

if ($OldFile -eq '' -and $args.Count -gt 0) { $OldFile = [string]$args[0] }

if ($OldFile -ne '') {
  if (-not (Test-Path -LiteralPath $OldFile -PathType Leaf)) { Stop-Script ('Não achei o arquivo: ' + $OldFile) }
  $OldFile = (Resolve-Path -LiteralPath $OldFile).ProviderPath
} else {
  $open = @($running | Select-Object -ExpandProperty LauncherPath -Unique)
  if ($open.Count -eq 1) {
    $OldFile = $open[0]
    Say ('Axon portátil aberto agora: ' + $OldFile)
  } else {
    $folders = @(
      [Environment]::GetFolderPath('Desktop'),
      (Join-Path $env:USERPROFILE 'Downloads'),
      [Environment]::GetFolderPath('MyDocuments'),
      $PSScriptRoot,
      (Get-Location).ProviderPath
    ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -Unique
    $found = @()
    foreach ($folder in $open + $folders) {
      if (Test-Path -LiteralPath $folder -PathType Leaf) { $found += Get-Item -LiteralPath $folder; continue }
      $found += Get-ChildItem -LiteralPath $folder -Filter 'Axon-*-portable.exe' -File -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -match $FileRe }
    }
    $found = @($found | Sort-Object LastWriteTime -Descending | Group-Object FullName | ForEach-Object { $_.Group[0] })
    if ($found.Count -eq 0) {
      Stop-Script ('Não achei nenhum Axon portátil. Arraste o arquivo Axon-...-portable.exe para cima deste script, ou rode: .\Atualizar-Axon-Portatil.ps1 -OldFile "C:\caminho\Axon-1.8.0-win-x64-portable.exe"')
    }
    if ($found.Count -eq 1 -or $Yes) {
      $OldFile = $found[0].FullName
    } else {
      Say 'Achei mais de um Axon portátil:'
      for ($i = 0; $i -lt $found.Count; $i++) { Say ('  [' + ($i + 1) + '] ' + $found[$i].FullName) }
      $pick = Read-Host 'Qual deles atualizar? (número)'
      $index = 0
      if (-not [int]::TryParse($pick, [ref]$index) -or $index -lt 1 -or $index -gt $found.Count) { Stop-Script 'Número inválido.' }
      $OldFile = $found[$index - 1].FullName
    }
    Say ('Vou atualizar: ' + $OldFile)
  }
}

$oldVersion = Get-VersaoDoExe $OldFile
$versaoPeloNome = $false
if (-not $oldVersion -and (Split-Path -Leaf $OldFile) -match $FileRe) {
  $oldVersion = [Version]$Matches[1]
  $versaoPeloNome = $true
}

# --- 2. Ler o servidor ------------------------------------------------------
Say ('Consultando o servidor: ' + $feedBase)
try {
  $ymlText = Baixa-Seguro ($feedBase + $feedName) 65536
} catch {
  Stop-Script ('Não consegui ler ' + $feedName + ' no servidor (' + $_.Exception.Message + '). O dono precisa publicar o portátil novo e o ' + $feedName + ' na pasta de downloads.')
}

$newVersionText = Get-Scalar $ymlText 'version'
$newName = Get-Scalar $ymlText 'path'
$newSha = Get-Scalar $ymlText 'sha512'
$newSizeText = Get-Scalar $ymlText 'size'
if (-not $newVersionText -or -not $newName -or -not $newSha -or -not $newSizeText) { Stop-Script ($feedName + ' está incompleto.') }
if ($newName -notmatch $FileRe -or $Matches[1] -ne $newVersionText -or $Matches[2] -ne $arch) { Stop-Script ($feedName + ' aponta para um arquivo inesperado: ' + $newName) }
if ($newSha -notmatch $Sha512Re) { Stop-Script ($feedName + ' tem um sha512 inválido.') }
if ($newSizeText -notmatch '^\d+$' -or [int64]$newSizeText -le 0 -or [int64]$newSizeText -gt 1GB) { Stop-Script ($feedName + ' tem um tamanho inválido.') }
$newSize = [int64]$newSizeText
$newVersion = [Version]$newVersionText

# Só se troca por uma versão que se PROVE mais nova. Sem saber a versão do
# arquivo, ou com um servidor que oferece a mesma versão ou uma mais antiga, o
# script para: ele existe para atualizar, e trocar um programa por um mais velho
# (ou por um que não dá para comparar) não é isso. -Force é a única exceção.
if (-not $oldVersion) {
  if (-not $Force) {
    Stop-Script ('Não consegui descobrir a versão de ' + $OldFile + ' (nem pelo próprio arquivo, nem pelo nome), então não dá para ter certeza de que ' + $newVersion + ' é mais nova. Se você sabe que é, rode de novo com -Force.')
  }
  Write-Host ('AVISO: -Force: não sei a versão do arquivo atual; vou trocá-lo pela ' + $newVersion + ' mesmo assim.') -ForegroundColor Yellow
} elseif ($newVersion -le $oldVersion) {
  if (-not $Force) {
    if ($newVersion -eq $oldVersion) {
      Say ('Seu Axon portátil já está na versão ' + $oldVersion + ', a mesma do servidor. Nada a fazer.')
    } else {
      Say ('Seu Axon portátil (' + $oldVersion + ') é MAIS NOVO que o do servidor (' + $newVersion + '). Não vou trocá-lo por uma versão mais antiga. Se tiver certeza, rode de novo com -Force.')
    }
    exit 0
  }
  Write-Host ('AVISO: -Force: o servidor oferece a ' + $newVersion + ' e o seu arquivo é a ' + $oldVersion + '. Vou trocar mesmo assim, o que pode ser um DOWNGRADE.') -ForegroundColor Yellow
}
if ($oldVersion) {
  $origemDaVersao = if ($versaoPeloNome) { ' (pelo nome do arquivo)' } else { '' }
  Say ('Versão instalada: ' + $oldVersion + $origemDaVersao + '  ->  nova: ' + $newVersion)
} else { Say ('Nova versão: ' + $newVersion) }

# --- 3. Baixar e conferir ---------------------------------------------------
$oldDir = Split-Path -Parent $OldFile
$inPlace = Test-CanWrite $oldDir
$destDir = if ($inPlace) { $oldDir } else { Join-Path $env:USERPROFILE 'Downloads' }
if (-not $inPlace) {
  Say ('A pasta ' + $oldDir + ' não aceita arquivos novos. O Axon novo ficará em ' + $destDir + ' e o antigo não será apagado.')
  New-Item -ItemType Directory -Force -Path $destDir | Out-Null
}
if (-not (Test-NotReparsePoint $destDir) -or -not (Test-NotReparsePoint $OldFile)) {
  Stop-Script 'A pasta ou o arquivo alvo é um link simbólico/reparse point. Por segurança, a atualização foi abortada.'
}
$staged = Join-Path $destDir $newName
$stagedIsTemp = $false
if ($inPlace -and ($staged -ieq $OldFile)) {
  # Quando o arquivo antigo já tem o mesmo nome da versão nova (ex.: -Force na
  # mesma versão), usar caminho temporário único evita sobrescrever $OldFile
  # antes da confirmação e evita colisão na troca atômica.
  $staged = Join-Path $destDir ('.axon-staged-' + [Guid]::NewGuid().ToString('N') + '.exe')
  $stagedIsTemp = $true
}
if (-not (Test-NotReparsePoint $staged)) {
  Stop-Script 'O arquivo de destino é um link simbólico/reparse point. Por segurança, a atualização foi abortada.'
}
$part = Join-Path $destDir ('.axon-dl-' + [Guid]::NewGuid().ToString('N') + '.part')

function Get-FileSha512([string]$file) {
  $sha = [Security.Cryptography.SHA512]::Create()
  $stream = [IO.File]::OpenRead($file)
  try { return [Convert]::ToBase64String($sha.ComputeHash($stream)) } finally { $stream.Dispose(); $sha.Dispose() }
}

$have = (Test-Path -LiteralPath $staged -PathType Leaf) -and ((Get-Item -LiteralPath $staged).Length -eq $newSize) -and ((Get-FileSha512 $staged) -eq $newSha)
if ($have) {
  Say 'O arquivo novo já está baixado e confere.'
} else {
  Say ('Baixando ' + $newName + ' (' + [math]::Round($newSize / 1MB, 1) + ' MB)...')
  try {
    # Nem um byte além do tamanho que o servidor informou no latest-portable.yml.
    [void](Baixa-Seguro ($feedBase + $newName) $newSize $part)
  } catch {
    Remove-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue
    Stop-Script ('Falha no download: ' + $_.Exception.Message)
  }
  if ((Get-Item -LiteralPath $part).Length -ne $newSize) {
    Remove-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue
    Stop-Script 'O arquivo baixado tem tamanho diferente do que o servidor informa.'
  }
  if ((Get-FileSha512 $part) -ne $newSha) {
    Remove-Item -LiteralPath $part -Force -ErrorAction SilentlyContinue
    Stop-Script 'O arquivo baixado não confere com o sha512 do servidor. Ele foi descartado.'
  }
  Move-Item -LiteralPath $part -Destination $staged -Force
  Say 'Download conferido (tamanho e sha512).'
}

# --- 4. Fechar o Axon antigo -------------------------------------------------
$mine = @($running | Where-Object { $_.LauncherPath -ieq $OldFile })
if ($mine.Count -gt 0) {
  if (-not (Confirm-Step 'O Axon precisa ser fechado para a troca. Suas conversas e configurações não são afetadas. Fechar agora?')) {
    Say ('Cancelado. O arquivo novo ficou em ' + $staged + ' e o antigo não foi tocado.')
    exit 0
  }
  # Só os processos DESTE arquivo: o próprio launcher e tudo que descende dele
  # (o Axon.exe e os processos de tela e de rede dele). Um Axon portátil de
  # outra pasta, que também roda de %TEMP%\nsXXXX.tmp\app\Axon.exe, não é
  # tocado. Fecha da folha para a raiz.
  $tabela = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)
  foreach ($item in ($mine | Select-Object -ExpandProperty LauncherPid -Unique)) {
    $raiz = $tabela | Where-Object { $_.ProcessId -eq $item } | Select-Object -First 1
    $ordem = New-Object System.Collections.Generic.List[int]
    $fila = New-Object System.Collections.Generic.Queue[object]
    if ($raiz) { $fila.Enqueue($raiz) }
    while ($fila.Count -gt 0) {
      $pai = $fila.Dequeue()
      foreach ($p in $tabela) {
        # O pid de um pai que já morreu pode ser reaproveitado: um filho de
        # verdade nunca nasceu antes do pai.
        if ($p.ParentProcessId -eq $pai.ProcessId -and $p.ProcessId -ne $pai.ProcessId -and
            $p.CreationDate -and $pai.CreationDate -and $p.CreationDate -ge $pai.CreationDate -and
            -not $ordem.Contains([int]$p.ProcessId)) {
          $ordem.Add([int]$p.ProcessId)
          $fila.Enqueue($p)
        }
      }
    }
    for ($i = $ordem.Count - 1; $i -ge 0; $i--) { Stop-Process -Id $ordem[$i] -Force -ErrorAction SilentlyContinue }
    $launcher = Get-Process -Id $item -ErrorAction SilentlyContinue
    if ($launcher) { [void]$launcher.WaitForExit(15000) }
    if (Get-Process -Id $item -ErrorAction SilentlyContinue) { Stop-Process -Id $item -Force -ErrorAction SilentlyContinue }
  }
  Start-Sleep -Milliseconds 800
}

# --- 5. Trocar ---------------------------------------------------------------
# O arquivo foi conferido ao baixar, mas ficou numa pasta que outros programas
# (ou pessoas, num pendrive ou pasta compartilhada) podem alterar até este
# momento. Confere de novo logo antes de mexer em qualquer coisa.
function Confere-Arquivo([string]$f) {
  try { return ((Get-Item -LiteralPath $f).Length -eq $newSize) -and ((Get-FileSha512 $f) -ceq $newSha) } catch { return $false }
}
if (-not (Confere-Arquivo $staged)) {
  Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue
  Stop-Script 'O arquivo novo mudou no disco depois de conferido. Ele foi descartado e nada foi trocado. Rode de novo.'
}
$launch = $null
if ($inPlace) {
  $backup = $OldFile + '.old'
  if (-not (Test-NotReparsePoint $backup)) {
    Stop-Script 'O arquivo de backup (.old) é um link simbólico/reparse point. Atualização abortada.'
  }
  $done = $false
  for ($i = 0; $i -lt 40 -and -not $done; $i++) {
    try {
      if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Force }
      $hadOld = Test-Path -LiteralPath $OldFile
      if ($hadOld) { Move-Item -LiteralPath $OldFile -Destination $backup -Force }
      try {
        Move-Item -LiteralPath $staged -Destination $OldFile -Force
        $done = $true
      } catch {
        if ($hadOld) { Move-Item -LiteralPath $backup -Destination $OldFile -Force }
        throw
      }
    } catch {
      Start-Sleep -Milliseconds 500
    }
  }
  if ($done -and (-not (Test-NotReparsePoint $OldFile) -or -not (Confere-Arquivo $OldFile))) {
    # Mudou entre a conferência e a troca: devolve o arquivo antigo.
    Remove-Item -LiteralPath $OldFile -Force -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $backup) { Move-Item -LiteralPath $backup -Destination $OldFile -Force }
    Stop-Script 'O arquivo novo mudou enquanto era colocado no lugar. O arquivo antigo foi devolvido. Rode de novo.'
  }
  if ($done) {
    Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue
    $launch = $OldFile
    Say ('Trocado: ' + $OldFile + ' agora é a versão ' + $newVersion + '.')
  } else {
    if ($stagedIsTemp) { Remove-Item -LiteralPath $staged -Force -ErrorAction SilentlyContinue }
    # Nunca executar um arquivo não verificado após falha na troca de 20s.
    Stop-Script ('Não consegui trocar o arquivo antigo após 20s (algo o está usando). Nada foi executado e o antigo continua intacto.')
  }
} else {
  $launch = $staged
}

# --- 6. Abrir ----------------------------------------------------------------
$dataDir = Join-Path $env:APPDATA 'Axon'
if (Test-Path -LiteralPath $dataDir) { Say ('Seus dados continuam em ' + $dataDir + ' (não foram tocados).') }

if (-not $NoLaunch) {
  if (-not $launch -or -not (Test-NotReparsePoint $launch) -or -not (Confere-Arquivo $launch)) {
    Stop-Script 'O arquivo final não passou na verificação de integridade antes da execução. Nada foi aberto.'
  }
  Say 'Abrindo o Axon...'
  Start-Process -FilePath $launch -WorkingDirectory (Split-Path -Parent $launch)
}
Say ''
Say 'Pronto. A partir desta versão o Axon portátil se atualiza sozinho.'
exit 0
