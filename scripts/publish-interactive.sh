#!/bin/sh
# 交互式发布到 Open VSX：提示输入令牌（不回显），再交给 publish.sh
#
# 用法：sh scripts/publish-interactive.sh
#
# 说明：令牌只在本次进程内存在，不落盘、不进 shell 历史、不回显屏幕。
# 若已在环境变量 OVSX_TOKEN 中提供，则跳过提示直接发布（便于 CI 复用）。

set -eu

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
cd "$SCRIPT_DIR/.."

# Ctrl+C 或异常退出时确保终端回显恢复，避免输入内容看不见
trap 'stty echo 2>/dev/null || true' EXIT INT TERM

if [ -z "${OVSX_TOKEN:-}" ]; then
  printf '请粘贴 Open VSX 令牌（输入不回显，粘贴后直接回车）：' >&2
  stty -echo 2>/dev/null || true
  IFS= read -r OVSX_TOKEN || OVSX_TOKEN=''
  stty echo 2>/dev/null || true
  printf '\n' >&2

  # 去掉粘贴时可能带入的首尾空白，避免 401
  OVSX_TOKEN=$(printf '%s' "$OVSX_TOKEN" | tr -d '[:space:]')

  if [ -z "$OVSX_TOKEN" ]; then
    echo "未输入令牌，已取消。" >&2
    exit 1
  fi
  export OVSX_TOKEN
fi

echo "→ 开始发布…" >&2
exec sh "$SCRIPT_DIR/publish.sh"
