param(
  [ValidateSet('Backup','Restore')][string]$Step,
  [string]$TargetHost
)
$ErrorActionPreference = 'Stop'
$toolsRoot = Join-Path ([IO.Path]::GetTempPath()) 'komod-postgresql-18.7'
$pgDump = Get-ChildItem -LiteralPath $toolsRoot -Recurse -File -Filter pg_dump.exe | Select-Object -First 1
if (-not $pgDump) { throw 'PostgreSQL tools are not ready.' }
$pgRestore = Join-Path $pgDump.DirectoryName 'pg_restore.exe'
$psql = Join-Path $pgDump.DirectoryName 'psql.exe'
$backupRoot = Join-Path $env:LOCALAPPDATA 'KomodBackups'
$targetRef = 'sqvlgorvktnfhsoopcyw'
$sourceLine = @(Get-Content -LiteralPath 'backend/.env.local' | Where-Object { $_ -match '^\s*DATABASE_URL\s*=' })
if ($sourceLine.Count -ne 1) { throw 'Expected one source database setting.' }
$sourceUri = [uri](($sourceLine[0] -split '=',2)[1].Trim().Trim('"').Trim("'"))
$sourceUser, $encodedPassword = $sourceUri.UserInfo -split ':',2
if ($sourceUri.Host -ne 'aws-0-us-west-2.pooler.supabase.com' -or $sourceUri.Port -ne 5432 -or
    $sourceUri.AbsolutePath -ne '/postgres' -or $sourceUser -notmatch '^postgres\.[a-z0-9]+$' -or
    $sourceUser -eq "postgres.$targetRef" -or -not $encodedPassword) {
    throw 'Source does not match the existing Oregon Supabase connection.'
}
$env:PGSSLMODE = 'verify-full'
$env:PGSSLROOTCERT = Join-Path ([IO.Path]::GetTempPath()) 'komod-windows-trusted-roots.pem'
$env:PGCONNECT_TIMEOUT = '15'
$sourceConnection = @('-h',$sourceUri.Host,'-p','5432','-U',$sourceUser,'-d','postgres')
$verificationSql = @'
BEGIN READ ONLY;
SELECT 'alembic|' || version_num FROM public.alembic_version;
SELECT format('SELECT %L || count(*) FROM %I.%I;', 'table|' || tablename || '|', schemaname, tablename)
FROM pg_catalog.pg_tables WHERE schemaname = 'public' ORDER BY tablename
\gexec
SELECT 'sequence|' || sequencename || '|' || coalesce(last_value::text, 'unused')
FROM pg_catalog.pg_sequences WHERE schemaname = 'public' ORDER BY sequencename;
COMMIT;
'@

