#!/usr/bin/env bash
# Run from any working directory. Keep this terminal open; Ctrl+C stops both services.
set -Eeuo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# Optional local engine configuration; inherited by the backend and isolated workers.
if [[ -f "$ROOT/.env.local" ]]; then
  set -a
  source "$ROOT/.env.local"
  set +a
fi
PYTHON="$ROOT/backend/.venv/bin/python"
RUN_DIR="$ROOT/.run"
BACKEND_PID=''
FRONTEND_PID=''
WEB_MODE=0
backend_healthy() {
  curl --noproxy '*' -fsS --max-time 2 http://127.0.0.1:8001/api/health 2>/dev/null |
    "$PYTHON" -c 'import json,sys; sys.exit(json.load(sys.stdin).get("status") != "ok")' 2>/dev/null
}
frontend_healthy() {
  curl --noproxy '*' -fsS --max-time 2 http://127.0.0.1:5173/ 2>/dev/null |
    "$PYTHON" -c 'import sys; sys.exit("<title>AI CleanCut</title>" not in sys.stdin.read())' 2>/dev/null
}
port_pids() { lsof -tiTCP:"$1" -sTCP:LISTEN 2>/dev/null | sort -u || true; }
project_process() {
  local process_cwd
  process_cwd="$(lsof -a -p "$1" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p' | head -n 1)"
  [[ "$process_cwd" == "$ROOT" || "$process_cwd" == "$ROOT/"* ]]
}
open_browser() {
  if command -v open >/dev/null 2>&1; then open 'http://127.0.0.1:5173/' || true
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open 'http://127.0.0.1:5173/' >/dev/null 2>&1 || true
  fi
}

fail() { printf '错误：%s\n' "$*" >&2; exit 1; }
usage() { printf '用法：./start.sh [--check|--web]\n  默认启动前后端，Ctrl+C 停止。\n  --check 仅检查依赖与端口。\n  --web 网页测试：自动打开浏览器，启用前后端热更新。\n'; }
case "${1:-}" in
  '') ;;
  --check) ;;
  --web) WEB_MODE=1 ;;
  -h|--help) usage; exit 0 ;;
  *) usage; exit 1 ;;
esac
for command in npm node ffmpeg curl lsof; do
  command -v "$command" >/dev/null 2>&1 || fail "缺少 $command，请先安装。"
done
[[ -x "$PYTHON" ]] || fail '缺少 backend/.venv，请按 README 创建虚拟环境并安装后端依赖。'
[[ -d "$ROOT/frontend/node_modules/vite" ]] || fail '前端依赖未安装，请在 frontend 目录执行 npm ci。'
"$PYTHON" -c 'import uvicorn, fastapi, sqlalchemy, numpy, multipart' || fail '后端依赖不完整，请在 backend 虚拟环境安装 requirements.txt。'
backend_ok=0; frontend_ok=0
backend_healthy && backend_ok=1
frontend_healthy && frontend_ok=1
if [[ "$backend_ok" == 1 && "$frontend_ok" == 1 ]]; then
  if [[ "${1:-}" == '--check' ]]; then
    printf '前后端服务正常运行。\n'
  else
    printf 'CleanCut 前后端服务正常运行，正在打开网页。\n'
    open_browser
  fi
  exit 0
fi
if [[ "${1:-}" == '--check' ]]; then
  printf '前后端状态：后端 %s，前端 %s。\n' "$([[ "$backend_ok" == 1 ]] && printf 正常 || printf 未运行)" "$([[ "$frontend_ok" == 1 ]] && printf 正常 || printf 未运行)"
  exit 1
fi

mkdir -p "$RUN_DIR"
backend_pids="$(port_pids 8001)"
frontend_pids="$(port_pids 5173)"
lock_owner=''
if [[ -f "$RUN_DIR/launcher.lock/pid" ]]; then lock_owner="$(cat "$RUN_DIR/launcher.lock/pid")"; fi
lock_owner_active=0
if [[ "$lock_owner" =~ ^[0-9]+$ ]] && kill -0 "$lock_owner" 2>/dev/null; then
  owner_command="$(ps -p "$lock_owner" -o command= 2>/dev/null || true)"
  [[ "$owner_command" == *"$ROOT/start.sh"* ]] && lock_owner_active=1
fi

# A leftover empty lock with no listeners and no live launcher is safe to clear.
if [[ -d "$RUN_DIR/launcher.lock" && -z "$backend_pids$frontend_pids" && "$lock_owner_active" == 0 ]]; then
  rm -f "$RUN_DIR/launcher.lock/pid"
  rmdir "$RUN_DIR/launcher.lock" 2>/dev/null || fail '启动锁目录不是空目录，无法自动清理。'
  printf '已清理上次异常退出遗留的启动锁。\n'
fi

