# Artifact Contract

## HTML

HTML 节点必须遵循固定顺序：

1. 调用 `canvas_create_html`，从返回的 `node.id` 取得节点标识，并使用 Host 分配的 `artifact_path`。
2. 工作区图片必须调用 `canvas_add_artifact_asset` 导入，并在 HTML/CSS 中使用返回的 `relative_path`；只在该 `artifact_path` 内写入完整入口 `index.html`，不得自行复制二进制资源、猜测目录、跨节点写入或使用符号链接逃逸。
3. 确认入口完整、相对引用有效且无需开发服务器。
4. 调用 `canvas_commit_html` 提交该节点。创建但未提交不算完成。

精修 HTML 时，先确认 Host 返回的目标 Artifact 边界，再做局部编辑并重新 `canvas_commit_html`。不得直接修改 `canvas.json`、`history/**`、`previews/**` 或其他节点目录。

HTML 应可在受限沙箱中运行：不依赖 Node 权限，不读取画布外文件，不默认依赖外部网络，不注入追踪代码。资源应使用相对路径并保持自包含。

## 图片

图片节点通过 `canvas_create_image` 创建或导入。不要用手工写资产目录、HTML 包装图片或虚构文件路径替代该工具。对既有图片节点的画布级属性调整使用 `canvas_update_node`；若必须生成新的视觉内容，则创建新图片节点并明确替换关系。