if ($Step -eq 'Backup') {
    $env:PGPASSWORD = [uri]::UnescapeDataString($encodedPassword)
    $versionSql = "BEGIN READ ONLY; SELECT current_setting('server_version'); COMMIT;"
    & $psql -X -w -At -q -v ON_ERROR_STOP=1 @sourceConnection -c $versionSql
    if ($LASTEXITCODE -ne 0) { throw 'Could not verify the Oregon source connection.' }
    New-Item -ItemType Directory -Force -Path $backupRoot | Out-Null
    $runFolder = Join-Path $backupRoot ('eu-migration-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
    New-Item -ItemType Directory -Path $runFolder | Out-Null
    $dumpFile = Join-Path $runFolder 'komod-public.dump'
    & $pgDump.FullName -w @sourceConnection --schema public --format custom --lock-wait-timeout=5s --file $dumpFile
    if ($LASTEXITCODE -ne 0) { throw 'Source backup failed.' }
    $toc = & $pgRestore --list $dumpFile
    if ($LASTEXITCODE -ne 0 -or -not ($toc -match 'TABLE DATA public alembic_version ')) {
        throw 'The backup archive does not contain the expected Komod schema.'
    }
    $restoreEntries = @($toc | Where-Object { $_ -notmatch '^\d+;\s+\d+\s+\d+\s+SCHEMA\s+-\s+public(?:\s|$)' })
    [IO.File]::WriteAllLines((Join-Path $runFolder 'restore-list.txt'), [string[]]$restoreEntries)
    $sourceInventory = @($verificationSql | & $psql -X -w -At -q -v ON_ERROR_STOP=1 @sourceConnection -f -)
    if ($LASTEXITCODE -ne 0) { throw 'Backup succeeded. Could not read the source verification totals.' }
    [IO.File]::WriteAllLines((Join-Path $runFolder 'source-inventory.txt'), [string[]]$sourceInventory)
    $dumpHash = (Get-FileHash -LiteralPath $dumpFile).Hash
    Set-Content -LiteralPath (Join-Path $runFolder 'sha256.txt') -Value $dumpHash
    Set-Content -LiteralPath (Join-Path $backupRoot 'komod-eu-last-backup.txt') -Value $runFolder
    Get-Item -LiteralPath $dumpFile | Select-Object FullName,Length
    Write-Output "Verified archive contains $(@($toc -match ' TABLE DATA public ').Count) table data entries."
    exit
}

if ($TargetHost -notmatch '^aws-\d+-eu-central-1\.pooler\.supabase\.com$') {
    throw 'Restore requires the dashboard-confirmed Frankfurt Session pooler host.'
}
$targetConnection = @('-d', "host=$TargetHost port=5432 user=postgres.$targetRef dbname=postgres keepalives=1 keepalives_idle=20 keepalives_interval=5 keepalives_count=5")
$securePath = Join-Path ([IO.Path]::GetTempPath()) 'komod-target-pg.dpapi'
$securePassword = ConvertTo-SecureString -String (Get-Content -LiteralPath $securePath -Raw).Trim()
$env:PGPASSWORD = [Net.NetworkCredential]::new('', $securePassword).Password
$runFolder = (Get-Content -LiteralPath (Join-Path $backupRoot 'komod-eu-last-backup.txt') -Raw).Trim()
$dumpFile = Join-Path $runFolder 'komod-public.dump'
if ((Get-FileHash -LiteralPath $dumpFile).Hash -ne (Get-Content -LiteralPath (Join-Path $runFolder 'sha256.txt') -Raw).Trim()) {
    throw 'Backup checksum did not match.'
}
$checkEmpty = "BEGIN READ ONLY; SELECT count(*) FROM pg_catalog.pg_tables WHERE schemaname = 'public'; COMMIT;"
$targetCount = & $psql -X -w -At -q -v ON_ERROR_STOP=1 @targetConnection -c $checkEmpty
if ($LASTEXITCODE -ne 0 -or ([string]$targetCount).Trim() -ne '0') {
    throw 'Destination is unreachable or its public schema is not empty.'
}
& $pgRestore -w @targetConnection --single-transaction --no-owner --use-list (Join-Path $runFolder 'restore-list.txt') $dumpFile
if ($LASTEXITCODE -ne 0) { throw 'Restore did not complete.' }
$targetInventory = @($verificationSql | & $psql -X -w -At -q -v ON_ERROR_STOP=1 @targetConnection -f -)
if ($LASTEXITCODE -ne 0) { throw 'Restore completed. Could not read the destination verification totals.' }
[IO.File]::WriteAllLines((Join-Path $runFolder 'target-inventory.txt'), [string[]]$targetInventory)
$sourceInventory = Get-Content -LiteralPath (Join-Path $runFolder 'source-inventory.txt')
$differences = @(Compare-Object -ReferenceObject $sourceInventory -DifferenceObject $targetInventory)
Write-Output "Restored $(@($targetInventory -match '^table\|').Count) tables and verified $(@($targetInventory -match '^sequence\|').Count) sequences."
$targetInventory | Where-Object { $_ -match '^alembic\||^table\|(users|files|folders|playlists)\|' }
if ($differences.Count -gt 0) { $differences | Format-Table -AutoSize } else { Write-Output 'All recorded row counts, sequence values and Alembic revision match.' }

