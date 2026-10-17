# apps/web/test/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `media-project-export-jobs.test.ts`：页面外导出任务的工程快照、重复任务拦截、进度单调与节流、会话隔离、显式取消、写入阶段保护、失败重试；后台导入保留选区及撤销历史，普通导入仍选中新节点。
- `media-project-export-status.test.ts`：容器外标题状态标签、缩远折叠、进度不重挂播放器或打断悬浮预览、事件隔离、写入保护、失败原因与重试、本地/画布结果的显式操作。
- `media-project-export-status.browser.mjs`：手动真实浏览器回归，加载实际画布 DOM 与生产 CSS，复现旧标题状态被单选工具栏遮挡；校验单选/未选中、工具栏上下切换及缩放时状态可见且不挡预览，截图输出至临时目录。

- `media-project-canvas-export.test.ts`：超过 30 MiB 的文件按有序小块传输，校验字节散列不变、不重编码；取消、传输/提交失败回收未完成上传。

- `media-project-export-ui.test.ts`：本地/画布共用预设与自定义设置、工程坐标下文字等比缩放、顶部紧凑导出进度的阶段/百分比/无障碍语义与取消操作、本地保存和画布写入完成前保留98%进度、允许返回画布并继续任务、再次进入恢复同一进度、取消保存及失败提示。
- `helpers/media-project-export-mock.ts`：离线逐帧解码/编码替身，记录时间戳、提交顺序与资源释放，支持延迟解码和背压。
- `media-project-effect-parameters.test.ts`：效果参数/GPU 状态隔离与控件操作；原版效果分区顺序、折叠默认值、复杂能力禁用，画中画11预设、高亮容差、高级控制和恢复默认，以及预览/保存/撤销/导出坐标。
- `media-project-adjustments.test.ts`：原版像素位置与适配后对齐、cover 移动保留完整素材、圆角遮罩、文字样式真实预览及绘制、单步撤销重做与保存；校验字号、行高和字距范围。
- `media-project-adjustment-export.test.ts`：逐帧提交、60fps 尾帧、音轨裁剪、预处理与音高修正即时取消；共享任务继续完成也不能恢复已取消导出。
- `media-project-export.test.ts`：桌面原生二进制保存等待、取消/写入失败不回退浏览器下载、浏览器 Blob 下载与延迟释放；WAV 编码、进度单调、字幕坐标与中文标点换行、取消监听清理及迟到任务失败的处理。

- `accent-color.test.ts`：验证主题色清单与 theme.css 色值、中英文名称一一对应，Tailwind 映射与兜底存在，填充、悬停与页面主色在两种模式下的对比度，默认墨色与 preset 一致，以及设置色块写入偏好并同步到根元素。
- `text-whiteboard.test.ts`：真实富文本预览/编辑/Markdown 保存、历史草稿恢复（隐藏旧数据开头空容器及纯空白版本、从实际文稿按保存时类型独立编号为「想法 1、故事方案 1、故事方案 2、剧本 1」等，单份也带序号、缺失阶段按想法、跨阶段往返不重置同类计数且保留原顺序时间；仅有空占位时隐藏入口，不删除数据且保留后续主动清空版本）、旧纯文本兼容、恶意标记不执行、并发文稿更新阻止覆盖；来源变化不展示同步或上游状态提示，正常迭代不要求额外操作，仅保留当前文稿并发写入的冲突保护；卡片只展示正文/空白文案、不放操作按钮，工具栏无重复编辑按钮，不显示双击编辑提示，初始化或只读状态切换不误标为未保存；以真实编辑器文档基线验证空稿、非规范 Markdown 与旧纯文本在相同文档替换、撤销回原稿、恢复相同历史时不误报退出确认，也不为无改动保存重写格式；真实画布双击进入独立白板，覆盖指针捕获重定向至视口与最上层遮挡，锁定/处理中不进入，加载卡片真实样式验证正文维持指针穿透；删除、工具/平移/缩放和撤销重做不泄漏到画布，Cmd+S 只提交文稿；所有流程按钮直接调用异步发送接口，连点只发一次、发送中禁用、失败可重试，白板先保存后发送、失败不关闭且自己的成功保存不误报并发冲突。
- `text-workflow.test.ts`：新建文本容器与图片在不同视口/缩放下尺寸一致、正文适配字号、逐阶段确认请求、读取最新节点、剧本与分镜之间插入视觉设定且出图是视觉设定上的旁路动作、每镜独立容器且按来源和镜号复用、逐镜创建传来源 ID 并继承原剧本尺寸字号、不自动生成媒体、下游来源变更提示；剧本和分镜入口统一每段/每镜 4–15 秒整数，提前安排完整可演内容且合计满足整片目标，不默认生成后裁短、不过早输出分镜；具体模型/模式/分辨率合法档位仍取交集，并验证每镜只写一个时长且分镜/提示词/单镜请求一致、不提供特殊裁取例外、旧稿两套秒数先修订确认、完整对白/动作/终点和整片预算，不复制静态模型时长表或机械固定镜数。
- `text-whiteboard-preview.html` / `text-whiteboard-preview.tsx`：真实白板组件的独立浏览器预览，样例文稿不调用模型。

