# [INPUT]: 依赖 Ubuntu 24.04、systemd、bash、BSD csh、tcsh 与最小安装工具。
# [OUTPUT]: 提供 shell 参数与服务生命周期的 Linux x64/arm64 验收环境；测试暂存避开开机清理。
# [POS]: 仅供 runtime 安装测试，不作为产品镜像或运行依赖。
# [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
FROM public.ecr.aws/docker/library/ubuntu:24.04
RUN apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends systemd systemd-sysv dbus ca-certificates curl passwd csh tcsh && rm -rf /var/lib/apt/lists/*
# ARM Mac 的 amd64 翻译进程不能使用 journald 的原生 syscall 过滤；仅调整测试基础设施。
RUN mkdir -p /etc/systemd/system/systemd-journald.service.d && printf '[Service]\nSystemCallFilter=\nSystemCallArchitectures=\nMemoryDenyWriteExecute=no\n' > /etc/systemd/system/systemd-journald.service.d/container-test.conf
RUN mkdir -m 0700 /opt/runtime-test-tmp
ENV container=docker
ENV TMPDIR=/opt/runtime-test-tmp
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
