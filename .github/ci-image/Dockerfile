# [INPUT]: 依赖 ubuntu:24.04 与公网 apt/rustup 源；构建期安装 Linux CI 需要的编译链、Rust、无头图形与打包工具。
# [OUTPUT]: 一个可执行本仓库全部 Linux CI 任务的镜像，以非 root 的 ci 用户运行并带免密 sudo。
# [POS]: self-hosted runner 的 job 级 container 基础镜像；Node、Go、Chrome 仍由 workflow 的 setup 动作装进 runner 工具缓存。
# [PROTOCOL]: 变更时更新此头部，然后检查 .github/workflows/guidelines.md
#
# 在 runner 同一台机器上构建：
#   docker build -t monkeyai-ci:latest .github/ci-image
# Actions 启动 job 容器时会 docker pull；接入 container 前需推到 runner 可访问的 registry。

FROM ubuntu:24.04

ARG DEBIAN_FRONTEND=noninteractive
# 与宿主 runner 用户保持一致，容器才能读写挂载进来的 workspace 与工具缓存。
ARG RUNNER_UID=1001
ARG RUNNER_GID=1001

ENV LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    TZ=UTC \
    RUSTUP_HOME=/usr/local/rustup \
    CARGO_HOME=/usr/local/cargo \
    PATH=/usr/local/cargo/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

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

# 非 root 用户：Electron 拒绝以 root 运行 sandbox，而 desktop 的沙箱授权又依赖 sudo -n。
RUN if ! getent group "$RUNNER_GID" >/dev/null; then groupadd -g "$RUNNER_GID" ci; fi \
 && if getent passwd "$RUNNER_UID" >/dev/null; then \
      usermod -l ci -d /home/ci -m "$(getent passwd "$RUNNER_UID" | cut -d: -f1)"; \
    else useradd -m -u "$RUNNER_UID" -g "$RUNNER_GID" -s /bin/bash ci; fi \
 && printf '%s\n' 'ci ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/ci \
 && chmod 0440 /etc/sudoers.d/ci

# Rust：ci 的 cargo audit 与 desktop 的 rustup toolchain install 都依赖它。
# 装到全局路径并放宽写权限，好让非 root 用户也能按 rust-toolchain.toml 补装固定版本。
RUN curl --proto '=https' --tlsv1.2 -fsSL https://sh.rustup.rs \
      | sh -s -- -y --no-modify-path --profile minimal --default-toolchain stable \
 && chmod -R a+w "$RUSTUP_HOME" "$CARGO_HOME" \
 && cargo --version && rustup --version

USER ci
WORKDIR /home/ci
