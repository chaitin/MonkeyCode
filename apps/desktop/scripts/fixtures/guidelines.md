# apps/desktop/scripts/fixtures/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `fake-runtime-cli.mjs`：runtime CLI 进程替身；按场景模拟登录、退出、超时与保存握手。
- `updater-http.cjs`：真实 Electron 更新下载夹具；验证 AppImage 差分，macOS 加验独立 blockmap 与不支持 Range 时的全量回退；不调用安装器。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
