# image-worker/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：
- `protocol.ts`：校验仅含字节的三个业务操作、响应类型与固定资源预算。
- `operations.ts`：按需加载 sharp，执行 PNG 探测、PPT 归一化和截图编码，不写工作区。
- `index.ts`：通过 parentPort 串行执行请求；Linux 的 parentPort 由独立 Node 引导适配，其他平台由 Electron 提供；原生退出由 main 监督。
- `controller.ts`：一次隔离预检、独立桌面状态和有界串行队列；探测等待者与已排队任务共用数量和字节预算，取消、超时和失败释放预算；区分等待超时、主动取消与原生退出，不自动重放运行请求。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
