#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
[[ -x "$ROOT/backend/.venv/bin/python" ]] || { echo '请先安装 backend/.venv 及后端依赖。' >&2; exit 1; }
cd "$ROOT/backend"
echo '启动手机测试后端（局域网可访问）：端口 8001。请在受信任的本地网络使用。'
exec .venv/bin/python -m uvicorn app.main:app --host 0.0.0.0 --port 8001
