#!/usr/bin/env bash
set -euo pipefail

# [source] 表不认环境变量，只能落成 config.toml。默认南阳理工稀疏索引；
# build.yml 的手动触发可用 CI_CARGO_REGISTRY 换成别的镜像或官方 sparse 索引。
registry="${CI_CARGO_REGISTRY:-sparse+https://mirror.nyist.edu.cn/crates.io-index/}"

# 默认按 job 隔离；有可写持久盘的 job 可单独指定缓存目录。
home="${CI_CARGO_CACHE:-$RUNNER_TEMP/cargo-nyist}"
mkdir -p "$home"
config=$(mktemp "$home/config.toml.XXXXXX")
cat > "$config" <<TOML
[source.crates-io]
replace-with = "mirror"

[source.mirror]
registry = "$registry"

[registries.mirror]
index = "$registry"
TOML
mv -f "$config" "$home/config.toml"
if [[ $RUNNER_OS == Windows ]]; then home=$(cygpath -am "$home"); fi
printf 'CARGO_HOME=%s\n' "$home" >> "$GITHUB_ENV"
