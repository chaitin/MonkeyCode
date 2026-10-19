# Canvas Contract

MonkeyAI Runtime 是画布状态的唯一权威；OMA 负责设计推理和内容生成。

- `canvas.json` 为 Host-owned：不得读取后自行覆写，也不得绕过 Canvas MCP 修改画布状态。
- 开始任务先调用 `canvas_get_document` 理解画布；精修或指代当前对象时再调用 `canvas_get_selection` 获取用户真实选区，不得猜测目标节点。
- 节点创建、更新和删除仅通过 `canvas_create_html`、`canvas_create_image`、`canvas_update_node`、`canvas_delete_node` 完成；HTML 所需的工作区图片通过 `canvas_add_artifact_asset` 导入。
- 创建与精修都要保留节点边界。局部任务只能修改目标节点；除非用户明确要求，不移动、重排、删除或重做其他节点。
- 坐标、尺寸、层级、持久化、Undo/Redo 和渲染均由 Host 管理。只提交任务所需的最小节点变更。
- 片段收纳必须验证真实归属：`canvas_group_story_assets` 返回 `grouping_complete=true` 且 `group_on_main_canvas=true` 才能宣称完成；片段组本身无 `groupId`，本段素材的 `groupId` 必须指向该组。`preserved_node_ids` 表示未挪入目标组，不是归组成功；不得把分镜位置参考或工具调用成功当作结果校验。
- 不使用模型提供的任意绝对路径或跨画布路径；仅使用 Host 当前调用返回的标识和受控路径。
- 删除属于高影响操作：仅在用户明确要求或目标节点确定为本任务废弃产物时执行，并在交付中说明。
