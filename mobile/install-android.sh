#!/usr/bin/env bash
set -Eeuo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
APK="$ROOT/mobile/dist/CleanCut-offline-test.apk"
DEVICE=''
REVERSE=0
while (($#)); do
  case "$1" in
    --serial) DEVICE="${2:?请提供设备序列号}"; shift 2 ;;
    --reverse) REVERSE=1; shift ;;
    *) echo '用法：mobile/install-android.sh [--serial DEVICE] [--reverse]' >&2; exit 2 ;;
  esac
done
[[ -f "$APK" ]] || { echo '请先运行 mobile/build-android.sh。' >&2; exit 1; }
ADB=(adb)
[[ -z "$DEVICE" ]] || ADB+=(-s "$DEVICE")
"${ADB[@]}" get-state
"${ADB[@]}" install -r "$APK"
if [[ "$REVERSE" == 1 ]]; then "${ADB[@]}" reverse tcp:8001 tcp:8001; fi
"${ADB[@]}" shell am start -W -n com.cleancut.mobile/.MainActivity
"${ADB[@]}" shell pm path com.cleancut.mobile
"${ADB[@]}" shell pidof com.cleancut.mobile
echo '安装与进程启动检查通过。请开启飞行模式，继续验证录音、项目重启恢复、剪辑、试听与 WAV 导出。'
