# apps/desktop-win7/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `electron.vite.config.ts`：构建 Node 16.17 的 main 与沙箱 preload，入口产物名称固定。
- `package.json`：独立 Electron 22 宿主与 Node 16 兼容依赖，版本与现代版一致。
- `tsconfig.json`：兼容宿主类型检查；共享业务仍使用各自模块的类型。

子模块：

- [src/guidelines.md](src/guidelines.md)：独立入口、Node 兼容层与平台适配。
- [scripts/guidelines.md](scripts/guidelines.md)：旧版 Electron 准备与原生验证。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
