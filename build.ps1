# 首尔之夜 1979 一键打包：生成单文件 exe（Node SEA）和安装程序（Inno Setup）
# 用法（在 网页版 目录）：powershell -ExecutionPolicy Bypass -File build.ps1
# 产物：dist\首尔之夜1979-安装程序.exe，中间文件在 build\
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$utf8 = New-Object System.Text.UTF8Encoding($false)
$build = Join-Path $PSScriptRoot 'build'
New-Item -ItemType Directory -Force $build | Out-Null
New-Item -ItemType Directory -Force (Join-Path $PSScriptRoot 'dist') | Out-Null
$exe = Join-Path $build 'SeoulNight1979.exe'

function Step($n, $text) { Write-Host ''; Write-Host "[$n/7] $text" -ForegroundColor Cyan }
function Check($what) { if ($LASTEXITCODE -ne 0) { throw "$what 失败（退出码 $LASTEXITCODE）" } }

if (-not (Test-Path 'node_modules\esbuild')) {
  Step 0 '安装打包依赖（npmmirror）'
  npm install --registry=https://registry.npmmirror.com; Check 'npm install'
}

Step 1 '规则回归测试'
node engine-test.js | Select-Object -Last 1; Check '引擎测试'

Step 2 '合并服务器脚本（esbuild）'
npx esbuild server.js --bundle --platform=node --format=cjs --target=node20 --outfile=build/server.bundle.js --log-level=warning; Check 'esbuild'

Step 3 '生成单文件程序配置（内嵌 public 页面资源）'
$assets = [ordered]@{}
Get-ChildItem public -File | Sort-Object Name | ForEach-Object { $assets["public/$($_.Name)"] = "public/$($_.Name)" }
$requiredAssets = @(
  'public/index.html', 'public/style.css', 'public/app.js', 'public/dice-3d.js',
  'public/engine-data.js', 'public/engine.js', 'public/map-art.js',
  'public/map-layout.js', 'public/map-view.js', 'public/sfx.js'
)
$missingAssets = @($requiredAssets | Where-Object { -not $assets.Contains($_) })
if ($missingAssets.Count -gt 0) {
  throw ('SEA 资源清单缺少必需文件: ' + ($missingAssets -join ', '))
}
Write-Host ("  内嵌页面资源: {0} 个（{1}）" -f $assets.Count, (($assets.Keys | ForEach-Object { $_ -replace '^public/', '' }) -join ', '))
$cfg = [ordered]@{
  main = 'build/server.bundle.js'; output = 'build/sea-prep.blob'
  disableExperimentalSEAWarning = $true; useCodeCache = $false; useSnapshot = $false; assets = $assets
}
[IO.File]::WriteAllText((Join-Path $build 'sea-config.json'), ($cfg | ConvertTo-Json -Depth 4), $utf8)
node --experimental-sea-config build/sea-config.json; Check 'SEA 配置'

Step 4 '生成 exe（复制 node.exe → 换图标 → 注入程序）'
if (Test-Path $exe) { Remove-Item $exe -Force }
Copy-Item (Get-Command node).Source $exe
node_modules\rcedit\bin\rcedit-x64.exe $exe --set-icon installer/icon.ico --set-version-string ProductName "首尔之夜 1979" --set-version-string FileDescription "首尔之夜 1979 联机兵棋" --set-version-string CompanyName "首尔之夜 网页版" --set-version-string OriginalFilename "SeoulNight1979.exe" --set-file-version 1.0.0 --set-product-version 1.0.0; Check 'rcedit'
npx postject $exe NODE_SEA_BLOB build/sea-prep.blob --sentinel-fuse NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2; Check 'postject'
Write-Host ('  exe: {0}（{1:N1} MB）' -f $exe, ((Get-Item $exe).Length / 1MB))

Step 5 '切换为 GUI 子系统（启动不再弹黑色控制台窗口）'
$fs = [IO.File]::Open($exe, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite)
try {
  $br = New-Object IO.BinaryReader($fs)
  $fs.Position = 0x3C; $pe = $br.ReadInt32()          # PE 头偏移
  $fs.Position = $pe + 92                             # OptionalHeader.Subsystem，PE32/PE32+ 同为 +68（相对可选头）
  $sub = $br.ReadUInt16()
  if ($sub -eq 3) {                                   # 3 = 控制台 → 2 = GUI
    $fs.Position = $pe + 92
    (New-Object IO.BinaryWriter($fs)).Write([UInt16]2)
    Write-Host '  subsystem: console(3) -> GUI(2)'
  } else { Write-Host "  subsystem 已是 $sub，跳过" }
} finally { $fs.Close() }

Step 6 '自检：用 exe 起服务并请求页面、资源和接口'
$selfCheckData = Join-Path $build 'selfcheck-data'
if (Test-Path $selfCheckData) { Remove-Item $selfCheckData -Recurse -Force }
$p = Start-Process $exe -ArgumentList '17999', '--no-open', '--no-relay', "--data-dir=$selfCheckData" -PassThru -WindowStyle Hidden
try {
  $ok = $false
  for ($i = 0; $i -lt 40 -and -not $ok; $i++) {
    Start-Sleep -Milliseconds 250
    try { $s = Invoke-RestMethod 'http://127.0.0.1:17999/api/status' -TimeoutSec 2; $ok = $true } catch { }
  }
  if (-not $ok) { throw 'exe 自检失败：接口没响应' }
  $html = (Invoke-WebRequest 'http://127.0.0.1:17999/' -UseBasicParsing -TimeoutSec 3).Content
  if ($html -notmatch 'SeoulMapArt|map-art.js') { throw 'exe 自检失败：页面资源没有内嵌' }
  foreach ($assetKey in $assets.Keys) {
    $relPath = $assetKey -replace '^public', ''
    $resp = Invoke-WebRequest ("http://127.0.0.1:17999$relPath") -UseBasicParsing -TimeoutSec 3
    if ($resp.StatusCode -ne 200 -or $resp.RawContentLength -le 0) {
      throw "exe 自检失败：内嵌资源 $relPath 异常（状态 $($resp.StatusCode)）"
    }
  }
  Write-Host ("  自检通过：阶段 {0}，内网 {1}，已验证全部 {2} 个内嵌资源" -f $s.phase, $s.primary, $assets.Count)
} finally {
  Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 200
  if (Test-Path $selfCheckData) { Remove-Item $selfCheckData -Recurse -Force -ErrorAction SilentlyContinue }
}

Step 7 '编译安装程序（Inno Setup）'
$iscc = @("$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe", "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe", "$env:ProgramFiles\Inno Setup 6\ISCC.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $iscc) { throw '没找到 Inno Setup 6（ISCC.exe）' }
& $iscc /Qp installer\setup.iss; Check 'Inno Setup'
Get-ChildItem dist\*.exe | ForEach-Object { Write-Host ('  安装程序: {0}（{1:N1} MB）' -f $_.FullName, ($_.Length / 1MB)) -ForegroundColor Green }
