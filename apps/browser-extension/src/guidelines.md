# apps/browser-extension/src/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `worker.ts`：Native Messaging 后台入口；协商工具、保存回执并按 grant 派发命令。
- `page.ts`：扩展与桌面内置浏览器共用的 CDP 页面执行器；宿主可注入平台键位，合并 AX 与 DOM 目标，快照预算优先保留引用，绑定文档身份后执行输入。
- `targets.ts`：DOMSnapshot 提供子节点优先的点击候选；固定 DOM 函数检查名称、跨 Shadow DOM 祖先状态与遮挡。
- `frames.ts`：CDP frame 适配；维护 OOPIF 会话、文档句柄、隔离上下文及坐标转换。
- `downloads.ts`：Chrome 下载执行器；按 grant 跟踪下载，撤权或重启时取消遗留任务。
- `popup.ts`：popup 状态展示与操作入口；向 worker 发消息，申请可选下载权限；标题和文案按桌面语言显示百智办公浏览器 / MonkeyAI Browser。
- `popup.html`：popup 页面骨架；提供状态和操作区 DOM 容器。
- `popup.css`：popup 布局、按钮状态和深浅色样式。

worker 持有授权生命周期，page 持有页面引用。
frames 不依赖 page，下载命令不进入页面执行器。
自定义点击目标显示为 `clickable`，仍使用 `snapshotId + ref`。
DOM 候选只取指定 frame，每次最多检查 200 个。
点击前复核同一 DOM 节点的文本和可交互状态。
候选具有可见名称后才去除重复祖先，保留装饰图标外的菜单。
快照最多 1000 个节点、60 KiB 节点正文，裁减数量写入 omitted。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
