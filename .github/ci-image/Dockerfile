# [INPUT]: 依赖内网 portus 上的 ubuntu/node/go 基础镜像、公网 apt/rustup/pypi 源与自托管缓存；构建期安装 Linux CI 需要的编译链、Rust、zig、无头图形与打包工具。
# [OUTPUT]: 一个可执行本仓库全部 Linux CI 任务的镜像，内置 Go、Node、Temurin JDK 17、两条 Rust 工具链（1.96.0 默认 + 1.89.0）与 zig，以非 root 的 ci 用户运行并带免密 sudo。
# [POS]: self-hosted runner 的 job 级 container 基础镜像；Chrome 仍由 workflow 的 setup 动作装进 runner 工具缓存。
# [PROTOCOL]: 变更时更新此头部，然后检查 .github/workflows/guidelines.md
#
# 在 runner 同一台机器上构建：
#   docker build -t ubuntu-ci-runner:latest .github/ci-image
# Actions 启动 job 容器时会 docker pull；接入 container 前需推到 runner 可访问的 registry。

# 工具链镜像只用来取 Go 与 Node 的官方构建，不进入最终镜像。
# ARG 必须声明在第一个 FROM 之前，FROM 里才能引用；COPY --from 不支持变量展开，所以先定义成阶段。
# 三个基础镜像都走内网 portus：直连 docker.io 时 node:24 的 211 MB 层在 self-hosted runner 上
# 拉了 2600 秒仍未完成，整次构建撞 45 分钟超时被取消，镜像因此一直停在旧版本。
# portus 的 library 项目允许匿名拉取，ci-image.yml 那个只登录了 ghcr.io 的临时 DOCKER_CONFIG 也能用。
ARG GO_IMAGE=portus.in.chaitin.net/library/golang:1.27
ARG NODE_IMAGE=portus.in.chaitin.net/library/node:24
FROM ${GO_IMAGE} AS go-dist
FROM ${NODE_IMAGE} AS node-dist

FROM portus.in.chaitin.net/library/ubuntu:24.04

ARG DEBIAN_FRONTEND=noninteractive
# 与宿主 runner 用户保持一致，容器才能读写挂载进来的 workspace 与工具缓存。
ARG RUNNER_UID=1001
ARG RUNNER_GID=1001

ENV LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    TZ=UTC \
    RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/go/bin:/usr/local/cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

