# apps/desktop/scripts/fixtures/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `fake-runtime-cli.mjs`：runtime CLI 进程替身；按场景模拟登录、退出、超时与保存握手。
- `installer-launch-probe.nsi`：安装烟测的原生应用替身；仅向隔离安装目录追加启动参数，用于检查自动启动次数。
- `installer-state-probe.nsi`：原生执行正式扩展，验证安装范围、提权前后的显示模式和日志对错误标志的隔离；不修改注册表或提权。
- `installer-ui-probe.ps1`：通过原子文件握手接收测试进程 PID；首次安装逐页确认，模态错误阻断向导推进；升级限时查询完成文案、满进度与界面响应，错误场景只确认指定文件名的可见提示。
- `updater-http.cjs`：真实 Electron 更新下载夹具；验证 AppImage 差分，macOS 加验独立 blockmap 与不支持 Range 时的全量回退；不调用安装器。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
