# 예습 자료(.txt)를 휴대폰 설교 노트로 보냅니다. 비공개 백업 저장소의 inbox 폴더에 넣으면 앱이 열릴 때 받아 갑니다.
# 사용법: powershell -ExecutionPolicy Bypass -File send-prep.ps1 "마가복음 9장 성경공부.txt"
param([Parameter(Mandatory = $true)][string]$Path)
$ErrorActionPreference = "Continue"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$repo = "sermon-notes-backup"

$file = Get-Item -LiteralPath $Path -ErrorAction Stop
if ($file.Extension -notin ".txt", ".md") { throw "글로 된 .txt 파일만 보낼 수 있습니다." }
try {
    $text = [System.IO.File]::ReadAllText($file.FullName, (New-Object System.Text.UTF8Encoding($false, $true)))
} catch { throw "파일을 UTF-8 로 저장한 다음 다시 보내 주세요." }
foreach ($key in "제목", "본문", "종류", "날짜") {
    if ($text -notmatch "(?m)^﻿?$key\s*[:：]\s*\S") { throw "파일 맨 위에 '$key' 줄이 없습니다." }
}

$env:GIT_CONFIG_COUNT = "1"
$env:GIT_CONFIG_KEY_0 = "safe.directory"
$env:GIT_CONFIG_VALUE_0 = "*"
$origin = (git -C $PSScriptRoot remote get-url origin)
$owner = ($origin -replace '^.*github\.com[:/]', '').Split('/')[0]

$work = Join-Path ([System.IO.Path]::GetTempPath()) ("prep-" + [guid]::NewGuid().ToString("N"))
try {
    git clone -q --depth 1 "https://github.com/$owner/$repo.git" $work
    if ($LASTEXITCODE -ne 0) { throw "백업 저장소를 열지 못했습니다." }
    New-Item -ItemType Directory -Force (Join-Path $work "inbox") | Out-Null
    [System.IO.File]::WriteAllText((Join-Path $work "inbox\$($file.Name)"), $text, (New-Object System.Text.UTF8Encoding($false)))
    git -C $work -c core.autocrlf=false add inbox
    git -C $work diff --cached --quiet
    if ($LASTEXITCODE -eq 0) { Write-Host "이미 보낸 자료입니다. 휴대폰에서 설교 노트를 열면 받습니다."; return }
    git -C $work commit -q -m "예습 자료 보냄"
    git -C $work push -q origin HEAD
    if ($LASTEXITCODE -ne 0) { throw "보내지 못했습니다. 다시 실행해 주세요." }
    Write-Host "보냈습니다: $($file.Name)"
    Write-Host "휴대폰에서 설교 노트를 열면 자료가 들어옵니다."
} finally {
    if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
}
