$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..\..')
function Invoke-TraderBuildStep {
    param([string]$Executable, [string[]]$Arguments)
    & $Executable @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Executable failed with exit code $LASTEXITCODE" }
}
Invoke-TraderBuildStep 'py' @('-3.12','-m','venv','.venv')
$Python = (Resolve-Path '.venv\Scripts\python.exe').Path
Invoke-TraderBuildStep $Python @('-m','pip','install','--require-hashes','-r','core\requirements.lock')
Push-Location desktop
try {
    Invoke-TraderBuildStep 'npm.cmd' @('ci','--no-audit','--no-fund')
    Invoke-TraderBuildStep 'npm.cmd' @('run','tauri','icon','mark.svg')
} finally { Pop-Location }
Invoke-TraderBuildStep $Python @('packaging\stage.py')
Push-Location desktop
try {
    Invoke-TraderBuildStep 'npm.cmd' @('run','tauri','build','--','--bundles','nsis','--target','x86_64-pc-windows-msvc')
} finally { Pop-Location }
Invoke-TraderBuildStep $Python @('packaging\release.py')
