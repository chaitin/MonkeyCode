# apps/desktop/src/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `native-worker.ts`：Linux 独立 Node 的 IPC 引导；将 JSON 消息适配为 parentPort，宿主断连后最多等待 3 秒清理，拒绝 Electron 执行。
- `native-worker-ipc.ts`：跨 Electron/Node 的 JSON 消息编码；字节用 Base64 传输，保留 Buffer、Uint8Array 和 undefined，容器标签避免业务数据歧义。
- `main-entry.ts`：现代主进程入口；先安装平台再求值 main/index，构建输出名称保持 index.js。

子模块：

- [platform/guidelines.md](platform/guidelines.md)：版本敏感接口与现代适配，不依赖业务。
- [main/guidelines.md](main/guidelines.md)：共享主进程业务，从已安装平台取得原生能力。
- [preload/guidelines.md](preload/guidelines.md)：隔离桥接与现代入口，文件路径能力由入口注入。

- [image-worker/guidelines.md](image-worker/guidelines.md)：隔离图片加载、PPT 像素归一化与备用截图编码。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
