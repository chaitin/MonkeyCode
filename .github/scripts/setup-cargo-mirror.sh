#!/usr/bin/env bash
set -euo pipefail

# 默认按 job 隔离；有可写持久盘的 job 可单独指定缓存目录。
home="${CI_CARGO_CACHE:-$RUNNER_TEMP/cargo-cernet}"
mkdir -p "$home"
config=$(mktemp "$home/config.toml.XXXXXX")
cat > "$config" <<'TOML'
[source.crates-io]
replace-with = "cernet-sparse"

[source.cernet-sparse]
registry = "sparse+https://mirrors.cernet.edu.cn/crates.io-index/"
TOML
mv -f "$config" "$home/config.toml"
if [[ $RUNNER_OS == Windows ]]; then home=$(cygpath -am "$home"); fi
printf 'CARGO_HOME=%s\n' "$home" >> "$GITHUB_ENV"
