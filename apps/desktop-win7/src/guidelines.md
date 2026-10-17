# apps/desktop-win7/src/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `main.ts`：先安装兼容层与平台，再同步 require 独立 application.js，阻止外部依赖提前加载。
- `preload.ts`：从 File 原型取得路径 getter，向共享桥接注入能力范围。
- `features.ts`：主进程和 preload 共用的首版能力范围。

子模块：

- [compat/guidelines.md](compat/guidelines.md)：Node 16 兼容。
- [adapters/guidelines.md](adapters/guidelines.md)：Electron 22 平台。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