# 基础与编译链：Go 的 race 构建和 node-pty、sharp 等原生模块都要 gcc/g++/make/python3。
# sudo 供 desktop 的 Chrome/Electron 沙箱授权（sudo -n chown/chmod）使用。
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl wget git gnupg openssh-client \
      unzip zip xz-utils tar bzip2 jq rsync file sudo \
      build-essential gcc g++ make cmake pkg-config \
      python3 python3-dev python3-venv python3-setuptools \
 && rm -rf /var/lib/apt/lists/*

# Electron 与 Chrome 的运行库，无头运行所需的 xvfb 与中英文渲染字体。
# 包名按 Ubuntu 24.04 的 t64 过渡命名。
RUN apt-get update && apt-get install -y --no-install-recommends \
      libnss3 libnspr4 libexpat1 libuuid1 libvulkan1 \
      libatk1.0-0t64 libatk-bridge2.0-0t64 libatspi2.0-0t64 \
      libcups2t64 libdrm2 libgbm1 libgtk-3-0t64 libasound2t64 \
      libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libxkbcommon0 \
      libpango-1.0-0 libcairo2 libx11-xcb1 libxcb-dri3-0 \
      libxss1 libxtst6 libxshmfence1 \
      xvfb xauth dbus-x11 \
      fonts-liberation fonts-noto-color-emoji fonts-noto-cjk \
 && rm -rf /var/lib/apt/lists/*

# Linux 打包：electron-builder 出 deb/rpm/AppImage 需要这些。
RUN apt-get update && apt-get install -y --no-install-recommends \
      fakeroot dpkg dpkg-dev rpm cpio libarchive-tools \
      desktop-file-utils appstream \
 && rm -rf /var/lib/apt/lists/*

# ── 工具链：Go 与 Node 内置在镜像里 ────────────────────────────────────────
# 以前由 actions/setup-go 与 actions/setup-node 下载到 runner 的 toolcache。国内到
# github.com/actions/go-versions 与 nodejs.org 的链路经常断，job 在第一步就失败；
# 装进镜像后这两个 action 可以从 workflow 去掉（workflow 里只剩 ohos 与 Windows 用）。
# 直接用官方发行镜像，不自己 curl：拿到的是官方构建，也不用维护校验和。
# Go 版本高于 apps/runtime/go.mod 的 toolchain 行没关系：scripts/toolchains.mjs 会把
# GOTOOLCHAIN 固定到 go1.26.9，go 命令自己按 GOPROXY 取对应工具链，这里的 go 只负责引导。
COPY --from=go-dist /usr/local/go /usr/local/go
COPY --from=node-dist /usr/local/bin /usr/local/bin
COPY --from=node-dist /usr/local/lib/node_modules /usr/local/lib/node_modules
COPY --from=node-dist /usr/local/include/node /usr/local/include/node

# 装完立刻在镜像里验一次：版本要能打印，npm 的软链要能解析到 lib/node_modules。
RUN set -eux; \
    go version; \
    node --version; \
    npm --version; \
    test -x /usr/local/go/bin/gofmt

# Android Gradle 需要 JDK 17；归档仅在构建 amd64 CI 镜像时下载。
ENV JAVA_HOME=/opt/temurin-17
ENV PATH="$JAVA_HOME/bin:$PATH"
ARG JDK_FILE=OpenJDK17U-jdk_x64_linux_hotspot_17.0.21_9.tar.gz
ARG JDK_RELEASE=jdk-17.0.21%2B9
ARG JDK_SHA256=8b9b611d917e3dfd8419d3566b5949226f69b052fed7e109c1368add1dfe8711
RUN set -eu; \
    archive=/tmp/temurin-17.tar.gz; \
    curl -fsSL --retry 3 --retry-all-errors -x socks5://10.9.255.3:1080 -o "$archive" \
      "https://github.com/adoptium/temurin17-binaries/releases/download/$JDK_RELEASE/$JDK_FILE"; \
    echo "$JDK_SHA256  $archive" | sha256sum -c -; \
    mkdir -p "$JAVA_HOME"; \
    tar -xzf "$archive" --strip-components=1 -C "$JAVA_HOME"; \
    rm "$archive"; \
    java -version; \
    javac -version

# 非 root 用户：Electron 拒绝以 root 运行 sandbox，而 desktop 的沙箱授权又依赖 sudo -n。
# 身份用 uid/gid 数字，不经用户名解析：基础镜像里若恰好已有同号用户，usermod -l 只改名字、
# uid 不会跟着变，USER <名字> 就会落到别的 uid 上。没有对应条目时建一个 ci：git、ssh、sudo
# 都按 uid 反查用户名。sudo 规则也按 uid 写（#<uid>），用户名不同也生效。
RUN set -eux; \
    if ! getent group "$RUNNER_GID" >/dev/null; then groupadd -g "$RUNNER_GID" ci; fi; \
    if ! getent passwd "$RUNNER_UID" >/dev/null; then \
      useradd -m -u "$RUNNER_UID" -g "$RUNNER_GID" -s /bin/bash ci; \
    fi; \
    mkdir -p /home/ci; \
    chown "$RUNNER_UID:$RUNNER_GID" /home/ci; \
    printf '%s\n' "#${RUNNER_UID} ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/runner; \
    chmod 0440 /etc/sudoers.d/runner

# Rust：ci 的 cargo audit 与 desktop 的 rustup toolchain install 都依赖它。
# 装到全局路径并放宽写权限，好让非 root 用户也能按 rust-toolchain.toml 补装固定版本。
#
# 两条工具链都要预装：
#   - 1.96.0 作默认，vectorizer 的固定版本，也是 cargo install 编译时用的编译器
#   - 1.89.0 是 vendor/docserver/office-preview-server/rust-toolchain.toml 的固定值
# build.yml 的「安装固定的 Rust 工具链」会 rustup toolchain install 1.89.0，预装后直接返回。
#
# dist 走上海交大 rustup 镜像。与 Dockerfile.hap-builder 同一套源。
ARG RUST_DEFAULT_VERSION=1.96.0
ARG RUST_OFFICE_VERSION=1.89.0
ENV RUSTUP_DIST_SERVER=https://mirror.sjtu.edu.cn/rust-static \
    RUSTUP_UPDATE_ROOT=https://mirror.sjtu.edu.cn/rust-static/rustup
RUN curl --proto '=https' --tlsv1.2 -fsSL "$RUSTUP_UPDATE_ROOT/rustup-init.sh" \
      | sh -s -- -y --no-modify-path --profile minimal --default-toolchain "${RUST_DEFAULT_VERSION}" \
 && rustup toolchain install "${RUST_OFFICE_VERSION}" --profile minimal --no-self-update \
 && chmod -R a+w "$RUSTUP_HOME" "$CARGO_HOME" \
 && rustup toolchain list \
 && rustup run "${RUST_OFFICE_VERSION}" rustc --version \
 && cargo --version && rustup --version

# crates 同样跨境：cargo-zigbuild 及其依赖要现编，直连 crates.io 只有 200 KB/s 上下，
# 这一段最容易把整次构建拖过 45 分钟。Cargo 与 rustup 分别使用独立镜像。
RUN mkdir -p "$CARGO_HOME" \
 && cat > "$CARGO_HOME/config.toml" <<'TOML'
[source.crates-io]
replace-with = "mirror"

[source.mirror]
registry = "sparse+https://mirror.nyist.edu.cn/crates.io-index/"

[registries.mirror]
index = "sparse+https://mirror.nyist.edu.cn/crates.io-index/"
TOML

# Office 预览服务的 Linux 产物统一用 zig 链接到 glibc 2.28：宿主原生链接会吃到
# ubuntu:24.04 的 glibc 2.39，产物最高符号版本跟着上浮，UOS 20 / Debian 10 上直接起不来。
# zig 取 PyPI 的 ziglang 轮子（自带官方二进制、版本可固定、国内源比 ziglang.org 稳）；
# cargo-zigbuild 同样固定版本，避免上游改链接参数后产物悄悄漂移。
# Zig 版本须满足 cargo-zigbuild 的最低要求；改这里要同步 scripts/office-preview-server.mjs 的 glibc 基线。
#
# ziglang 0.17 起不再提供名为 zig 的命令，只留一个 python-zig 占位入口（靠 import 副作用执行），
# 真正的二进制躺在包目录的 ziglang/zig。这里按包内路径链到 /usr/local/bin，cargo-zigbuild 才找得到。
# 分两步取路径，避免在 RUN 里嵌多层引号。
ARG PIP_INDEX_URL=https://pypi.tuna.tsinghua.edu.cn/simple
ARG ZIG_VERSION=0.17.0
ARG CARGO_ZIGBUILD_VERSION=0.23.4
RUN apt-get update && apt-get install -y --no-install-recommends python3-pip \
 && rm -rf /var/lib/apt/lists/* \
 && pip3 install --break-system-packages --no-cache-dir "ziglang==${ZIG_VERSION}" \
 && zig_dir="$(python3 -c 'import os, ziglang; print(os.path.dirname(ziglang.__file__))')" \
 && ln -sf "$zig_dir/zig" /usr/local/bin/zig \
 && cargo install cargo-zigbuild --version "${CARGO_ZIGBUILD_VERSION}" --locked \
 && cargo zigbuild --help >/dev/null \
 && zig version

# 上面几步都以 root 跑，cargo install 在 $CARGO_HOME/registry 下留下的是 root:root 的索引与
# crate 缓存；容器以 ci（uid 1001）运行，CI 里的 cargo zigbuild 还要往里写新 crate，
# 只读会报 Permission denied。装在 rustup 后面那次的 chmod 覆盖不到这些后建目录，
# 所以在 USER 之前统一放开一次。
RUN chmod -R a+w "$RUSTUP_HOME" "$CARGO_HOME"

# 数字 USER 不会带上家目录，显式给一个。
ENV HOME=/home/ci
USER ${RUNNER_UID}:${RUNNER_GID}
WORKDIR /home/ci

