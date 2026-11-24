#!/bin/zsh
# 从脚本所在工作树启动，不复用其他分支的开发包。
set -eu
cd -- "${0:A:h}"
exec pnpm dev
