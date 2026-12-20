#!/usr/bin/env bash
# check.sh — 三场景共用的零 token gate:判 WIP 与辅助活(gh / yz / git,不跑 LLM)
# 用法: check.sh [项目KEY] [仓库目录]   默认 $YZ_PROJECT(缺 MIANYANG)与当前目录
# 输出(逐行,机器可读):
#   WIP  <n>/<limit>
#   DO   <kind> <detail>     — 值得派活/自查接手
#   REMIND <kind> <detail>   — 只提醒,不代做
#   INFO <kind> <detail>     — 仅供参考
#   VERDICT <DO|PULL|IDLE>   — 有辅助活→DO;没有且 WIP 未满→PULL;否则 IDLE
set -u
PROJECT="${1:-${YZ_PROJECT:-MIANYANG}}"
REPO="${2:-$PWD}"
cd "$REPO" || exit 9
LIMIT="${WIP_LIMIT:-2}"

# WIP:项目里 In Progress 的票数(yz CLI;失败按 0 处理并提示)
WIP=0
YZOUT=$(yz.cmd items list "$PROJECT" --json 2>/dev/null) && \
WIP=$(printf '%s' "$YZOUT" | node -e "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{try{console.log(JSON.parse(d).filter(i=>i.status==='In Progress').length)}catch{console.log(0)}})")
echo "WIP $WIP/$LIMIT"

has_aux=0
# ci-red:默认分支最新一次 run 失败
BRANCH=$(git symbolic-ref --short HEAD 2>/dev/null)
if command -v gh >/dev/null && [ -n "$BRANCH" ]; then
  C=$(gh run list --branch "$BRANCH" --limit 1 --json conclusion --jq '.[0].conclusion' 2>/dev/null)
  [ "$C" = "failure" ] && { echo "DO ci-red branch=$BRANCH"; has_aux=1; }
  N=$(gh pr list --limit 10 --json number --jq 'length' 2>/dev/null)
  [ -n "$N" ] && [ "$N" != "0" ] && echo "INFO pr-open count=$N"
fi
# unpushed:本地领先 upstream
if git rev-parse --abbrev-ref '@{u}' >/dev/null 2>&1; then
  AHEAD=$(git rev-list --count '@{u}..HEAD')
  [ "$AHEAD" -gt 0 ] && { echo "DO unpushed commits=$AHEAD"; has_aux=1; }
fi
# dirty:未提交改动(可能属于别的会话,只提醒)
[ -n "$(git status --porcelain 2>/dev/null)" ] && echo "REMIND dirty repo=$(pwd)"

if [ "$has_aux" = 1 ]; then
  echo "VERDICT DO"
elif [ "$WIP" -lt "$LIMIT" ] && printf '%s' "$YZOUT" 2>/dev/null | grep -q '"status":"To Do"'; then
  echo "VERDICT PULL"
else
  echo "VERDICT IDLE"
fi
