# .github/workflows/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `ci-image.yml`：仅 build/ 分支上手动或镜像文件变更时，在 Linux x64 self-hosted runner 构建 CI 镜像，以 GITHUB_TOKEN 推送 GHCR 的 latest 与提交 SHA 标签；使用临时 Docker 凭据目录并在结束后清理。
- `ci.yml`：PR 与 main 的日常校验；quality、integration、windows 并行，打包脚本与 Web 测试都覆盖 Linux 与 Windows，integration 用 govulncheck 和 cargo audit 扫已知漏洞，check 汇总全部结果并保留原门禁名称。
- `desktop.yml`：四平台 tag 构建；拉完整历史与 tag，安装依赖前预检发行配置并过发行门禁，预检和打包复用同一环境映射，不恢复缓存，产物只上传 artifact。

更新地址优先读取 Secret，兼容同名 Variable。
macOS 发行要求正式签名，Windows 签名可选。
签名与公证值仅交给预检和打包步骤；打包脚本再只把它们交给 electron-builder 子进程。
Go 按 apps/runtime/go.mod 的 toolchain 行安装，Rust 按 rust-toolchain.toml 安装；发行任务关闭 pnpm 与 Go 缓存。
契约、设计和真实引擎在 race 构建上各执行一次；桌面测试仍使用普通 runtime。
浏览器扩展与 Native Host 构建一次，烟测复用产物。
quality 无需引擎子模块；另外两个测试任务先验证 Go，再安装 JS 依赖。
quality 的 lint 单独设置 4096 MiB 的 Node 老生代堆上限。
check 使用 always 条件，任何依赖失败或跳过都不能通过。
浏览器烟测失败时才上传截图，保留 7 天；诊断归档失败不改变测试结果。
tag 安装包上传仍为必过步骤。
ci 的 Linux 任务（check、quality、integration）和 desktop 的 linux-x64 只跑带 linux/x64 标签的 self-hosted runner，不回退 ubuntu-latest。
上述 Linux 任务使用 ghcr.io/chaitin/monkeyai-ci:latest 的 job 容器，GITHUB_TOKEN 以 packages: read 权限拉取；ci-image 构建任务仍在宿主机执行。
Linux job 容器使用 --init 回收孤儿进程，避免进程退出测试被僵尸 PID 阻塞。
日常 Windows CI 与 Windows x64 发行使用 [self-hosted, windows, x64]，macOS ARM64 发行使用 [self-hosted, macOS, ARM64]；macOS x64 发行保留 macos-15-intel，没有 Windows ARM 构建任务。
日常 Linux CI 将宿主机 /opt/monkeyai-ci-cache 挂载为 /ci-cache，持久化 pnpm store、Go 模块与编译缓存、Cargo 下载与工具缓存；初始化目录为当前容器用户所有，关闭 Linux pnpm/Go 的 Actions 远程缓存。Windows 与发行构建缓存策略不变。
self-hosted runner 需支持免密 sudo（setup-chrome 装依赖、沙箱授权），desktop 的 Linux 冒烟还需 xvfb-run。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
