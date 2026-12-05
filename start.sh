#!/usr/bin/env bash
# 启动本地静态服务器并打开页面（无网络依赖）
cd "$(dirname "$0")" || exit 1
PORT=8000
python3 -m http.server "$PORT" >/dev/null 2>&1 &
SERVER_PID=$!
sleep 1
URL="http://localhost:$PORT/index.html"
if command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL" >/dev/null 2>&1
elif command -v open >/dev/null 2>&1; then open "$URL" >/dev/null 2>&1
fi
echo "已启动: $URL   （Ctrl+C 停止）"
wait $SERVER_PID
