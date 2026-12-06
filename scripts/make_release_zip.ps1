$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$pkg = Get-Content (Join-Path $root "package.json") -Raw | ConvertFrom-Json
$ver = $pkg.version
$outDir = Join-Path $root "temp"
if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Path $outDir | Out-Null }

$stage = Join-Path $outDir "release_stage_$ver"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage | Out-Null

$items = @(
  "main.js",
  "preload.js",
  "package.json",
  "package-lock.json",
  "Start Joko Pro.bat",
  "src",
  "scripts",
  "Effect"
)

foreach ($item in $items) {
  $srcPath = Join-Path $root $item
  if (Test-Path $srcPath) {
    Copy-Item -Path $srcPath -Destination (Join-Path $stage $item) -Recurse -Force
  }
}

$pycache = Join-Path $stage "scripts\__pycache__"
if (Test-Path $pycache) { Remove-Item $pycache -Recurse -Force }
Get-ChildItem -Path (Join-Path $stage "src\vip") -Filter "*.jar" -Recurse -ErrorAction SilentlyContinue | Remove-Item -Force

$zipPath = Join-Path $outDir "JokoPro_V$ver.zip"
if (Test-Path $zipPath) { Remove-Item $zipPath -Force }
Compress-Archive -Path (Join-Path $stage "*") -DestinationPath $zipPath -Force
Remove-Item $stage -Recurse -Force

Write-Host "Created release package: $zipPath"

