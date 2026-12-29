param(
    [int]$Port = 47821,
    [string]$Token = "",
    [int]$MaxDelay = 3600,
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"

function New-HelperToken {
    $bytes = New-Object byte[] 16
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $rng.GetBytes($bytes)
    } finally {
        $rng.Dispose()
    }
    return (($bytes | ForEach-Object { $_.ToString("x2") }) -join "")
}

$stateDir = if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA "VAHShutdownHelper" } else { Join-Path $HOME ".vah-shutdown-helper" }
$tokenFile = Join-Path $stateDir "token.txt"

if (-not [string]::IsNullOrWhiteSpace($Token)) {
    $Token = $Token.Trim()
} else {
    if (-not (Test-Path $stateDir)) { New-Item -ItemType Directory -Force -Path $stateDir | Out-Null }
    if (Test-Path $tokenFile) {
        $Token = (Get-Content $tokenFile -Raw -Encoding ASCII).Trim()
    }
    if ([string]::IsNullOrWhiteSpace($Token) -or $Token.Length -lt 16) {
        $Token = New-HelperToken
        [IO.File]::WriteAllText($tokenFile, $Token, (New-Object System.Text.ASCIIEncoding))
    }
}

function Send-HelperResponse {
    param(
        [System.IO.Stream]$Stream,
        [int]$StatusCode,
        [string]$StatusText,
        [string]$Body
    )
    $bodyBytes = [Text.Encoding]::UTF8.GetBytes([string]$Body)
    $headerLines = @(
        "HTTP/1.1 $StatusCode $StatusText",
        "Content-Type: application/json; charset=utf-8",
        "Content-Length: $($bodyBytes.Length)",
        "Access-Control-Allow-Origin: *",
        "Access-Control-Allow-Headers: Content-Type",
        "Access-Control-Allow-Methods: POST, OPTIONS",
        "Cache-Control: no-store",
        "Connection: close"
    ) -join "`r`n"
    $headBytes = [Text.Encoding]::ASCII.GetBytes($headerLines + "`r`n`r`n")
    $Stream.Write($headBytes, 0, $headBytes.Length)
    if ($bodyBytes.Length -gt 0) { $Stream.Write($bodyBytes, 0, $bodyBytes.Length) }
    $Stream.Flush()
}

function Test-HelperToken {
    param([string]$Provided)
    return [string]::Equals([string]$Provided, $Token, [System.StringComparison]::Ordinal)
}

$isWindows = ($env:OS -eq "Windows_NT")

Write-Host "=============================================="
Write-Host " VAH Shutdown Helper"
Write-Host "=============================================="
Write-Host " Token:      $Token"
Write-Host " Token file: $tokenFile"
Write-Host " Listening:  http://127.0.0.1:$Port"
Write-Host " Mode:       $(if ($DryRun) { 'DRY RUN (no real shutdown)' } else { 'LIVE' })"
Write-Host ""
Write-Host " Copy the Token into the userscript setting:"
Write-Host " Settings -> Advanced -> Shutdown helper token"
Write-Host " Keep this window open while auto shutdown is enabled."
Write-Host " Press Ctrl+C to stop the helper."
Write-Host ""

$listener = $null
try {
    $listener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $Port)
    $listener.Start()
} catch {
    Write-Host "ERROR: Could not listen on 127.0.0.1:$Port - $($_.Exception.Message)"
    exit 1
}

