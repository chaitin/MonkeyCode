# apps/desktop/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `.DS_Store`：本目录的配置或资源文件。
- `electron-builder.yml`：安装包、资源与更新源配置；Windows 接入原生升级进度和启动文件校验；各平台继承同一应用白名单，独立筛选原生依赖；声明 monkeyai 系统协议，通用源按单段 Range 下载差分块；简繁中文系统的 macOS 显示名（同一个 InfoPlist.strings 进 zh_CN / zh_TW.lproj + LSHasLocalizedDisplayName）、Linux 应用菜单名（Name[zh]）和 Windows 快捷方式与卸载条目名（nsis.shortcutName / uninstallDisplayName 引用 LangString）为「百智办公」，包名、Bundle ID、数据目录不变。
- `electron.vite.config.ts`：桌面壳只构建 main 与 preload。前端是 apps/web，开发时加载它的 dev server，打包时把它的产物装进 Resources/web。
- `package.json`：模块命令与依赖版本；独立截图驱动 playwright-core 为生产依赖，使用本机 Chrome/Edge，不携带或自动下载浏览器；smoke:installer 编译隔离安装包并在 Windows 执行升级回归；smoke:remote-files 验证真实 Electron 文件网络与失败诊断；ASAR 校验使用显式构建依赖，dev 经独立启动器准备系统唤起入口。smoke:certificates 验证真实 Electron 与 runtime 的 CA 证书校验。
- `tsconfig.json`：模块 TypeScript 配置。
- `tsconfig.node.tsbuildinfo`：本目录的配置或资源文件。
- `tsconfig.web.tsbuildinfo`：本目录的配置或资源文件。

子模块：

两版安装包均在 bin 中保留 runtime 构建生成的第三方许可。
打包后逐字节核对许可，拒绝缺失或旧版本内容。

- [resources/guidelines.md](resources/guidelines.md)
- [scripts/guidelines.md](scripts/guidelines.md)
- [src/guidelines.md](src/guidelines.md)：现代入口、平台边界、共享主进程与 preload。

图片原生模块在构建时显式 external；设计进程和图片 worker 各自产生独立 modulePath 入口。

Linux 安装包附带独立 Node 与许可，版本和摘要由 build/toolchains/node-linux.lock.json 锁定。
图片 worker 与设计进程共用 JSON IPC 引导，字节编码不依赖两端 V8 版本。
生产依赖和 worker 文件解包供 Node 读取，桌面主入口仍在 ASAR。
同架构 Linux 构建必须由 Electron 发请求，通过包内 PNG、PPT 与设计 MCP 验收。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
