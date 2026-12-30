param(
  [string]$Tag = ""
)

$ErrorActionPreference = 'Stop'

$pkg = Get-Content -LiteralPath 'app/package.json' -Raw | ConvertFrom-Json
$tauri = Get-Content -LiteralPath 'app/src-tauri/tauri.conf.json' -Raw | ConvertFrom-Json
$cargoText = Get-Content -LiteralPath 'app/src-tauri/Cargo.toml' -Raw

if ($cargoText -notmatch '(?m)^version\s*=\s*"([^"]+)"') {
  throw 'Failed to parse version from app/src-tauri/Cargo.toml.'
}
$cargoVersion = $Matches[1]
$pkgVersion = [string]$pkg.version
$tauriVersion = [string]$tauri.version

Write-Output "package.json=$pkgVersion Cargo.toml=$cargoVersion tauri.conf.json=$tauriVersion"

if ($pkgVersion -ne $cargoVersion -or $pkgVersion -ne $tauriVersion) {
  throw "Version mismatch detected: package.json=$pkgVersion, Cargo.toml=$cargoVersion, tauri.conf.json=$tauriVersion"
}

if ($Tag) {
  $expectedTag = "v$pkgVersion"
  if ($Tag -ne $expectedTag) {
    throw "Tag mismatch detected: tag=$Tag, expected=$expectedTag"
  }
  Write-Output "Tag verified: $Tag"
}

Write-Output "Version consistency OK: $pkgVersion"
