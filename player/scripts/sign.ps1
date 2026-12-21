# Signs one file. Tauri calls this for the app, its uninstaller and the
# installer while it builds them (the workflow sets it as the sign command).
#
# What it signs with is chosen by SIGN_WITH:
#   pfx       a certificate file: SIGN_PFX_PATH and WINDOWS_CERTIFICATE_PASSWORD
#   azure     Azure Artifact Signing (was Trusted Signing), the way Microsoft
#             documents it for SignTool: AZURE_SIGNING_DLIB (Azure.CodeSigning.Dlib.dll)
#             and AZURE_SIGNING_METADATA (a JSON file naming the endpoint, account
#             and certificate profile), which the workflow prepares, plus the
#             AZURE_CLIENT_ID, AZURE_CLIENT_SECRET and AZURE_TENANT_ID of an app
#             registration that is allowed to sign with that profile
#   selftest  a throwaway certificate made by the workflow, to prove on a pull
#             request that signing works end to end. Never for a release.
#   none      nothing is signed

param([Parameter(Mandatory = $true)][string]$File)

$ErrorActionPreference = 'Stop'
$mode = if ($env:SIGN_WITH) { $env:SIGN_WITH } else { 'none' }
$what = 'SurfArr Player'

if ($mode -eq 'none') {
    Write-Host "Not signing $File (no signing set up)"
    exit 0
}
if (-not (Test-Path -LiteralPath $File)) { throw "Nothing to sign at $File" }

function Find-SignTool {
    $onPath = Get-Command signtool.exe -ErrorAction SilentlyContinue
    if ($onPath) { return $onPath.Source }
    $kits = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
    $found = Get-ChildItem -Path $kits -Recurse -Filter signtool.exe -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -match '\\x64\\' } |
        Sort-Object { [version](($_.FullName -split '\\') | Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' } | Select-Object -First 1) } -Descending |
        Select-Object -First 1
    if (-not $found) { throw 'signtool.exe was not found. It comes with the Windows SDK.' }
    return $found.FullName
}

switch ($mode) {
    { $_ -in 'pfx', 'selftest' } {
        if (-not $env:SIGN_PFX_PATH -or -not (Test-Path -LiteralPath $env:SIGN_PFX_PATH)) { throw 'SIGN_PFX_PATH does not point at a certificate file' }
        $signtool = Find-SignTool
        $arguments = @('sign', '/fd', 'SHA256', '/f', $env:SIGN_PFX_PATH, '/p', $env:WINDOWS_CERTIFICATE_PASSWORD, '/d', $what)
        # A timestamp keeps the signature good after the certificate runs out.
        # The throwaway test certificate doesn't need one.
        if ($mode -eq 'pfx') {
            $stamp = if ($env:SIGN_TIMESTAMP_URL) { $env:SIGN_TIMESTAMP_URL } else { 'http://timestamp.digicert.com' }
            $arguments += @('/tr', $stamp, '/td', 'SHA256')
        }
        & $signtool @arguments $File
        if ($LASTEXITCODE -ne 0) { throw "signtool could not sign $File (exit code $LASTEXITCODE)" }
    }
    'azure' {
        foreach ($name in 'AZURE_SIGNING_DLIB', 'AZURE_SIGNING_METADATA', 'AZURE_CLIENT_ID', 'AZURE_CLIENT_SECRET', 'AZURE_TENANT_ID') {
            if (-not [Environment]::GetEnvironmentVariable($name)) { throw "$name is not set" }
        }
        $signtool = Find-SignTool
        # Azure's certificates last three days, so the timestamp is what keeps
        # the signature good. Microsoft's own timestamp server is the one to use.
        & $signtool sign /v /fd SHA256 /tr 'http://timestamp.acs.microsoft.com' /td SHA256 /d $what /dlib $env:AZURE_SIGNING_DLIB /dmdf $env:AZURE_SIGNING_METADATA $File
        if ($LASTEXITCODE -ne 0) { throw "Azure signing failed for $File (exit code $LASTEXITCODE)" }
    }
    default { throw "SIGN_WITH is '$mode'. It should be pfx, azure, selftest or none." }
}
Write-Host "Signed $File ($mode)"