- `account-section.test.ts`：回归场景包括：退出登录过的账号当场标出来，点它走的是重新登录。
- `acp-connection.test.ts`：回归场景包括：the client reaches the runtime over WebSocket, negotiates message snapshots, and reports a remote close once。
- `acp-timeout.test.ts`：回归场景包括：request timeouts follow the method policy。
- `attachment-image.test.ts`：回归场景包括：thumbnails load once revealed and open the viewer; chips read on click and open it, or report why they cannot。
- `auth-servers.test.ts`：验证手动地址规范化、空值与历史账号地址回填，不默认选择固定服务器。
- `billing-panel.test.ts`：回归场景包括：the real billing panel expands precise records, shows stale balances, and offers reauthentication。
- `billing-preview.html`：账单界面浏览器预览的 HTML 入口。
- `billing-preview.ts`：装配账单界面预览数据与组件。
- `billing.test.ts`：回归场景包括：credit display preserves all six digits, signs, large values, and zero。
- `branding.test.ts`：验证品牌请求合并、服务器隔离、防抖、失败立即重试、网络恢复与标题同步。
- `browser-control-preview.html`：系统浏览器连接界面预览的 HTML 入口。
- `browser-control-preview.ts`：装配浏览器连接界面预览；经 MCP 提供会话状态和变化通知，ACP 提供资源开关。显式打开个人浏览器面板，不跟随内置浏览器默认值。
- `browser-control-ui.test.ts`：回归场景包括：connecting opens installation, and checking queries the host without claiming an unconnected browser is ready。
- `browser-export-pptx.test.ts`：图片版和可编辑版对超限图片使用受保护文件链接，验证渲染、打包及下载；源页面根节点为 section.slide 时仅导出顶层包装页，链接失败明确终止而非丢图。
- `browser-pane.test.ts`：回归场景包括：design preview refreshes stay on the preview tab while the user edits a new tab address。
- `browser-preview.test.ts`：验证预览资格由画布产物决定，排除隐藏、草稿和空图片。
- `browser-state.test.ts`：回归场景包括：delayed status from the previous runtime cannot restore its browser connection。
- `container-placement.test.ts`：验证新建容器的视口边界与缩放布局、图片和视频默认尺寸一致，以及 1%–5% 缩放下共用 4096px 实际边长上限且输入框组合不越界；覆盖容器标签宽度与堆叠。
- `canvas-lock-isolation.test.ts`：覆盖七种节点类型及空容器、GIF、图片序列、PPT、音视频工程变体；全部锁来源按节点/会话隔离及 HTML 草稿隔离，210 组忙碌目标与空闲节点的真实指针拖动及撤销；验证媒体/HTML 工具栏只根据自身实际锁禁用，音频分离、GIF 分帧、视频截帧可跨容器并行且失败/完成只释放自身状态，旧截帧不关闭新弹窗，同名节点跨会话独立。
- `canvas-appearance.test.ts`：回归场景包括：canvas appearance persists per session and ignores invalid values。
- `canvas-selection.test.ts`：所有容器类型共享选中/编辑描边，类型阴影和样式导入顺序不覆盖选框；水印、分组/工程/序列拖入及拒绝、空容器虚线、框选、裁剪/切片、字幕、钢笔和擦除光标避免随画布缩放变粗。
- `canvas-selection.browser.mjs`：独立运行 `node apps/web/test/canvas-selection.browser.mjs`，使用 Playwright Chromium 或系统 Chrome，验证 10%–800%、DPR 1/2、正反样式顺序下的真实 CSS；截图逐像素检查全部容器的 1px 选框与钢笔 2px 路径，真实进入全屏验证字幕线宽重置，不依赖仅检查 CSS 字符串。
- `canvas-activity.test.ts`：验证节点活动快照恢复和乱序保护，运行节点拒绝修改且空闲节点的撤销/重做可用，Agent HTML 写入按实际路径关联，不锁只读工具或当前选区；并发创建与异步生成保留无关节点改动和用户新选区；迟到旧响应不撤回编辑期间用户已保存的内容；`changed` 通知重建选区对象不算用户切换选区，生成完成仍选中新结果。
- `canvas-context-menu.test.ts`：验证单选/多选菜单及平台文件管理器文案；会话回复不锁定普通节点或显示全局提示，实际运行/锁定/处理中的节点仍受保护，节点完成立即解锁且不猜测空容器；移动空闲文本及混合多选途中成员变忙取消操作，文本无独立文件时 Finder 入口置灰。
- `canvas-navigation.test.ts`：验证网页原型长页面按宽度/首屏适配、生成变长不缩小、手动滚动及视口变化不抢镜头、「合适」恢复首屏且幻灯片/混合海报不受影响；验证 Agent 修改已有节点位置/尺寸后自动适配、不停留在占位阶段的 100%、启停/内容/点选不缩放、本地拖拽与手动视图保留，以及小地图的运行中节点波纹与已完成节点标记；验证尺寸差异不丢失任何未隐藏节点、全部节点共用真实等比例投影、生成的大视频仍可点击聚焦且不修改视频引用、总范围随实际节点变化，以及单个大容器仍正常显示。
- `capabilities.test.ts`：回归场景包括：tool calls go through the runtime proxy with the local token and return structured results。
- `composer.test.ts`：验证草稿、附件、提交、权限、补全与队列编辑，复用共享输入框夹具。
- `composer-layout.test.ts`：验证输入行数、附件样式隔离和展开布局；普通、画布及视频外观的新建任务在收起和展开时均保留项目入口，已有设计会话仍隐藏底栏；Escape 按菜单、展开态、编辑、停止顺序退出，长按不连续触发。
- `connector-context.test.ts`：回归场景包括：only one valid credential is automatic; explicit selections never fall back；连接按连接器 ID 的服务键归并，快照按引擎服务名对齐，超长工具名标出原因。
- `connector-enablement.test.ts`：验证设置与 composer 的凭证引导和目录同步；用真实仓库检查有效默认值、取消和重试，切换账号或页面时取消。
- `conversation-outline.test.ts`：回归场景包括：outline entries put the whole-session list first, append unknown local user messages and keep their identity。
- `create-project-dialog.test.ts`：回归场景包括：a project folder can be typed without a native picker and only the suggested name follows the path。
- `crop-geometry.test.ts`：回归场景包括：crop presets preserve their visual ratio on portrait images。
- `prepare-skill-command.test.ts`：验证 `/` 选中未启用、未下载技能时的启用目标、按需下载、命令名读取与失败提示。
- `pen-geometry.test.ts`：回归场景包括：钢笔锚点、控制柄与贝塞尔闭合路径。
- `design-artifact-preview.test.ts`：回归场景包括：HTML preview defaults to page keyboard input and enables slide keys only explicitly；网页原型发布保留相对图片/CSS 资源与跨页链接，不因图片内联超过 2 MiB 发布上限而停留空白页，幻灯片 srcDoc 与侧栏对超限图片使用受保护文件链接；同页修改和手动刷新在异步发布完成后显示实际新版本；读取/发布失败显示原因、仅显式重试、刷新失败不冒充旧成功、跨会话和迟到错误隔离；网页原型与 PPTX 任务入口可选，视频任务保留展示但置灰禁用，点击不切换分类。
- `design-canvas-groups.test.ts`：百镜分组、平级范围过滤与成员引用、撤销/重做、整组移动/复制/删除；真实画布右键分组、卡片进入、组内编辑与新建、框选隔离、父镜头恢复、右键菜单与点卡片标题两种重命名（回车/失焦保存、Escape 放弃、忙碌时标题不可点）、删除确认、取消分组，以及另一端取消分组时安全返回；已有组接收单选/多选拖入与右键移入、缩放平移下落点高亮、保留相对排布/追加位置、数量更新而不自动进入、一次撤销/重做、目标组途中变忙保护、Escape/pointercancel 不入组，以及来源/目标组忙碌时阻止提交和撤销；组内拖到面包屑高亮并提示「松手移出分组」后移出、右键「移出分组」、落到卡片右侧并保留相对排布、连续移出顺延而不叠在一起、移出后清空选中、一次撤销还原归属与位置，以及来源组忙碌时不高亮也不提交、全部移出后保留空分组卡片。
- `design-canvas-layers.test.ts`：失败提示的屏幕固定字号/控件高度、放大与缩小时的精确逆缩放、窄容器图标模式、重试复用主体描述、关闭保留图片及锁定重试禁用；回归场景包括：asset sidebar uses design-aware labels and hides internal workspace files；双击容器正文或被指针捕获重定向到视口的节点坐标不打开创建菜单，空白处仍可打开菜单；仅图片与网页原型容器（HTML）入口可用、点击触发创建并关闭菜单，视频容器、视频工程、音频工程及文本容器保留但置灰禁用，点击不触发创建也不关闭菜单；空画布在 Agent 运行期间不显示生成占位、只显示创建提示，无论是否已选设计类型。
- `design-canvas-audio.test.ts`：验证音频波形与非破坏性剪辑；播放测试等待 Blob 地址创建完成后检查 MIME、媒体地址与播放操作，不依赖单次定时器。
- `design-canvas-processing.test.ts`：验证发送前多选同步顺序；消除背景、分层、高清、修复和智能消除只锁定处理副本，读取/写回均针对副本，原图可移动及撤销/重做；处理成功或失败都保留原图新位置且只释放自身锁，不清除原图后来发起的任务保护。
- `design-canvas-generation.test.ts`：验证用户选定模型与参数直连、不重复提交、逐会话/节点生成状态及完成、失败、账号重置清理、并发节点合并及撤销；视频失败原因和重试进度按容器隔离、手动重试原请求、锁定/删除节点禁用及迟到进度/错误隔离；加载/重连恢复图片和视频任务、不重复恢复、终态及模糊提交不自动重提、账号重置隔离迟到加载；显式重试携带 retry 标志，已完成应答丢失后只取回结果、不重复提交；视频查询超时后仅恢复持久任务、连续超时仍不重提、最终完成回填，未确认任务不自动续查，等待期间账号重置/锁定/删除停止续查，明确失败终止自动查询；已受理任务查询异常保留未确认状态，手动继续仅调用恢复接口。
- `design-canvas-resync.test.ts`：回归场景包括：after the notification stream comes back the page reads the canvas the agent changed meanwhile and hands the selection back。
- `design-canvas-image.test.ts`：验证输入框及底栏滚轮隔离画布平移/缩放且保留原生滚动（含 Ctrl/Meta），验证比例设置与参数提交、按容器真实宽高而非模型默认值显示比例、模型异步加载及尺寸/节点变化同步、像素取整容差、非标准比例近似标记与清晰度约束；模型入口悬浮提示写明「图片模型：当前值」、面板一行一个且当前模型带对勾，目录里没有图片模型时模型入口与分隔线都不渲染、不写「默认图片模型」占位；读取比例不修改容器。
- `design-canvas-image-load.test.ts`：验证真实 HTML 画布节点对内嵌超限图片使用受保护文件链接及对应 CSP；验证空画布手动缩放/平移后首次收到生成节点恢复适配、后续手动镜头/撤销重做保留，已有画布异步加载不误判为空画布；验证仅网页原型启用按宽度适配、滚轮查看后续内容不缩放或修改节点；长网页工具栏滚动时保持可操作、页面完全离屏隐藏且其他类型布局不变；真实 iframe 编辑正文滚轮接管画布、横纵平移、鼠标锚点缩放、重复加载不重复转发和退出清理；验证图片容器空白提示随 empty 状态而非名称变化、生成后移除占位文字，以及双海报未选中时预留输入框、HTML 在不同视口的紧凑适配且不影响幻灯片/混合海报、不修改已有节点尺寸，以及合成缩略图优先、错误回退、重新合成刷新与下载原图。
- `design-canvas-image-download.test.ts`：验证超预览上限的原图 Blob 可导出各格式，保留裁剪、旋转、翻转和透明度，及时释放临时地址。
- `design-canvas-svg-download.test.ts`：回归场景包括：SVG source is downloadable without rasterizing or renaming another image。
- `video-preview-dialog.test.ts`：验证预览弹窗沿用画布弹窗背景、宽度按画面比例收缩且尺寸不按整窗定宽高；打开即加载容器原片并显示播放条，画面就绪后自动播放一次、用户暂停后不再抢回，容器换成新源后重新自动播放，浏览器拒绝自动播放时静默停在首帧不报错；空格播放/暂停、Escape 关闭且快捷键不外泄、Tab 在弹窗内首尾循环、关闭后恢复原焦点；图片时间轴按时间轴播放器自动起播并支持空格暂停；调色节点复用调色播放器且同样自动播放与显示播放条，已保存的水印和字幕照常叠加，悬浮不再触发画布上的静音预览。
- `video-frame-dialog.test.ts`：验证截帧弹窗只有播放头而无裁剪手柄、未选遮罩与起止时间字段，元数据加载前不能确认，点击/拖动时间轴与方向键（Shift 精调）定位并限制在原片范围内，预览播放、结尾停驻与播放失败提示，以及缩放刻度密度、键盘焦点限制与关闭恢复焦点；
- `video-trim-dialog.test.ts`：验证画布内音视频弹窗使用父容器网格/百分比约束而非整窗尺寸，以及黑色可见双端手柄与宽命中区域、相对拖动不跳变、交叉边界限制、取消拖动、键盘精调、原片完整定位与新边界预览、起止秒数输入与保留时长、移除设为边界和重置按钮、选区播放与尾帧停留、纯图标播放/暂停切换及点击/空格播放默认开启声音、播放失败、焦点限制/恢复、真实时长及长视频刻度密度。
- `video-subtitle-timeline.test.ts`：验证字幕片段移动、边界调整、裁剪时间映射、播放定位、添加字幕、锁定和异步视频时长加载。
- `subtitle-editor-geometry.test.ts`：覆盖 400×400/320×360 短窄画布与超大节点，确保时间轴确认区和可滚动参数面板留在视口内；验证视频与字幕面板在横屏/竖屏/窄视口中的组合居中、工具栏避让及平移缩放时跟随定位。
- `design-canvas-subtitles.test.ts`：验证高 DPI/超大布局下位图按实际显示尺寸采样、暂停缩放重绘和 4096/400 万像素预算，同时保留布局命中坐标；验证画面内编辑、双击及 Enter 进入编辑时自动聚焦但禁止滚动祖先容器、缩放下拖拽定位、时间轴拖动/键盘排序与逐条删除、右侧编辑选中字幕参数及一键去除全部字幕草稿、同步清空选择与画面预览、空列表/锁定/保存期间禁用、相邻选择及清空与重新新增、中文换行、裁剪前后时间映射、保存失败保留草稿，以及字幕烧录与音轨/调色共存。
- `design-canvas-color.test.ts`：覆盖 GPU 预览源纹理降采样、全分辨率导出硬件超限拒绝和上传错误不静默输出；验证 21 个调色参数、中性默认值、3D .cube LUT 解析与错误处理、实时预览/原片对比/重置/显式保存及资源释放，以及调色弹窗画面下方常驻单行播放条、分离时间显示、裁剪定位、播放暂停、音量和全屏，短时长元数据更新前不误暂停或归零、真实裁剪终点暂停、原片/调色共用范围与原生结束后不反复重播。
- `video-material-preview.html` / `video-material-preview.tsx`：真实视频生成输入框与素材浮层的浏览器预览，包含默认标题的 Markdown 文稿、长标题、长图片列表与 `?empty-images` 空图片状态，不调用媒体模型；用于桌面、窄屏和矮窗口下检查 Portal、碰撞翻转、独立滚动及焦点返回。
- `design-canvas-viewport.test.ts`：验证图片/视频编辑器随容器拖拽和平移且适配预留实测高度；验证画布内文本、数值、选择和富文本输入控件隔离普通及 Ctrl/Meta 滚轮，同时保留原生行为。
- `design-canvas-video.test.ts`：验证输入框及底栏滚轮隔离画布平移/缩放且保留原生滚动（含 Ctrl/Meta）；模型入口悬浮提示写明「视频模型：当前值」、面板一行一个且当前模型带对勾，目录里没有视频模型时模型入口与分隔线都不渲染、不写「默认视频模型」占位；验证真实 Popover Portal 挂载脱离输入框裁切区域、文本/图片分组及摘要/类型图标、默认/空标题从正文首行兜底且保留自定义名称与原文、Home/End 键盘定位；验证视频素材选择器从画布读取非空文本及图片容器、脚本附件标签与补充说明分离、重复选择取消与移除附件保留输入、仅附件生成与 Markdown 正文快照提交、合并字数计数及超限阻止直接表单提交、模型上限变化保留附件并阻止超限、生成失败保留及成功清空、超长提示且不截断、仅选择图片时切换生成模式、脚本与参考图混合提交、参考图满额仍可添加文本、首尾帧模式添加脚本及独立尾帧配置、纯文生模型的文本选择、锁定/提交禁用和 Escape/外部关闭；验证统一「字幕」入口与移除「字幕消除」占位工具、拖大容器过程中、松手及尺寸保存回传后均保留镜头、不产生视觉回弹，时间轴跟随视频底部且参数面板不压住时间轴、一键去除仅修改草稿/取消恢复/应用只清空字幕而保留原视频；验证剪辑、水印、字幕、调色参数面板互斥、后开的关闭先开的；验证工具栏保留标题/预览/剪辑/字幕/调色/音频分离/更多，预览紧邻标题之后且不在更多菜单重复，有画面时打开预览弹窗、打开前先停下画布上同一容器的播放、关掉后不残留弹窗，残留原片的空容器仍置灰并说明原因，打开调色会收起预览弹窗，音频分离紧邻更多之前且不在菜单重复，水印/截帧及原有历史和删除入口在更多菜单，无历史时不显示历史分组或占位项，文件管理器入口只在右键菜单；验证剪辑/水印/音频分离/截帧/预览的细线 SVG 图标（剪刀、印章、分离音符、取景框、取景框中的眼睛），截帧先打开时间轴弹窗再由播放头决定落到右侧图片容器的名称/位置/数据（沿用视频容器当时的宽高，分组视图内必须带上 groupId）、取帧期间确认按钮显示进行中且不可重复提交、取消不落图、图片时间轴缺少原片画面时置灰并说明原因，预览有画面时打开只读弹窗且不写回节点；验证取帧按播放头定位、加载前声明 CORS、整帧等比绘制不裁剪不拉伸、超限按长边缩小、时间越界取尾帧并释放解码器，以及媒体既不报错也不推进时由 30s 超时结束并摘掉残留回调；验证视频容器内具体失败原因的纯文本显示、手动重试、锁定禁用、跨会话隔离与自动重试状态，以及恢复查询、查询超时等待复查、结果未确认与继续查询的准确文案；水印样式设置的下拉显示与选择、颜色/透明度同框编辑、部分输入与百分比边界、旋转实时预览与显式应用；平铺水印按真实文字/旋转包围盒预留间距，严格按设置字号重复覆盖全画面，不做固定 1080 基准缩放，覆盖字号保持及修改后生效、零间距、长中文、字体变化/异步加载、阴影与多视频独立图案；水印单个/平铺模式切换、九宫格单选与间距草稿保留、普通/调色画面的九向位置预览、应用与重新打开恢复及旧水印默认居中；水印配置在宽画布位于视频右侧、顶部对齐与常规等高、视频与面板整体水平/垂直居中、自动聚焦文字时禁止滚动祖先容器、目标高度缩短到原来的 2/3 及视口自适应、生成输入框隐藏/恢复和草稿保留，普通/调色视频共享播放条的悬浮与键盘可见性（含未选中容器，内容层不按选中状态关闭指针事件）、静音预览接管、播放暂停、裁剪进度/时间及保留字幕/水印的全屏，开始生成立即隐藏输入框且不卸载或丢失草稿、生成完成后恢复；生成中切换会话/重新挂载的动效恢复及输入框保持隐藏、同名节点会话隔离、直接生成完成后的动效和提交禁用解除，视频默认紧凑适配与未选中时预留输入框、空状态图标/文字的固定屏幕尺寸、调色入口与取消/应用、视频工具、隐藏暂未支持的高清补帧入口、非破坏性裁剪历史、文生视频/首尾帧/参考图的显式参数提交及失效模型不自动替换；验证图片素材带上画布目录前缀且排除空容器，参考图卡片只显示缩略图、首尾帧槽位只留槽位角标（容器名只留在悬浮提示与无障碍标签里，不在缩略图上叠字），换模型时保留新模型仍支持的已选图片、只有换成不支持当前生成方式的模型才清空画面选择。
- `design-chat-dock.test.ts`：回归场景包括：clicking the chat dock button reveals a grip that can move the panel。
- `media-project-page.test.ts`：验证工程独立路由在工作台壳层外，直接进入并行加载设计状态与画布且不请求聊天历史，会话视图/列表缓存命中时不等待后台请求，刷新不清掉草稿、失败不卸载已打开编辑器，无缓存失败显示原因；草稿阻止返回/后退及刷新误丢，保存失败保留编辑内容，保存成功留在页面，放弃修改不落盘，缺失工程可返回画布，画布错误位里的生成等操作级失败不拦工程打开；画布导出使用分块写入凭证，超过 30 MiB 的视频/WAV 不走外部上传限额，保留原工程草稿与分组归属；返回画布不取消导出或因导出伪装成脏草稿，后台导入不抢选区，关闭应用时仍提示进行中的任务。
- `media-project-persistence.test.ts`：验证 Cmd/Ctrl+S 保存而非分割、输入框内保存与失败重试、效果和转场重开保留、未修改草稿跟随外部更新、已有修改时阻止旧草稿覆盖新工程，以及保存回传不清掉等待期间的新编辑。
- `media-project-player.test.ts`：验证画布视频工程悬浮静音循环预览（视频与背景音轨同时静音）、移开原位暂停与再次进入继续、画面与控制条之间移动不中断；手动暂停和定位不被鼠标移动抢回，主动播放恢复声音且不受移开影响，工作台、音频工程、空工程及触屏进入不自动播放；验证工作台播放条把进度条单独放一行铺满，读数、跳开头/播放/跳结尾与右侧音量、分辨率、缩放、全屏各就各位，预览缩放菜单向上展开以免遮住时间轴，时间轴工具栏不再重复放全屏；跳结尾让进度条与读数一起到头；分辨率读数用工程容器尺寸、改了就进草稿并随保存把新尺寸交给 `onConfirm`（保存后不再算未保存）；预览缩放只缩放舞台、预览音量乘上片段音量且静音只作用于这次预览；音频工程保留播放与音量但不给分辨率入口；舞台按工程比例装进可视区（`fittedMediaProjectStage` 的取值在 `media-project-tools.test.ts` 里单测，量不到可视区或工程没尺寸时返回 undefined 让舞台铺满）。
- `media-project-tools.test.ts`：验证工作台全宽布局与常驻素材库、原生滚动不被拦截；片段选中后不再弹出右侧片段属性面板（选中态由片段自身与读数体现），分割/删除/保存只改草稿；工具栏撤销/重做只保留单一历史来源，添加轨道菜单只建一条轨道并自行收起，拖动片段的吸附可关闭，开启时对齐相邻片段边界，空格/S/Delete/⌘Z 快捷键生效但在输入框内不拦截，缩放、素材库开关与快捷键说明保持同步；文字面板「添加文本」创建文本轨道，「添加字幕」导入字幕文件并创建字幕轨道；预览中的文本片段单击选中、双击进入 contenteditable 直接编辑，选中态显示四角缩放控制点与旋转手柄，失焦或变形保留一条撤销记录（按画面上渲染的内联样式核对，且片段插入在播放头位置）；选中片段后拖动两端手柄裁剪时长（音视频同步素材入出点并受素材首尾限制，静帧与文字时长自由，一次拖动只留一条历史），方向键微调不会被边界原位吸住，锁定轨道不给手柄；音频条目的波形按片段自己的素材区间切片（整段素材只解码一次，拖动裁剪后交给波形的区间跟着变），区间不足一格也不空掉；快捷键说明写明「拖动片段边缘裁剪」「拖动片段移动」；打开工程时素材库不从画布铺开素材，画布容器只在「添加媒体」弹窗里挑，空白图片与空白视频容器两处都不出现，已填充的容器在弹窗里选中后才会落到时间线；页签为「媒体 / 文字 / 图形 / 效果 / 转场 / 调整」，无「音频」页签，末尾「调整」置灰不可点，空库显示居中的「尚未导入媒体 / 拖拽文件到此处或点击导入 / 导入媒体」；播放时钟只在高频订阅与离散定位之间分层通知（`tick` 不惊动编辑器，`commit` 让编辑器跟上），相邻片段在 3 秒预加载窗口里保持挂载（切点不重建媒体元素、离屏只切可见性），工作区限时地址按会话与路径只请求一次；片段本体可直接拖动排布：拖动中只有当前片段视觉层跟手，原位显示虚线占位，邻居不跳动；松手时按 8px 折算吸附，空白区域自由落位，与其他片段重叠时交换位置；一次拖动只落一条历史，落点限制在时间轴可视范围内，位移不足 4px 仍当点击，且保留 clips 数组顺序，不能因时间轴排布改变素材库顺序，锁定轨道不接受拖动。
- `media-project-source-picker.test.ts`：验证素材来源识别与选中确认：支持的扩展名判定、媒体时长读取与取消、视频缩略图懒加载与错误兜底、悬浮操作按钮只影响素材库视图、可重新导入、未确认不导入，以及批量导入中失败项保留重试且成功项不重复添加；素材库默认空着并从时间线片段出发，画布容器只在「添加媒体」弹窗里作为「画布素材」出现、选中后才进工程；图形面板只列 SVG 并标为图形，弹窗只留「全部/图形」筛选、本地上传只收 SVG，非 SVG 本地文件被拒绝且确认前不导入；素材库的纵向滚动条在侧栏留白内显示，预留覆盖式滚动条间距并稳定传统滚动条占位，不压住网格/列表卡片；素材库保留搜索行并可在网格 / 大图 / 列表三种视图间切换，有素材时第一格是导入磁贴；拖入本地文件会在悬停时高亮素材库、松手后交给弹窗暂存并勾选，确认前不写工作区，关掉弹窗再打开不带上一批拖入的文件；音视频卡片可试听/预览（图片与图形不给键），点击才开始取限时地址，播放中封面底边走进度、边框转强调色，一次只播一个，换卡片、播完、移除或卡片不可见都自动停。
- `media-project-effects.test.ts`：验证效果目录按参考图分组且 kind 唯一、切换效果按目录排序并可重复点击移除、强度写入时有界；验证效果映射到共享调色与着色器通道时无效果不改动默认调色、黑白放在最后不受叠加顺序影响；验证效果面板的分组渲染、搜索按名称与描述过滤、禁用时给出原因且卡片不可点击。
- `media-project-transitions.test.ts`：验证转场目录与参考图一致且 kind 唯一、切换类型保留已调时长；验证转场只绑定同轨道紧邻的前一片段（中间有空隙不算相邻），窗口受两侧较短片段限制；验证过渡曲线端点与越界夹紧、淡入淡出在中点达到峰值；验证渲染状态在转场期间让前一片段延长显示、淡入黑场改用遮罩而不额外淡出；验证面板的搜索、应用、清除与禁用原因。
- `media-project-sources.test.ts`：验证画布容器转工程片段：视频与音频容器保留裁剪区间、图片容器按静帧进入视频轨、空视频容器和空白图片容器（`empty` 占位图）以及文本/工程节点都不进入选择器、未填充的空白图片容器也不能被拖进工程、音频工程只收音频而视频工程收视频与图片、追加落到第一条未锁定同类轨道末尾并刷新总时长、锁定音频轨不被写入、超出 16 条轨道上限时原样返回，以及工程容器内容层保持可命中且只有播放控制条拦截按下事件。
- `media-project-filmstrip.test.ts`：验证时间轴胶片条按秒排帧：宽度够时一秒一帧（4 秒排 4 格、4.5 秒排 5 格、20 秒排 20 格），窄到每格不足 24px 时按秒级阶梯拉长取样步长、极窄片段只留一帧，还没量到宽度时按兜底宽度排帧，同一缩放档内宽度变化不改排帧、取样点均匀落在片段自己的素材区间内且不越出片段；验证连取多帧先声明 CORS 再加载、按时间点顺序定位、越界取尾帧、每取到一帧立即回调、帧图按长边等比缩小不裁切、整条取完释放解码器，取消时立刻以 AbortError 收工并摘掉残留回调；工作台上 4 秒视频片段排 4 格、取帧回来之前先显示单张缩略图，音频片段仍走波形。
- `media-model-picker.test.ts`：验证会话输入框媒体模型入口的固定文案「媒体模型」，悬浮提示按会话选择或目录第一个回显当前生效的生图与生视频模型（未就绪模型不进目录），面板生图/生视频分组且一行一个模型、选中项带对勾、不再有「跟随默认」项；选中即收起并写本机界面状态与会话元数据，新建任务只上报给父组件，宿主关闭设计或没有可用媒体模型时不显示入口、只配一类时提示与面板也只列这一类且不写「未配置」；入口与相邻工具共用同一套工具栏按钮样式（悬浮、展开有灰色高亮）。
- `design-help-menu.test.ts`：回归场景包括：canvas help button opens the guide menu。
- `design-next-step.test.ts`：回归场景包括：web prototype next steps expose the complete follow-up catalogue。
- `design-resource-picker.test.ts`：回归场景包括：creation picker opens a compact dropdown and closes on outside click or Escape。
- `design-state.test.ts`：验证未指定设计类型时保留画布，缺少画布时不创建设计状态。
- `design-surface-switch.test.ts`：验证单一内置浏览器租约、可见状态上报及用户切换；检索通知不主动展开，迟到通知不能覆盖用户关闭；搜索结束与画布更新不擅自收起浏览器。
- `diagnostics-section.test.ts`：回归场景包括：diagnostics keeps data paths in the expandable environment section。
- `disconnected-banner.test.ts`：回归场景包括：the disconnected banner shows the reason, a countdown to the next attempt, and a manual retry。
- `drafts.test.ts`：回归场景包括：草稿按键留在缓存里，清空的不留条目。
- `edit-menu-preview.html`：编辑菜单浏览器预览的 HTML 入口。
- `edit-menu-preview.ts`：装配编辑菜单预览组件。
- `edit-menu.test.ts`：回归场景包括：an editable field gets the full edit menu with platform shortcuts。
- `error-boundary.test.ts`：经共享加载器验证异常隔离、重试、重置键恢复与助手消息纯文本回退。
- `errors.test.ts`：抠图隔离与质量失败翻译为可操作提示、隐藏内部 reason；回归场景包括：ACP and Electron error envelopes retain their actual reason without stacks；引擎没在预算内回复时界面说"运行时长时间没有响应"，不显示引擎原文。
- `execution-trace.test.ts`：回归场景包括：tool paths stay workspace-relative and redact external host paths。
- `expert-chip.test.ts`：验证输入框专家标识：通用助理不显示，选中专家显示名称与说明，新对话可改回通用助理，已有会话以资源状态为准且只读。
- `feedback-dialog.test.ts`：回归场景包括：opening captures the page first, closing keeps the draft, reopening with a shot does not capture again, and thumbnails open the viewer。
- `feedback.test.ts`：回归场景包括：screenshots are screened by type, size, count and total before they reach the runtime。
- `guard-web-preview.test.ts`：验证 HTML 预览宽度适配、纵向滚动与已有 viewport 保留，以及最大允许源文件经网页/幻灯片/媒体预览加工后不超过发布预算。
- `home-project-session.test.ts`：验证宿主能力控制设计与浏览器入口；验证项目路由在副作用前的提交参数、项目切换、手动选择后的目录迁移、缺失项目阻断及独立文件夹选择。
- `hotkeys.test.ts`：回归场景包括：shortcuts are matched by physical key, so Caps Lock and non-latin layouts keep working。
- `html-artifact.test.ts`：验证真实 HTML 属性/CSS 图片引用处理，忽略注释/脚本/纯文本/数据属性与 CSS 示例字符串；真实模板图片保留，CSS 属性引号正确转义，大图受保护链接及 CSP 文件路径限制；缺图、读取/链接失败和非法资源链接显式失败，不静默留下失效相对地址。
- `html-element-editor.test.ts`：验证 iframe 点击跟随属性面板与排版设置，保存携带读取时的原始正文 `expectedContent`，自己保存后重新选择同一文档中的其他元素沿用刚保存的正文为基线、不误报并发冲突；正文滚轮转发默认关闭、显式启用后换算外层坐标并保留 delta/修饰键、阻止内层重复滚动、关闭后清理监听，启用时属性面板及网页容器内输入控件仍隔离滚动。
- `image-preview.test.ts`：回归场景包括：image previews are read once per source, come from the runtime or the host by kind, and failures are not cached。
- `initial-design-preferences.test.ts`：回归场景包括：initial prototype and slide-deck messages carry selected design resources。
- `list-reorder.test.ts`：回归场景包括：shared reorder resolves list gaps and isolates independent lists even when IDs match。
- `linux-desktop-entry.test.ts`：回归场景包括：外观分区只在 AppImage 缺 .desktop 或入口指向旧 AppImage 时给出创建/更新入口，完成后自己消失。
- `login-page.test.ts`：验证本机账号继续登录、所选服务器品牌、历史账号等待与取消时的品牌切换。
- `markdown-preview.test.ts`：回归场景包括：frontmatter handles multiline YAML, BOM, CRLF and end-of-document delimiters。
- `markdown.test.ts`：回归场景包括：completed answers replace deferred blocks when visibility changes without new content or props。
- `media-preview.test.ts`：验证生成图片路径、失败及无效输出过滤与订阅取消。
- `localized-resources.test.ts`：验证服务端多语言文本的回退顺序、配置投影不改原文且容忍缺失列表、检索覆盖所有语言。
- `mention-query.test.ts`：回归场景包括：an @ token is only recognized at the start or after whitespace, with the caret at its end and no selection。
- `mention-search.test.ts`：回归场景包括：mention search debounces keystrokes, serves repeats from cache, and drops stale responses。
- `mermaid-rendering.test.ts`：测试入口；与同名源码能力共同验证。
- `mermaid.test.ts`：回归场景包括：viewer SVG keeps the entire viewBox and gives markers, labels and styles independent IDs。
- `message-blocks.test.ts`：回归场景包括：adjacent thoughts and tools form one process block while prose keeps its chronological position。
- `native-viewport.test.ts`：验证遮挡来源、重叠区域、透明度过滤、动画目标筛选与原生视口裁切。
- `native-viewport-diagnostics.test.ts`：验证去重、内容排除、同步与异步失败重试，以及 A → B → A 状态下的迟到失败隔离。
- `navigation-geometry.test.ts`：验证不同视口下网页高度增长保持首屏位置与宽度、短页面居中、多页面宽度、空/极小视口及节点尺寸不变；回归场景包括：navigation bounds include negative coordinates and rotated images；非幻灯片落到缩放下限时仍总览，单个失控超大节点不把短节点放大到铺满视口。
- `pending-messages.test.ts`：回归场景包括：compact queue supports keyboard movement, native dragging, sending and collapsing。
- `prefs-store.test.ts`：回归场景包括：saved themes agree with native appearance and invalid values default to following the system；下线或非法的主题色退回墨色。
- `project-sort.test.ts`：回归场景包括：a project sorts its own tasks by created or updated time in either direction, and remembers the choice。
- `projects-store.test.ts`：回归场景包括：a project created while the list loads is retained when the older response arrives。
- `removed-skills.test.ts`：回归场景包括：removed skills are named when every name is known and counted otherwise, never shown by ID。
- `resources.test.ts`：回归场景包括：ownership separates team, personal and incoming shares without treating recipients as owners。
- `session-controls.test.ts`：验证分组排序、共享所有者与倍率、默认模型图标、键盘选择和思考偏好恢复。
- `session-controls-preview.html`：模型控件与真实任务页面的浏览器预览入口。
- `session-controls-preview.ts`：装配控件、首页、普通会话与设计会话；支持 sidebar 开关与 accent 主题色，侧栏有当前与空闲会话，覆盖类型选择、队列和内容区内展开态。
- `session-groups.test.ts`：回归场景包括：pinned sessions lead regardless of project, archived ones trail by archive time, and the rest bucket by recency。
- `session-navigation.test.ts`：回归场景包括：sidebar navigation commits before the click returns while another session keeps streaming。
- `session-notifications.test.ts`：回归场景包括：header and sidebar use the same request, execution, completion and error priority。
- `session-page.test.ts`：回归文稿流程按钮直接复用会话发送及选区同步、保留聊天草稿/附件、忙碌断线与待审批答题保护、失败传播与重试，独立媒体工程导航和路径编码、会话订阅快照稳定性、审批/问答优先级、普通会话浏览器可见状态同步及不监听检索通知主动展开，以及图片/视频直连生成不弹页面级生成提示、失败仍报一次原因、离开会话后迟到的成功或失败都不再弹出。
- `session-reconnect.test.ts`：回归场景包括：reconnect delays double from 1.5s and cap at 30s。
- `session-results.test.ts`：验证预览与快照缓存；覆盖无 DOM 变化时的动画跟踪、取消与卸载清理，以及显隐诊断上报。
- `session-skill-commands.test.ts`：回归场景包括：skill commands come from the expert first, then enabled library skills with a real command name; case-insensitive name clashes are dropped。
- `session-create.test.ts`：验证宿主关闭设计能力时普通任务与首条消息可提交；现代版保留媒体、设计 profile 和能力缺失报错。
- `session-store.test.ts`：回归场景包括：session file summaries survive paging and live changes update the summary while older messages remain visible。
- `session-tasks-ui.test.ts`：回归场景包括：the task list groups running and finished work, opens sub-agent transcripts, stops commands and shows their live output。
- `session-ui-state.test.ts`：验证会话独立保存聊天、画布与工作区视图状态。
- `session-views-lru.test.ts`：回归场景包括：opening many sessions keeps the current one plus the most recent few and reloads evicted ones on return。
- `settings-editors.test.ts`：回归场景包括：capability skills offer only additional skills and omit expert metadata and native supplied skills；共享弹窗分组标签页不输入关键词即按树列出分组（根组置顶且可共享给全部成员、子组嵌套并按名称排序、上级已共享的下级有标记）、切换标签不重复加载、关键词搜索平铺与清空恢复树，以及旧服务端不支持列出时的提示与重试；技能导入结果把 skill_package_rejected 翻成固定提示。
- `sidebar-context-menu.test.ts`：回归场景包括：right-clicking a session or project opens the shared row menu, other spots pass through, and a long press does not also click。
- `session-status.test.ts`：回归场景包括：a collapsed project rolls its tasks up to the most urgent dot and counts the rest。
- `sidebar-groups.test.ts`：回归场景包括：pinned sessions lead, archived ones collapse at the bottom, and projects reorder from the keyboard（含折叠项目的圆点合成）。
- `sidebar-selection.test.ts`：回归场景包括：modifier clicks select sessions without navigating, Shift selects a range, plain clicks open and clear, and deletion is one request。
- `sidebar-update.test.ts`：回归场景包括：the sidebar entry follows what the user already decided about this version；the settings row grows an update entry that opens only the update dialog（点击只开更新弹窗，不连带打开设置，避免设置弹窗盖住它）。
- `skill-commands.test.ts`：回归场景包括：slash completion targets only a leading command and never treats paths or selected text as one。
- `skill-import.test.ts`：通过共享加载器验证真实仓库的技能预览、串行导入、失败保留（含服务端拒绝包的 skill_package_rejected 原因码）与账号隔离。
- `skill-library.test.ts`：回归场景包括：large skill libraries use stable natural ordering within their categories。
- `storage-section.test.ts`：验证平台与能力共同筛选分区；回归场景包括：存储分区只在 Windows 上列出，展示位置、占用与上次迁移结果，Windows 上的凭据提示不提钥匙串，确认只回传计划 token，默认迁移并保留旧数据、勾选后才删除，选重新开始时不删且说明数据留在哪里，放不下现有数据时只能重新开始，直接使用已有数据时不提供删除，环境变量锁定与浏览器版无入口。
- `style-card.test.ts`：回归场景包括：a style question from the engine always shows the card, even while the design state is still being fetched。
- `terminal-clipboard.test.ts`：回归场景包括：macOS copies and pastes with Cmd and leaves everything else to xterm。
- `terminal-pane.test.ts`：回归场景包括：shell title sequences update the toolbar during replay and streaming, with fallback and listener cleanup。
- `thinking-preferences.test.ts`：通过共享加载器验证偏好串行保存、配置版本保护与账号切换后的响应隔离。
- `tool-details.test.ts`：回归场景包括：real detail components render translated command, file, search, and edit views without raw parameters；MCP 工具名显示连接名而不是派生的引擎服务名。
- `tool-output.test.ts`：回归场景包括：a truncated tool output shows its full length and loads the complete text on demand without touching the call。
- `tool-presentation.test.ts`：回归场景包括：tool summaries describe the action and target without changing protocol input or commands。
- `tool-summary-ui.test.ts`：回归场景包括：the progress bar shows the engine snapshot and yields to more urgent waiting states。
- `transcript-render.test.ts`：回归场景包括：prototype style question is not rendered as a second question card。
- `transcript.test.ts`：回归场景包括：user message shows selected canvas node once and keeps same-named manual attachments；文本白板/音频/媒体工程引用在用户消息投影中保留，未知节点类型忽略。
- `updates.test.ts`：回归场景包括：live download events win over stale status and check replies。
- `websocket-stream.test.ts`：回归场景包括：opening resolves once the runtime selects the ACP subprotocol。
- `workspace-chat-dock.test.ts`：验证工作区聊天卡片通过拖柄切换停靠侧。
- `workspace-files.test.ts`：回归场景包括：workspace paths produce clickable ancestors and retain workspace boundaries across platforms。
- `workspace-layout.test.ts`：验证关闭宿主控制能力时不挂载控制面板；验证面板切换保留草稿，侧栏未挂载时窗口标题仍跟随账号服务器。

[helpers/guidelines.md](helpers/guidelines.md) 提供源码加载、DOM 和 ACP/MCP 运行时替身。

源码路径通过共享加载器的 source 或 fileURLToPath 获取。
文件 URL 的 pathname 不作为本机文件路径使用。

分辨率边界回归同时覆盖 `canvas-navigation.test.ts` 的显式比例切换 fit 请求与手动视图保护、`navigation-geometry.test.ts` 的低于 1% 超大节点适配和窄画布水印堆叠，以及 `session-ui-state.test.ts` 的小比例镜头持久化。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
