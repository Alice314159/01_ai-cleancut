#!/usr/bin/env bash
set -uo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
mkdir -p "$ROOT/.run"
printf '安装 Qwen 声音引擎：需要联网下载依赖和模型，日志保存在 .run/qwen-install.log。\n'
"$ROOT/scripts/setup-qwen.sh" 2>&1 | tee "$ROOT/.run/qwen-install.log"
result=${PIPESTATUS[0]}
if [[ "$result" == 0 ]]; then
  printf '\n安装准备完成。请关闭旧的网页测试终端，再双击“网页测试.command”。首次生成仍需实际验证。\n'
else
  printf '\n安装未完成。请查看上方错误或 .run/qwen-install.log；不要将此状态视为已配置成功。\n'
fi
printf '\n按回车关闭窗口…'
read -r _ || true
exit "$result"
