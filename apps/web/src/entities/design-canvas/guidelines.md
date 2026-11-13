# apps/web/src/entities/design-canvas/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `activity.ts`：从画布操作与工具写入路径提取节点 ID，不按当前选区推断任务目标；区分实际画布写操作与读取、导出、风格等待，识别关联 HTML 的文件写入和指定节点的媒体生成。
- `design-state.ts`：从会话能力负载还原设计状态，供会话列表与历史投影共用；不读取远程服务。
- `html-artifact.ts`：复用协议资源转换，向画布 iframe 注入 CSP 与无悬停播放适配；透明文字层禁用脚本。
- `store.ts`：通过设计服务读取和写入画布，合并外部通知；保存选区、按画布隔离的最近图片模型选择、撤销记录、逐节点媒体任务与制作问答状态；图片模型选择不随输入框卸载丢失，账号重置时清空。

store 保存已生成原图的恢复记录；blocked 任务不自动重试，用户可继续原任务。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
