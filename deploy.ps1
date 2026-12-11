# 설교 노트를 GitHub Pages 에 올립니다. 처음에는 저장소를 만들고 Pages 를 켜고, 그다음부터는 바뀐 내용만 올립니다.
$ErrorActionPreference = "Continue"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Set-Location $PSScriptRoot
$repo = "sermon-notes"

# 이 폴더가 있는 드라이브는 소유자 기록이 없어 git 이 막으므로, 이 스크립트 안에서만 허용합니다.
$env:GIT_CONFIG_COUNT = "1"
$env:GIT_CONFIG_KEY_0 = "safe.directory"
$env:GIT_CONFIG_VALUE_0 = "*"

$branch = (git rev-parse --abbrev-ref HEAD)
if ($branch -ne "main") { throw "지금 '$branch' 브랜치입니다. main 에 합친 다음 올려 주세요." }

# gh(GitHub 도구)는 저장소를 처음 만들 때만 필요합니다.
$origin = (git remote get-url origin 2>$null)
if (-not $origin) {
    gh auth status *> $null
    if ($LASTEXITCODE -ne 0) {
        Write-Host "GitHub 로그인이 필요합니다. 브라우저에서 코드를 입력해 주세요."
        gh auth login --hostname github.com --git-protocol https --web
        if ($LASTEXITCODE -ne 0) { throw "GitHub 로그인에 실패했습니다." }
    }
    gh auth setup-git | Out-Null
    $owner = (gh api user --jq .login).Trim()
} else {
    $owner = ($origin -replace '^.*github\.com[:/]', '').Split('/')[0]
}

# 바뀐 내용이 있으면 index.html 의 버전을 바꿔, 휴대폰에서 옛 파일과 새 파일이 섞이지 않게 합니다.
if (git status --porcelain) {
    $index = Join-Path $PSScriptRoot "index.html"
    $utf8 = New-Object System.Text.UTF8Encoding($false)
    $html = [System.IO.File]::ReadAllText($index, $utf8)
    $html = $html -replace 'const V = "[^"]*";', ('const V = "' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '";')
    [System.IO.File]::WriteAllText($index, $html, $utf8)
}

git add -A
git diff --cached --quiet
if ($LASTEXITCODE -ne 0) { git commit -q -m "업데이트 $(Get-Date -Format 'yyyy-MM-dd HH:mm')" }

if (-not $origin) {
    gh repo view "$owner/$repo" *> $null
    if ($LASTEXITCODE -ne 0) {
        gh repo create $repo --public --description "설교 노트 (PWA)" | Out-Null
    }
    git remote add origin "https://github.com/$owner/$repo.git"
}
git push -u origin main
if ($LASTEXITCODE -ne 0) { throw "올리기에 실패했습니다." }

if (-not $origin) {
    gh api "repos/$owner/$repo/pages" *> $null
    if ($LASTEXITCODE -ne 0) {
        gh api -X POST "repos/$owner/$repo/pages" -f "source[branch]=main" -f "source[path]=/" | Out-Null
    }
}

$url = "https://$owner.github.io/$repo/"
Write-Host ""
Write-Host "완료: $url"
Write-Host "처음 올린 경우 1~2분 뒤에 열립니다. 휴대폰 크롬에서 열고 '홈 화면에 추가'를 누르세요."