try {
    while ($true) {
        $client = $listener.AcceptTcpClient()
        try {
            $stream = $client.GetStream()
            $stream.ReadTimeout = 5000
            $stream.WriteTimeout = 5000
            $reader = New-Object System.IO.StreamReader($stream, [Text.Encoding]::ASCII, $false, 4096, $true)

            $requestLine = $reader.ReadLine()
            if ([string]::IsNullOrWhiteSpace($requestLine)) { continue }
            $requestParts = $requestLine.Split(" ")
            $method = $requestParts[0].ToUpperInvariant()
            $path = if ($requestParts.Length -gt 1) { $requestParts[1].Split("?")[0] } else { "/" }

            $headers = @{}
            while ($true) {
                $line = $reader.ReadLine()
                if ($null -eq $line -or $line -eq "") { break }
                $colon = $line.IndexOf(":")
                if ($colon -gt 0) {
                    $name = $line.Substring(0, $colon).Trim().ToLowerInvariant()
                    $value = $line.Substring($colon + 1).Trim()
                    $headers[$name] = $value
                }
            }

            $contentLength = 0
            if ($headers.ContainsKey("content-length")) {
                [void][int]::TryParse($headers["content-length"], [ref]$contentLength)
            }
            if ($contentLength -lt 0 -or $contentLength -gt 4096) {
                Send-HelperResponse -Stream $stream -StatusCode 413 -StatusText "Payload Too Large" -Body (@{ ok = $false; error = "Payload too large" } | ConvertTo-Json -Compress)
                continue
            }

            $body = ""
            if ($contentLength -gt 0) {
                $buffer = New-Object char[] $contentLength
                $read = 0
                while ($read -lt $contentLength) {
                    $n = $reader.Read($buffer, $read, $contentLength - $read)
                    if ($n -le 0) { break }
                    $read += $n
                }
                if ($read -gt 0) { $body = -join $buffer[0..($read - 1)] }
            }

            if ($method -eq "OPTIONS") {
                Send-HelperResponse -Stream $stream -StatusCode 204 -StatusText "No Content" -Body ""
                continue
            }
            if ($method -ne "POST") {
                Send-HelperResponse -Stream $stream -StatusCode 405 -StatusText "Method Not Allowed" -Body (@{ ok = $false; error = "Method not allowed" } | ConvertTo-Json -Compress)
                continue
            }

            $payload = $null
            try {
                if (-not [string]::IsNullOrWhiteSpace($body)) {
                    $payload = $body | ConvertFrom-Json
                }
            } catch {
                Send-HelperResponse -Stream $stream -StatusCode 400 -StatusText "Bad Request" -Body (@{ ok = $false; error = "Invalid JSON body" } | ConvertTo-Json -Compress)
                continue
            }
            $providedToken = if ($payload -and $payload.PSObject.Properties.Name -contains "token") { [string]$payload.token } else { "" }

            if ($path -eq "/ping") {
                if (-not (Test-HelperToken $providedToken)) {
                    Send-HelperResponse -Stream $stream -StatusCode 401 -StatusText "Unauthorized" -Body (@{ ok = $false; error = "Invalid token" } | ConvertTo-Json -Compress)
                    continue
                }
                Send-HelperResponse -Stream $stream -StatusCode 200 -StatusText "OK" -Body (@{ ok = $true; dryRun = [bool]$DryRun; port = $Port } | ConvertTo-Json -Compress)
                continue
            }

            if ($path -eq "/shutdown") {
                if (-not (Test-HelperToken $providedToken)) {
                    Send-HelperResponse -Stream $stream -StatusCode 401 -StatusText "Unauthorized" -Body (@{ ok = $false; error = "Invalid token" } | ConvertTo-Json -Compress)
                    continue
                }
                $delay = 60
                if ($payload -and $payload.PSObject.Properties.Name -contains "delay") {
                    [void][int]::TryParse([string]$payload.delay, [ref]$delay)
                }
                $delay = [Math]::Max(0, [Math]::Min($MaxDelay, $delay))

                if ($DryRun) {
                    Write-Host ("[{0}] DRY RUN shutdown request accepted (delay={1}s)" -f (Get-Date -Format "HH:mm:ss"), $delay)
                    Send-HelperResponse -Stream $stream -StatusCode 200 -StatusText "OK" -Body (@{ ok = $true; dryRun = $true; delay = $delay } | ConvertTo-Json -Compress)
                    continue
                }
                if (-not $isWindows) {
                    Send-HelperResponse -Stream $stream -StatusCode 501 -StatusText "Not Implemented" -Body (@{ ok = $false; error = "Real shutdown is only supported on Windows in this helper" } | ConvertTo-Json -Compress)
                    continue
                }

                Write-Host ("[{0}] Shutdown request accepted (delay={1}s)" -f (Get-Date -Format "HH:mm:ss"), $delay)
                Send-HelperResponse -Stream $stream -StatusCode 200 -StatusText "OK" -Body (@{ ok = $true; delay = $delay } | ConvertTo-Json -Compress)
                $stream.Flush()
                Start-Sleep -Milliseconds 250
                Start-Process -FilePath "shutdown.exe" -ArgumentList @("/s", "/t", "$delay") -WindowStyle Hidden
                continue
            }

            Send-HelperResponse -Stream $stream -StatusCode 404 -StatusText "Not Found" -Body (@{ ok = $false; error = "Not found" } | ConvertTo-Json -Compress)
        } catch {
            Write-Host ("[{0}] Request error: {1}" -f (Get-Date -Format "HH:mm:ss"), $_.Exception.Message)
        } finally {
            if ($client) { $client.Close() }
        }
    }
} finally {
    if ($listener) { $listener.Stop() }
}
