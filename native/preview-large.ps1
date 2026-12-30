$ErrorActionPreference = 'Stop'
$exe = Join-Path $PSScriptRoot 'target\release\manji-preview.exe'
$root = Join-Path $env:LOCALAPPDATA 'ManjiLab\ten-thousand'
if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'Build the preview first: npm run bundle --prefix native' }
if (!(Test-Path -LiteralPath $root)) {
    node (Join-Path $PSScriptRoot 'bench.mjs') preview-large
    if ($LASTEXITCODE -ne 0) { throw 'Cannot create isolated sample data.' }
}
if (!(Test-Path -LiteralPath (Join-Path $root 'data\travel.db') -PathType Leaf)) { throw 'Preview data is missing.' }
$envBefore = $env:MANJI_DATA_DIR, $env:MANJI_DISABLE_UPDATE, $env:WEBVIEW2_USER_DATA_FOLDER
try {
    $env:MANJI_DATA_DIR = $root
    $env:MANJI_DISABLE_UPDATE = '1'
    $env:WEBVIEW2_USER_DATA_FOLDER = Join-Path $root 'WebView2'
    Start-Process -FilePath $exe -WorkingDirectory $root -PassThru
} finally {
    $env:MANJI_DATA_DIR, $env:MANJI_DISABLE_UPDATE, $env:WEBVIEW2_USER_DATA_FOLDER = $envBefore
}
