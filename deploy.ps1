# 설교 노트를 GitHub Pages 에 올립니다. 처음에는 저장소를 만들고 Pages 를 켜고, 그다음부터는 바뀐 내용만 올립니다.
$ErrorActionPreference = "Continue"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Set-Location $PSScriptRoot
$repo = "sermon-notes"

gh auth status *> $null
if ($LASTEXITCODE -ne 0) {
    Write-Host "GitHub 로그인이 필요합니다. 브라우저에서 코드를 입력해 주세요."
    gh auth login --hostname github.com --git-protocol https --web
    if ($LASTEXITCODE -ne 0) { throw "GitHub 로그인에 실패했습니다." }
}
gh auth setup-git | Out-Null
$owner = (gh api user --jq .login).Trim()

git add -A
git diff --cached --quiet
if ($LASTEXITCODE -ne 0) { git commit -q -m "업데이트 $(Get-Date -Format 'yyyy-MM-dd HH:mm')" }

git remote get-url origin *> $null
if ($LASTEXITCODE -ne 0) {
    gh repo view "$owner/$repo" *> $null
    if ($LASTEXITCODE -ne 0) {
        gh repo create $repo --public --description "설교 노트 (PWA)" | Out-Null
    }
    git remote add origin "https://github.com/$owner/$repo.git"
}
git push -u origin main
if ($LASTEXITCODE -ne 0) { throw "올리기에 실패했습니다." }

gh api "repos/$owner/$repo/pages" *> $null
if ($LASTEXITCODE -ne 0) {
    gh api -X POST "repos/$owner/$repo/pages" -f "source[branch]=main" -f "source[path]=/" | Out-Null
}

$url = "https://$owner.github.io/$repo/"
Write-Host ""
Write-Host "완료: $url"
Write-Host "처음 올린 경우 1~2분 뒤에 열립니다. 휴대폰 크롬에서 열고 '홈 화면에 추가'를 누르세요."
