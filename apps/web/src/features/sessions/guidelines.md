# apps/web/src/features/sessions/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

会话状态由 ACP 通知与历史页合并。
页面组合输入框、消息流与模型控件。
跨 feature 的回调由 app 组合根注入。

成员清单：

- `configuration.ts`：发送前捕获包括媒体模型在内的会话配置版本，冲突刷新但不重放，旧回执不覆盖新视图。

- `AssistantMessage.tsx`：渲染单条助手消息，将正文与执行过程分组展示；带工具的执行段生成中自动展开、结束收起，纯思考段始终默认收起，手动展开的保留。
- `AssistantMessageBoundary.tsx`：隔离单条消息的渲染异常，回退纯文本并提供重试。
- `BackgroundActivity.tsx`：展示后台任务数量，点击进入任务列表。
- `CompactionNotice.tsx`：展示上下文压缩方式与释放用量。
- `ComposerMenu.tsx`：组合输入区的更多操作菜单与能力子菜单。
- `ComposerControls.tsx`：展示权限切换与上下文用量，压缩上下文等动作由输入框注入。
- `ContinuationNotice.tsx`：说明后台任务触发的继续回复及任务来源。
- `ConversationComposer.tsx`：组合草稿、附件与提交；首页三行、会话两行，类型和附件共用顶部内容行，Escape 按界面层级退出；`/` 选中未启用技能时交给页面启用，发送前等它完成；未下载的等下载完用包里的命令名补全。远程附件按协商能力启用，移除未提交附件回收本机引用。
- `ConversationOutline.tsx`：测量消息位置并展示对话导航轨，跨历史区间的定位交给消息流。
- `DesignNextStep.tsx`：展示设计后续动作，将选择交回页面。
- `DesignResourcePicker.tsx`：检索设计资源并展示风格建议；窄栏使用带完整提示的图标入口，选择结果交回调用方。
- `DesignTaskPicker.tsx`：展示设计任务类别、资源选择入口与示例；视频任务入口可选并遵循整体禁用状态，目录失败可重试，案例滚动遵循减少动态效果偏好。远程设计入口禁用并说明原因，普通任务切换保持可用。
- `DisconnectedBanner.tsx`：展示断线原因、重试入口与倒计时；远程窗口说明当前执行状态等待同步。
- `OperationRecovery.tsx`：待确认提交的查询、定位、草稿恢复和资源回执；存储错误单独提示，重试显示进度、失败结果和诊断详情。恢复输入不会发送消息。
- `ErrorNotice.tsx`：展示转录中的错误记录。
- `FileMentionMenu.tsx`：展示工作区文件候选、加载状态与重试入口。
- `MediaModelPicker.tsx`：宿主关闭设计时隐藏入口；既有会话只回显 runtime 确认值，保存中禁用重复提交，失败可重试，跨会话迟到响应不影响当前选择，新建任务由父组件持有选择。
- `MessageMetadata.tsx`：展示消息日期、时间、用时及复制和复用操作；流式中在同一页脚位显示每秒走字的已用时，起点来自 runtime，本机只补最后一段内容之后的间隔，时钟偏差不进来。
- `PendingMessages.tsx`：展示待发送队列与带设备身份的附件，提供编辑、删除、排序和立即发送动作。
- `ReplyFiles.tsx`：展示本轮成功改动的文件摘要，文件打开动作交给页面。
- `SessionHeader.tsx`：组合会话标题、项目与工作区入口；普通会话的14px圆角由 AppShell 整体面板承载，页头只保留底部分隔线，不单独包成浮动框，右侧统一32px控件/14px文字/16px图标，浏览器与工作区入口保持可见，以 aria-expanded 表达当前展开状态，重复点击收起面板；窄栏折叠按钮文案、保留图标与可访问名称，避免长标题被操作区完全挤掉。
- `SessionNotifications.tsx`：消费会话提醒并触发界面与宿主通知。
- `SessionStatus.tsx`：按会话展示状态渲染标记。
- `SkillCommandMenu.tsx`：展示技能命令候选，显示成「/命令名 显示名」；不区分是否启用或下载，只在等下载时显示准备中；选择与焦点变化交给输入框。
- `SubagentDialog.tsx`：在父会话上方展示子会话记录，支持返回上一层子会话。
- `SubagentMenu.tsx`：展示子代理与后台命令列表，读取会话任务状态；入口沿用页头统一的控件、文字及图标尺寸。
- `SubagentStep.tsx`：展示 Agent 调用的任务说明与结果，详细记录通过子会话打开。
- `TaskProgress.tsx`：展示计划步骤与当前执行活动。
- `ToolProgressSummary.tsx`：展示工具批次摘要与进度。
- `TranscriptView.tsx`：用户正文的文件引用边框显式采用 primary-foreground；组合消息行、分页与贴底滚动；文件打开和图片读取保留设备引用。助手消息的页脚位固定在底部：流式中是已用时，结束后是时间与用时。
- `attention.ts`：保存会话待响应状态与提醒队列。
- `composer.css`：输入框、附件、能力菜单和专家标识样式；普通与设计任务共用靠左的操作栏和靠右的发送按钮，导入 composer-layout；窄栏收缩阶梯按信息价值分档，思考深度和菜单说明文字先收，专家名次之，授权文字最后。
- `composer-layout.css`：编辑区、顶部内容行、画布外观和缩略图布局；顶部内容正常占位，新建设计任务保留项目选择底栏，已有设计会话隐藏底栏；展开面板与遮罩共用内容区边界。
- `connection.ts`：维护连接纪元与指数重连排期，使过期响应失效。
- `conversation-outline.css`：对话导航轨与轮次列表的布局样式。
- `design-next-step.css`：设计后续动作菜单的布局样式。
- `design-resource-picker.css`：设计资源检索与选择面板样式；按输入卡片宽度切换文字和图标入口。
- `design-system-catalog.ts`：读取内置设计系统目录。
- `design-system-zh.ts`：提供设计系统名称与分类的中文映射。
- `duration.ts`：一轮用时的本地化文案，只取最粗的两档单位，为零的档位省略，不足一秒单独说。
- `drafts.ts`：缓存按账号与会话隔离的草稿；保留本机上传源或执行设备文件引用，经注入入口保存。
- `execution-trace.css`：助手执行过程与工具步骤的展示样式。
- `hooks.ts`：定义会话与其他 feature 的协作回调，由 app 组合根接线。
- `initial-design-preferences.ts`：组装设计资源偏好，并按账号与会话保存偏好。
- `interactions.ts`：按会话排队展示审批与提问；制作问答先保存可信确认再提交版本化持久回答，保存与提交期间去重，失败保留问题供重试；旧撤回不关闭新请求，自动断线只放弃等待。
- `InteractionCards.tsx`：审批与提问卡片；按服务标签展示审批工具摘要；正文加载和失败时只显示等待或重试，提问按交互版本重建选择状态；制作问题显示真实产物详情，验收未就绪不能确认采用，等待异步保存且错误原位可重试。
- `media-preview.ts`：从成功的媒体工具调用提取安全路径，通知预览订阅者。
- `mention-query.ts`：解析与补全输入框中的文件引用，生成消息中的引用片段。
- `mention-search.ts`：防抖查询文件候选，缓存结果并隔离过期响应。
- `message-blocks.ts`：将相邻思考与工具调用合成执行过程块，保留正文顺序。
- `message-metadata.css`：消息日期、时间、用时与消息操作的展示样式。
- `outline.ts`：构造轮次列表与导航点，并计算当前轮次和历史分页位置。
- `pending-messages.css`：待发送队列的折叠、编辑与排序布局。
- `session-groups.ts`：按项目、置顶与时间分组会话，隔离归档和子代理会话。
- `session-results.css`：会话产物与文件摘要的展示样式。
- `session-status.ts`：统一会话标记优先级、状态展示与项目状态汇总。
- `skill-commands.ts`：解析输入开头的技能命令，按命令名、显示名和说明筛选候选并合并内置命令。
- `steer-wait.ts`：筛选待接收补充指令，并判断等待原因。
- `store.ts`：协调连接、历史与配置；远程断线保留执行状态，输入持久受理；远程设计只读历史；新建请求遵循宿主设计能力开关。
- `queue-reader.ts`：合并队列修订通知，串行追上最新快照；断线与视图移除后丢弃旧结果，读取失败允许重试。
- `history-refresh.ts`：合并超大正文刷新通知，等待当前导航完成；旧历史只标记新消息，刷新失败不无限重试。
- `history-buffer.ts`：限制会话及窗口的回放事件条数和 JSON 字节，记录被移出事件的修订；快照必须覆盖缺口才能应用。
- `state-reader.ts`：合并状态大字段读取，按字段过滤迟到值；历史页覆盖缺口，账号和视图切换清理等待。
- `state-events.ts`：状态通知编排、子会话摘要与完成提醒；详情回放不产生执行完成事件。
- `streaming-updates.ts`：批量应用有序文本增量；限制后台窗口的待显示条数，工具或状态更新前可以立即刷新。
- `style-card.ts`：根据设计状态与问题判断风格选择卡片是否显示。
- `subagent.css`：子任务列表、执行步骤与子会话弹窗的展示样式。
- `thinking.ts`：将模型能力转换为可选思考档位，并恢复或归一化模型偏好。
- `transcript.ts`：合并会话通知、消息与历史页，保持顺序和对象身份；通知里的回复起点和状态通知里的用时按 id 补到已有消息上；消息分片兼容路径保留协议全部六种画布节点引用，包含文本白板和媒体工程，忽略未知类型。保留设备文件引用。
- `types.ts`：定义会话摘要、执行标识、转录视图、历史区间与待响应请求类型。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
