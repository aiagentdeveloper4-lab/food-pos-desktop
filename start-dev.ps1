$ErrorActionPreference='Stop'
$project=Split-Path -Parent $MyInvocation.MyCommand.Path
$node=Join-Path $project '..\.codex-build\node24\node-v24.21.0-win-x64\node.exe'
$npm=Join-Path $project '..\.codex-build\node24\node-v24.21.0-win-x64\node_modules\npm\bin\npm-cli.js'
$env:PATH=(Split-Path $node)+';'+$env:PATH
$env:NODE_ENV='development'
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Set-Location -LiteralPath $project
& $node $npm run dev
