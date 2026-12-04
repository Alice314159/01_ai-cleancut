#!/usr/bin/env bash
# Opt-in setup: installs an isolated runtime and downloads model weights.
set -Eeuo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
PYTHON_BIN="${CLEANCUT_SETUP_PYTHON:-python3.12}"
ENGINE="$ROOT/.voice-engines/qwen"
command -v "$PYTHON_BIN" >/dev/null || { echo '需要 Python 3.12；可通过 CLEANCUT_SETUP_PYTHON 指定路径。' >&2; exit 1; }
"$PYTHON_BIN" - <<'PYNET'
import socket,sys
try:
    for hostname in ('pypi.org','huggingface.co'):
        socket.getaddrinfo(hostname,443)
except OSError as error:
    print('无法解析下载地址，安装尚未完成。请在 Mac 正常网络环境下重新运行；原因：'+str(error),file=sys.stderr)
    sys.exit(1)
PYNET
mkdir -p "$ENGINE"
"$PYTHON_BIN" -m venv "$ENGINE/venv"
"$ENGINE/venv/bin/python" -m pip install --retries 1 --timeout 20 qwen-tts huggingface-hub
"$ENGINE/venv/bin/python" -c 'from qwen_tts import Qwen3TTSModel; import torch; print("Qwen 依赖导入通过，开始准备模型。")'
"$ENGINE/venv/bin/python" - "$ENGINE/model" <<'PY'
import sys
from huggingface_hub import snapshot_download
snapshot_download('Qwen/Qwen3-TTS-12Hz-0.6B-Base',local_dir=sys.argv[1])
PY
# Write only this task's three keys, keeping unrelated user configuration intact.
"$ENGINE/venv/bin/python" - "$ROOT/.env.local" "$ENGINE" <<'PY'
import pathlib,shlex,sys
path=pathlib.Path(sys.argv[1]);engine=pathlib.Path(sys.argv[2])
keys={'CLEANCUT_TTS_QWEN_PYTHON':str(engine/'venv/bin/python'),'CLEANCUT_TTS_QWEN_MODEL_DIR':str(engine/'model'),'CLEANCUT_TTS_DEVICE':'cpu'}
lines=path.read_text().splitlines() if path.exists() else []
lines=[line for line in lines if not any(line.strip().startswith(key+'=') or line.strip().startswith('export '+key+'=') for key in keys)]
path.write_text('\n'.join(lines+[key+'='+shlex.quote(value) for key,value in keys.items()])+'\n')
PY
echo '依赖和模型已准备，尚需实际生成验证。停止旧服务，再双击“网页测试.command”，选择 Qwen3-TTS Base。'
