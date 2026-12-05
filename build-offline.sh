#!/bin/sh
# 重新生成离线 bundle：把 js/main.js 及其所有 ES Module 依赖 + 地图数据
# 打包成 js/app.bundle.js（IIFE 普通脚本），使 file:// 双击 index.html 可用。
#
# 用法：
#   sh build-offline.sh
#
# 依赖：esbuild（任意安装方式均可，下面会自动探测）
set -e
cd "$(dirname "$0")"

ESBUILD=""
if command -v esbuild >/dev/null 2>&1; then
    ESBUILD="esbuild"
elif [ -x ./node_modules/.bin/esbuild ]; then
    ESBUILD="./node_modules/.bin/esbuild"
elif [ -x /tmp/node_modules/.bin/esbuild ]; then
    ESBUILD="/tmp/node_modules/.bin/esbuild"
fi

if [ -z "$ESBUILD" ]; then
    echo "未找到 esbuild。请先安装：npm install esbuild  或  sudo npm install -g esbuild"
    exit 1
fi

"$ESBUILD" js/main.js \
    --bundle \
    --format=iife \
    --target=es2018 \
    --outfile=js/app.bundle.js \
    --log-level=warning

echo "已生成 js/app.bundle.js ($(wc -c < js/app.bundle.js) 字节)"
