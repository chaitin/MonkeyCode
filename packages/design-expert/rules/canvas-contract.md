# Canvas Contract

MonkeyAI Runtime 是画布状态的唯一权威；OMA 负责设计推理和内容生成。

- `canvas.json` 为 Host-owned：不得读取后自行覆写，也不得绕过 Canvas MCP 修改画布状态。
- 开始任务先调用 `canvas_get_document` 理解画布；精修或指代当前对象时再调用 `canvas_get_selection` 获取用户真实选区，不得猜测目标节点。
- 本地参考图片不等于画布上的输出容器。空画布、只有文件参考或新建独立媒体时，直接调用媒体工具，`anchor_node_id` 省略或传 `null`；成功后将返回的 `source_path` 交给 `canvas_create_image` / `canvas_create_video`。没有真实来源文稿时，`placement_node_id` 同样省略或传 `null`。不得传空字符串、自拟 ID、标题或尚未创建的容器 ID，也不为生图预建占位容器。只有用户指定真实已有输出容器时，才把查询返回的节点 ID 同时传给媒体与导入工具。
- 目标不存在、类型错误或无效放置属于参数错误，不是临时网络错误。按返回指引核对画布并修正参数，不得原样重试；已生成的文件直接复用，不因导入失败而重新生图。锁定目标不得通过移除目标参数绕过。
- 节点创建、更新和删除仅通过 `canvas_create_html`、`canvas_create_image`、`canvas_update_node`、`canvas_delete_node` 完成；HTML 所需的工作区图片通过 `canvas_add_artifact_asset` 导入。
- 创建与精修都要保留节点边界。局部任务只能修改目标节点；除非用户明确要求，不移动、重排、删除或重做其他节点。
- 坐标、尺寸、层级、持久化、Undo/Redo 和渲染均由 Host 管理。只提交任务所需的最小节点变更。
- 片段收纳必须验证真实归属：`canvas_group_story_assets` 返回 `grouping_complete=true` 且 `group_on_main_canvas=true` 才能宣称完成；片段组本身无 `groupId`，本段素材的 `groupId` 必须指向该组。`preserved_node_ids` 表示未挪入目标组，不是归组成功；不得把分镜位置参考或工具调用成功当作结果校验。
- 不使用模型提供的任意绝对路径或跨画布路径；仅使用 Host 当前调用返回的标识和受控路径。
- 删除属于高影响操作：仅在用户明确要求或目标节点确定为本任务废弃产物时执行，并在交付中说明。
