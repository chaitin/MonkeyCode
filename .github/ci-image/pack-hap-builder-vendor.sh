#!/usr/bin/env bash
# [INPUT]: 依赖 .github/ci-image/vendor.hap-builder/ 下华为原样解出的两个源目录。
# [OUTPUT]: 重打 command-line-tools.tar.gz 与 electron-runtime.tar.gz，属主与权限一次性写对。
# [POS]: ohos-hap-builder 镜像的 vendor 打包脚本；只在换 DevEco / Electron 版本时手动跑。
# [PROTOCOL]: 变更时更新此头部，然后检查 .github/workflows/guidelines.md
#
# 为什么不在 Dockerfile 里 chmod：改权限会让 overlayfs 把 13 GB 文件 copy-up 成新的一层，
# 镜像体积翻倍。权限必须在 tar 里就写对；Dockerfile 只做校验，不合格就失败。
#
# 用法（两个源目录先解到 vendor.hap-builder/ 下）：
#   .github/ci-image/pack-hap-builder-vendor.sh
#
# 权限规则：目录与已有执行位的文件保留执行位（X），所有内容对组和其他用户可读，其他用户不可写。
set -euo pipefail

cd "$(dirname "$0")"
vendor=vendor.hap-builder
owner="${RUNNER_UID:-1001}"
group="${RUNNER_GID:-1001}"
mode='u+rwX,go+rX,o-w'

for name in command-line-tools electron-runtime; do
  dir="$vendor/$name"
  if [ ! -d "$dir" ]; then
    echo "缺少源目录 $dir：先把华为的 tar 解到这里再打包" >&2
    exit 1
  fi

  # 打包前先查源目录，比事后扫 13 GB 归档快得多：要进镜像的内容必须其他用户可读
  unreadable="$(find "$dir" ! -perm -o+r -print -quit)"
  if [ -n "$unreadable" ]; then
    echo "$dir 里有其他用户读不到的条目（例如 $unreadable），权限会在打包时按 $mode 重写" >&2
  fi

  archive="$vendor/$name.tar.gz"
  echo "打包 $archive（owner=${owner}:${group}，mode=${mode}）"
  tar --owner="$owner" --group="$group" --mode="$mode" -czf "$archive" -C "$vendor" "$name"
  ls -lh "$archive"
done

echo "完成。Docker 构建时 4b 会再校验一次，权限不合格会直接失败。"
