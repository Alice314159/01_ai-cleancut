#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
[[ -x "$ROOT/backend/.venv/bin/python" ]] || { echo '请先安装 backend/.venv 及后端依赖。' >&2; exit 1; }

# 局域网里任何设备都能连到这个端口，所以要求配对码。配对码保存在 mobile/.keys（不提交），
# 重启后不变；删掉 mobile/.keys/pairing-code 即可换一个新的。
KEYS="$ROOT/mobile/.keys"
CODE_FILE="$KEYS/pairing-code"
mkdir -p "$KEYS"
chmod 700 "$KEYS"
if [[ ! -s "$CODE_FILE" ]]; then
  (umask 077; "$ROOT/backend/.venv/bin/python" -c 'import secrets, string; print("".join(secrets.choice(string.ascii_lowercase + string.digits) for _ in range(10)))' > "$CODE_FILE")
fi
export CLEANCUT_PAIRING_CODE="$(tr -d '[:space:]' < "$CODE_FILE")"

ADDRESS="$(ipconfig getifaddr en0 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}' || true)"
cd "$ROOT/backend"
echo '启动手机测试后端（局域网可访问）：端口 8001。请在受信任的本地网络使用。'
echo "手机「连接设置」里填写："
echo "  电脑地址：http://${ADDRESS:-电脑的局域网 IP}:8001"
echo "  配对码：  $CLEANCUT_PAIRING_CODE"
exec .venv/bin/python -m uvicorn app.main:app --host 0.0.0.0 --port 8001
