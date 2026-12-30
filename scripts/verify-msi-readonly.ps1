param(
  [Parameter(Mandatory = $true)]
  [string]$MsiPath,
  [Parameter(Mandatory = $true)]
  [string]$ExpectedVersion,
  [string]$ExpectedProductName = 'Muse-multiple'
)

$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $MsiPath -PathType Leaf)) {
  throw "MSI file not found: $MsiPath"
}

$resolved = (Resolve-Path -LiteralPath $MsiPath).Path
$installer = New-Object -ComObject WindowsInstaller.Installer
$db = $null
try {
  # Mode 0 = msiOpenDatabaseModeReadOnly
  $db = $installer.OpenDatabase($resolved, 0)
  $summary = $db.SummaryInformation(0)
  $template = [string]$summary.Property(7)
  if ($template -notmatch 'x64') {
    throw "Unexpected MSI Template platform: $template"
  }

  function Get-MsiProperty([string]$Name) {
    $view = $db.OpenView("SELECT Value FROM Property WHERE Property = '$Name'")
    $view.Execute()
    $rec = $view.Fetch()
    $val = if ($rec) { [string]$rec.StringData(1) } else { '' }
    $view.Close()
    return $val
  }

  $productName = Get-MsiProperty 'ProductName'
  $productVersion = Get-MsiProperty 'ProductVersion'
  if ($productName -ne $ExpectedProductName) {
    throw "ProductName mismatch: actual=$productName expected=$ExpectedProductName"
  }
  if ($productVersion -ne $ExpectedVersion) {
    throw "ProductVersion mismatch: actual=$productVersion expected=$ExpectedVersion"
  }

  $fileView = $db.OpenView('SELECT File FROM File')
  $fileView.Execute()
  $fileCount = 0
  while ($null -ne $fileView.Fetch()) {
    $fileCount += 1
  }
  $fileView.Close()
  if ($fileCount -lt 1) {
    throw 'MSI File table is empty.'
  }

  $streamView = $db.OpenView('SELECT Name FROM _Streams')
  $streamView.Execute()
  $hasCab = $false
  while ($null -ne ($streamRec = $streamView.Fetch())) {
    if ([string]$streamRec.StringData(1) -match '\.cab$') {
      $hasCab = $true
      break
    }
  }
  $streamView.Close()
  if (-not $hasCab) {
    throw 'MSI is missing embedded .cab stream.'
  }

  Write-Output "MSI_VERIFY_OK template=$template product=$productName version=$productVersion files=$fileCount cab=$hasCab"
} finally {
  if ($db) {
    [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($db)
  }
  [void][System.Runtime.InteropServices.Marshal]::ReleaseComObject($installer)
}
