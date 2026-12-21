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
    # The 64-bit SignTool of the newest Windows SDK. Azure's signing library is
    # 64-bit too, and a 32-bit SignTool (there is one on some PATHs) fails to
    # load it with nothing but "An unexpected internal error has occurred".
    $kits = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin'
    $found = Get-ChildItem -Path $kits -Recurse -Filter signtool.exe -ErrorAction SilentlyContinue |
        Where-Object { $_.FullName -match '\\x64\\' } |
        Sort-Object { [version](($_.FullName -split '\\') | Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' } | Select-Object -First 1) } -Descending |
        Select-Object -First 1
    if ($found) { return $found.FullName }
    $onPath = Get-Command signtool.exe -ErrorAction SilentlyContinue
    if ($onPath) { return $onPath.Source }
    throw 'signtool.exe was not found. It comes with the Windows SDK.'
}

# What an Azure signing failure most likely means, from what SignTool printed
function Get-AzureHint([string]$Text) {
    if ($Text -match '\b403\b|Forbidden') {
        return 'Azure refused (403). The app registration these secrets belong to needs the role "Artifact Signing Certificate Profile Signer" (older name: "Trusted Signing Certificate Profile Signer") on the signing account: Azure portal, the signing account, Access control (IAM), Add role assignment. A new role can take a few minutes to work. The same answer comes back when AZURE_SIGNING_ENDPOINT is not the region the account was made in, or AZURE_SIGNING_ACCOUNT or AZURE_SIGNING_PROFILE is not spelled as in the portal.'
    }
    if ($Text -match 'AADSTS7000215|AADSTS7000222|invalid_client') {
        return 'Azure did not accept AZURE_CLIENT_SECRET. It has to be the secret''s Value (not its Secret ID), and secrets run out: make a new one under the app registration, Certificates & secrets.'
    }
    if ($Text -match 'AADSTS700016|AADSTS90002|AADSTS900023|unauthorized_client') {
        return 'Azure does not know this app or tenant. AZURE_CLIENT_ID is the app registration''s "Application (client) ID" and AZURE_TENANT_ID its "Directory (tenant) ID", both on its Overview page.'
    }
    if ($Text -match '\b401\b|Unauthorized|AuthenticationFailedException|CredentialUnavailableException') {
        return 'Signing in to Azure failed. Check AZURE_CLIENT_ID, AZURE_CLIENT_SECRET and AZURE_TENANT_ID.'
    }
    if ($Text -match '\b404\b|NotFound|Not Found') {
        return 'Azure found no such signing account or certificate profile. Check AZURE_SIGNING_ACCOUNT, AZURE_SIGNING_PROFILE and that AZURE_SIGNING_ENDPOINT is the account''s region.'
    }
    if ($Text -notmatch 'Azure\.|Submitting digest|Trusted Signing|Artifact Signing') {
        return 'SignTool never got as far as Azure: its signing library did not load. That is a missing .NET 8 runtime or a 32-bit SignTool.'
    }
    return ''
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
        Write-Host "SignTool: $signtool"
        # Azure's certificates last three days, so the timestamp is what keeps
        # the signature good. Microsoft's own timestamp server is the one to use.
        # /debug makes SignTool say why when it fails. All of it is kept: the
        # build only passes on what goes to the error stream.
        $ErrorActionPreference = 'Continue'
        $said = & $signtool sign /v /debug /fd SHA256 /tr 'http://timestamp.acs.microsoft.com' /td SHA256 /d $what /dlib $env:AZURE_SIGNING_DLIB /dmdf $env:AZURE_SIGNING_METADATA $File 2>&1 | ForEach-Object { "$_" }
        $code = $LASTEXITCODE
        $ErrorActionPreference = 'Stop'
        $text = ($said -join "`n")
        # Kept for the workflow to print if the build fails
        if ($env:RUNNER_TEMP) { Add-Content -LiteralPath (Join-Path $env:RUNNER_TEMP 'signing.log') -Value "--- $File (exit code $code)`n$text`n" }
        if ($code -ne 0) {
            $hint = Get-AzureHint $text
            [Console]::Error.WriteLine("SignTool said:`n$text")
            if ($hint) { [Console]::Error.WriteLine("`nWhat this usually is: $hint") }
            throw "Azure signing failed for $File (exit code $code). $hint"
        }
        Write-Host $text
    }
    default { throw "SIGN_WITH is '$mode'. It should be pfx, azure, selftest or none." }
}
Write-Host "Signed $File ($mode)"
