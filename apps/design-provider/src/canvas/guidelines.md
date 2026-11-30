# canvas/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `activity.test.ts`：验证任务引用计数、会话隔离与失败后的释放。
- `activity.ts`：按会话与节点跟踪运行中的任务，按修订号通知画布。
- `command-context.ts`：直接编辑和命令提交共用版本校验。携带远程命令身份，检查观察版本并区分提交前冲突。
- `composition.test.ts`：核对分镜顺序、源素材时段和独立音轨。
- `composition.ts`：把有序分镜与音轨组合为可编辑的媒体工程。
- `export-uploads.test.ts`：验证格式、大小限制、归属和完成槽位。
- `export-uploads.ts`：分块接收导出文件，验证后按归属一次性消费。
- `generation.ts`：提交和恢复图片视频生成，持久保存任务及后处理检查点。
- `grid.test.ts`：验证网格布局、节点约束、媒体格式与多层合成结果，重试后从磁盘核对用户标题。
- `groups.test.ts`：验证平级分组操作及旧文档读取。
- `image-assets.ts`：导入、创建与派生图片，空白图、裁剪图和钢笔抠图使用创建方指定的标题。
- `image-format.ts`：按输入格式与 EXIF 转换图片，遵循平台解码限制。
- `image-markups.test.ts`：验证带标注预览的缓存、发送与失败保护。
- `image-markups.ts`：计算标注中心并将标注分配给对应图片区域。
- `image-sequence.test.ts`：验证从画布图片建立视频序列时的引用及批量写入。
- `markup-view.ts`：将标注、裁剪和遮罩合成到预览图。
- `media-assets.ts`：导入 GIF、音视频及媒体工程素材，保留各格式的能力约束。新 GIF 时间轴和帧沿用确认请求的语言。
- `media-import.test.ts`：验证音视频大文件、分块输入和导入的一致性。
- `media-layout.ts`：计算素材的容器比例、标题与预览图层。
- `media-upload.ts`：追加媒体原始字节，确认已写入的偏移。
- `pptx-export.test.ts`：验证会话绑定、提交检查和导出回执。
- `pptx-export.ts`：核验执行设备和实际文件后返回 PPTX 工作流导出结果。
- `previews.ts`：保存预览、标注缓存与合成截图。同一合成结果重试时保留用户标题。
- `production-continuity.test.ts`：验证制作任务与分镜、角色等连续性约束。
- `production-duration.test.ts`：验证片长按时间轴计算，避免并行事件重复累加。
- `production-plan.ts`：检查制作方案并列出阻碍后续步骤的问题。
- `production-questions.ts`：按制作记录选择可用动作，从协议模板构造剧本采用和片长的原始问题。
- `production-timing.test.ts`：核对分镜的明确时长及历史数据兼容。
- `production-video-review.test.ts`：核对视频首帧和制作评审所引用的素材。
- `production.test.ts`：验证制作任务恢复、已保存任务 ID 和目标变更。
- `production.ts`：协调画布制作流程、制作任务和评审状态。
- `project-sources.test.ts`：验证媒体工程素材准备与草稿的写入边界。
- `remote-command.test.ts`：验证命令修订、提交冲突、未知结果和上传隔离。
- `sequence-names.ts`：按创建语言命名 GIF 动画帧、时间轴和本地素材来源；追加时保留帧号并限制片段标题长度。
- `service-context.ts`：定义素材与预览协作者读取会话和画布的依赖。
- `service.ts`：组合画布服务，读写节点和选区，并保存新建物件与首条轨道的名称。
- `source-placement.test.ts`：核对来源、分组和独立节点的放置规则。
- `source-placement.ts`：在已有内容附近为新节点选取位置并避让相交区域。
- `store.test.ts`：验证节点约束、画布操作、存储及恢复。
- `store.ts`：持久化画布与产物，校验和应用可恢复的操作批次。
- `story-groups.test.ts`：验证片段组在首帧生成前后的稳定身份及成员关系。
- `story-groups.ts`：为制作片段规划分组，并稳定定位同一片段对应的组。
- `storyboard-edits.test.ts`：验证删除分镜后的台账、依赖与片长。
- `storyboard-edits.ts`：让制作记录随已编辑的分镜保持一致。
- `style-choice.test.ts`：验证风格决策等待期间的取消与再次选择。
- `text.test.ts`：验证文本节点、可编辑的分镜字段及 MCP 补丁。
- `tools.ts`：向 Agent 暴露画布 MCP 工具，并校验参数、选区与取消信号。
- `video-audio.test.ts`：验证重新打开、裁剪及版本切换后的视频附加音轨。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
