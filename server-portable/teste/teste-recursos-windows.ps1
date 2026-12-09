# Exercita a função real do launcher em arquivos temporários, sem tocar no WSL.
$ErrorActionPreference='Stop'
$origem=Join-Path $PSScriptRoot '..\windows\scripts\Axon.ps1'
$tokens=$null; $erros=$null
$ast=[Management.Automation.Language.Parser]::ParseFile($origem,[ref]$tokens,[ref]$erros)
if($erros.Count) { throw ($erros | Out-String) }
$f=$ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'OtimizaWsl'},$true)
Invoke-Expression $f.Extent.Text
function Distros { param([switch]$Rodando) if($Rodando){return @()}; return $script:distrosTeste }
function Get-CimInstance { param($ClassName) [pscustomobject]@{TotalPhysicalMemory=$script:ramTeste*1GB;NumberOfLogicalProcessors=$script:cpuTeste} }
function Ok { param($t) }
function Aviso { param($t) throw $t }
$perfilOriginal=$env:USERPROFILE
$temp=Join-Path ([IO.Path]::GetTempPath()) ('axon-recursos-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $temp | Out-Null
$casos=@(
 @{nome='32GB-24cpu';ram=32;cpu=24;distros=@('axon-portatil');antes='';espera=@('memory=6GB','processors=4','autoMemoryReclaim=dropCache')},
 @{nome='16GB-8cpu';ram=16;cpu=8;distros=@('axon-portatil');antes='';espera=@('memory=4GB','processors=4')},
 @{nome='8GB-4cpu';ram=8;cpu=4;distros=@('axon-portatil');antes='';espera=@('memory=3GB','processors=2')},
 @{nome='4GB-2cpu';ram=4;cpu=2;distros=@('axon-portatil');antes='';espera=@('autoMemoryReclaim=dropCache');proibe=@('memory=','processors=')},
 @{nome='limites-pessoais';ram=32;cpu=24;distros=@('axon-portatil');antes="[wsl2]`r`nmemory=12GB`r`nprocessors=8`r`nnetworkingMode=mirrored`r`n";espera=@('memory=12GB','processors=8','networkingMode=mirrored');proibe=@('memory=6GB','processors=4')},
 @{nome='multiplas-distros';ram=32;cpu=24;distros=@('axon-portatil','Ubuntu');antes='';espera=@('autoMemoryReclaim=dropCache');proibe=@('memory=','processors=')},
 @{nome='desativado';ram=32;cpu=24;distros=@('axon-portatil');antes='';conf='OTIMIZAR_WSL=nao';ausente=$true}
)
try {
 foreach($c in $casos) {
  $env:USERPROFILE=Join-Path $temp $c.nome
  New-Item -ItemType Directory -Path $env:USERPROFILE | Out-Null
  $Pacote=$env:USERPROFILE; $Distro='axon-portatil'
  $script:ramTeste=$c.ram; $script:cpuTeste=$c.cpu; $script:distrosTeste=$c.distros
  $arq=Join-Path $Pacote '.wslconfig'
  $conf='OTIMIZAR_WSL=sim'; if($c.conf){$conf=$c.conf}
  Set-Content -LiteralPath (Join-Path $Pacote 'axon.conf') -Value $conf
  if($c.antes) { [IO.File]::WriteAllText($arq,$c.antes) }
  OtimizaWsl
  if($c.ausente) { if(Test-Path $arq){throw 'Opt-out foi ignorado'} }
  else {
   $t=[IO.File]::ReadAllText($arq)
   foreach($e in $c.espera) { if(-not $t.Contains($e)){throw "$($c.nome): faltou $e"} }
   foreach($e in $c.proibe) { if($t.Contains($e)){throw "$($c.nome): apareceu $e"} }
   if($c.antes -and [IO.File]::ReadAllText("$arq.antes-axon") -cne $c.antes){throw 'Backup incorreto'}
   OtimizaWsl
   if([IO.File]::ReadAllText($arq) -cne $t){throw 'Segunda execucao mudou o arquivo'}
   $ini=[IO.File]::ReadAllLines($arq); $sec=''
   foreach($l in $ini) { if($l -match '^\[(.+)\]'){$sec=$Matches[1]}; if($l -match '^processors=' -and $sec -ne 'wsl2'){throw 'processors fora de wsl2'} }
  }
  Write-Output "PASSOU $($c.nome)"
 }
} finally { $env:USERPROFILE=$perfilOriginal }
Write-Output "7 cenarios passaram. Fixtures: $temp"