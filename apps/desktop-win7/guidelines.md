# apps/desktop-win7/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `electron-builder.yml`：独立 NSIS、精确资源白名单、锁定 Electron 与 WinPTY；复用现代 Windows 发布者配置；快捷方式和卸载条目按安装语言显示「百智办公兼容版」或 MonkeyAI Legacy，应用标识、文件名和安装目录不随显示名改变。runtime 的 WinPTY 放在 bin/winpty，许可放在 bin；应用归档不带 Node 原生模块。

- `electron.vite.config.ts`：构建 Node 16.17 的 main 与沙箱 preload，入口产物名称固定，内嵌 runtime 公开下载配置；解析时替换禁用的 PPTX 导出及 Node 20 独立截图通道，模块图与产物语法树共同拒绝 sharp、@img/sharp 与 @neplex/vectorizer，覆盖原始 require 和动态 import。
- `package.json`：独立 Electron 22 宿主与兼容依赖，版本与现代版一致；smoke:runtime 验证工作台运行时 IPC，smoke:package 单独复验最终安装目录的归档启动。smoke:certificates 复用 CA 校验烟测并安装兼容平台；smoke:activity 验证构建后的活动动画与系统动效偏好。
- `tsconfig.json`：兼容宿主类型检查；共享业务仍使用各自模块的类型。

子模块：

- [build/guidelines.md](build/guidelines.md)：安装前置检测与 PowerShell 2.0 探针。

- [src/guidelines.md](src/guidelines.md)：独立入口、Node 兼容层与平台适配。
- [scripts/guidelines.md](scripts/guidelines.md)：旧版 Electron 准备与原生验证。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