if [[ -n "$backend_pids$frontend_pids" || "$lock_owner_active" == 1 ]]; then
  printf '检测到服务未全部正常：后端 %s，前端 %s。\n' "$([[ "$backend_ok" == 1 ]] && printf 正常 || printf 未运行)" "$([[ "$frontend_ok" == 1 ]] && printf 正常 || printf 未运行)"
  read -r -p '是否停止本项目旧服务并重新启动？[y/N] ' restart_answer
  [[ "$restart_answer" == [yY] || "$restart_answer" == [yY][eE][sS] ]] || fail '已取消重启；现有进程保持不变。'

  for port in 8001 5173; do
    for pid in $(port_pids "$port"); do
      project_process "$pid" || fail "端口 $port 由非本项目进程（PID $pid）占用；为避免关闭其他程序，已停止重启。"
    done
  done
  if [[ "$lock_owner_active" == 1 ]]; then
    kill -TERM "$lock_owner" 2>/dev/null || true
    for _ in {1..10}; do
      [[ -d "$RUN_DIR/launcher.lock" ]] || break
      sleep 1
    done
  fi
  for port in 8001 5173; do
    for pid in $(port_pids "$port"); do
      kill -TERM "$pid" 2>/dev/null || true
    done
  done
  for _ in {1..10}; do
    [[ -z "$(port_pids 8001)$(port_pids 5173)" ]] && break
    sleep 1
  done
  [[ -z "$(port_pids 8001)$(port_pids 5173)" ]] || fail '旧服务未能正常停止，请在旧终端按 Ctrl+C 后再启动。'
  if [[ -d "$RUN_DIR/launcher.lock" ]]; then
    rmdir "$RUN_DIR/launcher.lock" 2>/dev/null || fail '旧启动锁仍被占用，请稍后重试。'
  fi
fi

for port in 8001 5173; do
  pids="$(port_pids "$port")"
  if [[ -n "$pids" ]]; then
    lsof -nP -iTCP:"$port" -sTCP:LISTEN >&2
    fail "端口 $port 仍被占用。"
  fi
done
printf '服务检查通过，准备启动。\n'
mkdir -p "$RUN_DIR"
# A directory lock prevents two launchers racing before the ports have been bound.
mkdir "$RUN_DIR/launcher.lock" 2>/dev/null || fail '启动锁仍被占用，请确认旧服务已停止后重试。'
printf '%s\n' "$$" >"$RUN_DIR/launcher.lock/pid"
cleanup() {
  trap - EXIT INT TERM
  for pid in "$BACKEND_PID" "$FRONTEND_PID"; do
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      kill -TERM "$pid" 2>/dev/null || true
    fi
  done
  for pid in "$BACKEND_PID" "$FRONTEND_PID"; do
    [[ -z "$pid" ]] || wait "$pid" 2>/dev/null || true
  done
  rm -f "$RUN_DIR/launcher.lock/pid"
  rmdir "$RUN_DIR/launcher.lock" 2>/dev/null || true
  printf '\n前后端已停止。\n'
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
(
  cd "$ROOT/backend"
  if [[ "$WEB_MODE" == 1 ]]; then
    exec "$PYTHON" -m uvicorn app.main:app --host 127.0.0.1 --port 8001 --reload --reload-dir app --reload-dir scripts
  else
    exec "$PYTHON" -m uvicorn app.main:app --host 127.0.0.1 --port 8001
  fi
) >"$RUN_DIR/backend.log" 2>&1 &
BACKEND_PID=$!
(
  cd "$ROOT/frontend"
  # Start Vite directly so this PID is the server, not an npm wrapper.
  exec node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5173 --strictPort
) >"$RUN_DIR/frontend.log" 2>&1 &
FRONTEND_PID=$!
printf '正在启动，日志：%s\n' "$RUN_DIR"
ready=0
for ((attempt=0; attempt<60; attempt++)); do
  if ! kill -0 "$BACKEND_PID" 2>/dev/null || ! kill -0 "$FRONTEND_PID" 2>/dev/null; then
    tail -n 20 "$RUN_DIR/backend.log" "$RUN_DIR/frontend.log" >&2
    fail '服务启动失败，请查看上面的日志。'
  fi
  if curl --noproxy '*' -fsS --max-time 1 http://127.0.0.1:8001/api/health >/dev/null 2>&1 &&
     curl --noproxy '*' -fsS --max-time 1 http://127.0.0.1:5173/ >/dev/null 2>&1; then
    ready=1
    break
  fi
  sleep 1
done
[[ "$ready" == 1 ]] || fail '服务在 60 次检查后仍未就绪，请查看 .run 下的日志。'
printf '\nAI CleanCut 已启动：http://127.0.0.1:5173/\n保持此终端打开；按 Ctrl+C 同时停止前后端。\n'
if [[ "$WEB_MODE" == 1 ]]; then
  printf "网页测试模式：前端修改自动更新，后端 Python 修改自动重启；测试中请勿修改正在处理任务的后端代码。\n"
  open_browser
fi
while kill -0 "$BACKEND_PID" 2>/dev/null && kill -0 "$FRONTEND_PID" 2>/dev/null; do
  sleep 1
done
fail '有一个服务退出，正在停止另一服务。请查看 .run 下的日志。'
