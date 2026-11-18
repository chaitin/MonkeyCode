# 内置浏览器批注实现方案

日期：2026-11-18
状态：主链路已实现并通过真实现代 Electron 烟测；完整 D01–D24、远程双机与 Win7 实机验收尚未完成。
产品约束：[内置浏览器批注设计方案](EMBEDDED-BROWSER-ANNOTATION-DESIGN.md)。

## 1. 结论与改动边界

实现一条完整链路：

网页选中 → 可信浮层输入 → 当前视口截图 → 本地标记 → 持久批注附件 → 现有队列 → 截图和文字交给引擎 → 历史回看。

模型输入仍是普通文字和图片附件。不增加新的引擎工具，不要求引擎解析元素引用，不修改上游引擎。

应用内部可以保存批注编号、截图文件引用和选区几何。它们用于预览、删除、重试与恢复，不是发给模型的页面结构。

本次实现范围限当前仓库的 apps/desktop、apps/desktop-win7、apps/web、apps/runtime 与相关共享包和测试。vendor/ohmyagent、独立引擎仓库与服务端均不在默认修改范围。

第 2 节记录实现前基线，第 3–14 节保留原技术目标。实际落地方式、验证结果及差异以第 15 节为准，不将原方案自动视为已完成。

## 2. 已核对的现状

| 当前事实 | 代码证据 | 对实现的影响 |
| --- | --- | --- |
| 浏览器工具栏和页面生命周期分开 | apps/web/src/features/workspace/BrowserChrome.tsx:17；apps/web/src/features/workspace/BrowserPane.tsx:366 | 工具栏只触发动作，不能持有跨页面批注数据 |
| 网页由独立原生视图承载 | apps/desktop/src/main/browser-host.ts:252 | 主界面里的普通高层级元素不能直接覆盖原生网页 |
| 已有网页截图返回 JPEG data URL | apps/desktop/src/main/browser-host.ts:414 | 可复用页面查找与捕获机制，但新增有界 PNG 字节截图路径，不直接照搬 JPEG 80 |
| 现代宿主使用 WebContentsView | apps/desktop/src/platform/modern.ts:14 | 增加可信浮层及明确原生层顺序 |
| Win7 宿主使用 BrowserView | apps/desktop-win7/src/adapters/platform.ts:17 | 不能直接使用现代视图 API，必须实现同等平台接口 |
| 当前 Win7 createView 没有传递额外创建选项 | apps/desktop-win7/src/adapters/platform.ts:96 | 不能仅在现代实现里接 preload 或可信浮层 |
| 内置自动化独占 debugger 并在释放时解绑 | apps/desktop/src/main/browser/embedded.ts:64；apps/desktop/src/main/browser/embedded.ts:98 | 需要共享会话所有权，不能再独立 attach 一次 |
| frame 层已有隔离上下文与 OOPIF 支持 | apps/browser-extension/src/frames.ts:27 | 可复用基础能力，但不能把自动化的授权状态当成手动批注授权 |
| 原生焦点内的快捷键需宿主转发 | apps/desktop/src/main/hotkeys.ts:13 | 选择、Escape 和输入框切换必须经过原生焦点链路 |
| 普通浮层遮住网页时会触发原生遮挡处理 | apps/web/src/features/workspace/native-viewport.ts:19 | 就地编辑不能导致整页被隐藏 |
| 输入框已有正文与附件追加 | apps/web/src/features/sessions/ConversationComposer.tsx:282 | 复用追加语义，但增加明确成功回执及批注草稿字段 |
| 草稿的权威存储在 runtime | apps/web/src/features/sessions/drafts.ts:10；apps/runtime/internal/store/profile.go:60 | 仅保存在组件状态或本机临时文件不足以交付 |
| 粘贴截图随桌面进程退出清理 | apps/desktop/src/main/attachments.ts:68；apps/desktop/src/main/attachments.ts:117 | 批注不能直接寄存在 PastedAttachments |
| 队列已有附件复制与独立提交身份 | apps/runtime/internal/store/queue.go:40；apps/runtime/internal/session/queue_dispatch.go:98 | 复用受理、排队、插话和未知结果机制 |
| 引擎输入通过图片路径行构造 | apps/runtime/internal/session/inputs.go:188 | 最终输出批注文字和正常图片路径行即可 |
| 历史从原始事件重建 | apps/runtime/internal/store/projector.go:220；apps/runtime/internal/store/projector.go:394 | 新元数据必须有可靠重建来源，不能仅写 replay |
| 远程附件已有快照、分块上传和文件身份 | apps/desktop/src/main/upload-selections.ts:42；apps/web/src/services/acp/uploads.ts:166 | 不新增另一套远程文件传输 |

docs/ARCHITECTURE.md 的内置浏览器章节存在早期“尚未接入自动化”的描述。当前 browser/embedded.ts 已接入控制器。本方案对这一点以实际代码为准，不照抄旧目标描述，也不顺手改写整份架构文档。

## 3. 分层与职责

### 3.1 浏览器批注协调器

在桌面主进程增加浏览器批注协调器。按工作台、账号、完整设备身份、会话、标签页及文档代次管理生命周期。

职责：

- 获取与释放选择控制权。
- 消费命中事件，校验当前页面与可见性。
- 管理临时目标锚点和标记。
- 打开、定位、收起可信输入浮层。
- 编排截图、图片合成和保存。
- 处理导航、切页、关闭、撤权及迟到结果。

不负责拼装聊天消息，不直接调用模型。

### 3.2 可信批注浮层

新增应用自己的紧凑原生界面层，只覆盖编辑浮层所在矩形，不用整块透明原生视图覆盖网页。

- 加载固定的应用页面入口。
- 使用专用最小 preload。
- 只接受当前编辑会话的文本、保存、取消和选外层等消息。
- 不注入完整 host bridge。
- 不加载远程网页，不允许任意导航和新窗口。
- 浮层文字不放入第三方网页 DOM。
- 主题与字号使用现有 UI 变量。
- 内容区输入与快捷键实现同一套组件，两代宿主复用。

详情预览与就地编辑分开处理。详情预览可以使用现有主界面 Dialog 与 NativeViewport 遮挡逻辑；就地编辑使用专用原生层，保持网页可见。

### 3.3 页面选择与标记

原生检查能力负责元素命中与即时高亮。编号与持久轮廓可由隔离上下文中的轻量标记脚本绘制。

页面中的标记只包含编号与绘制几何，不包含用户批注文字。

隔离上下文不等于可信 DOM。网页可影响共享 DOM，因此标记点击只产生“请求查看某条批注”，不能产生发送消息、写文件或扩大访问权限的动作。

### 3.4 会话草稿与附件

会话层持有批注附件的内容状态。网页面板通过带会话身份的显式回调请求追加，不通过无归属的全局事件猜测当前输入框。

负责草稿、预览、附件移除、队列编辑、历史回看和现有发送流程。

### 3.5 runtime

runtime 持有执行端的持久截图与批注快照。负责校验、草稿保存、队列受理、引擎输入投影和历史重建。

只有标记截图进入引擎图片列表。基础图和预览几何只作应用内部资料。

## 4. 原生视图与调试会话

### 4.1 共享 debugger 连接

增加按真实 WebContents 管理的共享调试会话，不新增远程调试端口。

会话持有：

- attach/detach 的唯一所有权。
- Page、DOM、Runtime、Overlay 等域的生命周期。
- 子 frame 会话登记与事件分发。
- 自动化与手动批注的租约。
- 后台节流与焦点模拟的恢复计数。

EmbeddedBrowser 改为获取自动化租约。释放自动化授权只停止其控制器，不得解绑仍被批注持有的连接。

同样，退出批注不得破坏自动化会话。

DevTools 或未知调试器已经占用时返回明确冲突。不得强制 detach 他人的调试连接。

### 4.2 手动选择的互斥

手动批注开始前，阻止此页新的自动化变更操作，并等待已开始的变更到达可确认边界。

正在执行的点击或提交不能回滚。状态未知时先要求确认页面，不重放操作，也不假装已经安全暂停。

暂停及控制版本要与现有 BrowserService 队列和 BrowserPageController 检查一致。只在 UI 上显示暂停图标并不足够。

退出批注释放自己的租约。不自动恢复用户原本手动暂停的控制。

### 4.3 命中与跨 frame

主方案使用浏览器自身的检查选择能力，按目标会话接收所选节点，再读取必要的可见区域几何。

- 覆盖主 frame、同进程 iframe 和 OOPIF。
- 只为用户实际选择的区域读取所需几何，不遍历和持久保存整页结构。
- 命中后完整消费一次 pointerdown、pointerup、click 与必要的双击链路。
- 即使检查模式切换，也不能将后半次点击放给网页。
- 内外层选择在当前可见目标链路内进行。
- SVG 使用可见绘制区域，不把内部路径误当成唯一选择对象。
- Shadow DOM 不承诺无条件穿透全部封闭组件。
- 无法可靠命中时启用区域选择，仍完成截图批注。

跨域 frame 的手动选择不自动扩展 AI 控制授权。禁止因此放宽原有 origin 校验。

Chromium 108 对检查事件、Overlay 与子目标参数的实际支持是第一项技术验证门槛。不得只在现代 Electron 上试验后认定旧版等价。

### 4.4 两代浮层接口

在平台边界新增专用的可信浮层创建与置顶能力，不让业务直接调用某一代 Electron 的视图类型。

现代实现把编辑浮层放在同一工作台的网页视图上方。Win7 实现用对应的 BrowserView 层顺序。

接口只接收应用指定入口、受限 preload、矩形和可见状态。不得接收 renderer 自报的任意 URL、partition 或 WebPreferences。

切设备、移动工作台到独立窗口、隐藏工作台和销毁时，网页与编辑层一起处理。

## 5. 坐标、截图与画面分组

### 5.1 四种坐标不能混用

明确区分：

1. 网页内容 CSS 坐标。
2. 宿主界面 CSS 坐标。
3. 原生窗口坐标。
4. 实际截图像素坐标。

标记持久格式使用相对截图宽高归一化的矩形或四边形。数值必须有限且位于有效边界内。

截图比例来自实际图片宽高与网页视口尺寸。不能把页面坐标直接乘一次 devicePixelRatio。

界面缩放、网页缩放、系统缩放、面板调整和窗口移屏分别纳入测试。跨 frame 的边框、裁切、缩放和变换不能只做简单坐标相加。

### 5.2 采集事务

每次浮层提交执行：

1. 固定 owner、完整设备身份、会话、标签页、文档代次、编辑代次与提交标识。
2. 关闭临时悬停高亮，暂隐本地编号与输入浮层的绘制。
3. 记录视口、滚动和目标几何。
4. 在有界帧等待后抓取网页内容层。
5. 重新校验文档、视口和目标几何。
6. 目标已变时取消此次提交，并恢复用户文字。
7. 将截图字节交给图片 worker，验证尺寸、预算和解码。
8. 基于基础图合成编号与选框，产生标记图。
9. 恢复网页标记与浮层状态。
10. 持久保存成功后再发布附件。

截图不依赖把整台窗口提升或抢系统焦点。窗口隐藏、最小化或页面不可见时不能继续截取并伪称是用户所见画面。

空 NativeImage、零尺寸或解码失败是截图错误。纯白页面本身不一定是错误，不直接复用 HTML 产物的“视觉空白”拒绝规则。

PNG 为默认输出，保留网页文字和细线。超过产品预算时提示重新截图，不静默退到模糊图片。

### 5.3 分组规则

分组键包含当前文档身份、视口信息和未标记图的规范像素摘要。摘要在图片 worker 内计算。

只有分组键一致，才把新增批注合入同一截图附件。已有基础图不被新画面覆盖。

同组增删标记会生成新的标记图版本。该版本变化来自用户明确操作，并立即反映到附件预览。

不同画面生成独立附件。模型输入为每一份截图配一组文字，按附件顺序构造明确对应关系。

### 5.4 图片 worker

在现有 image-worker 协议增加有界的批注图片操作：

- 输入：PNG 字节、尺寸和经过校验的选框与编号。
- 输出：规范像素摘要、标记 PNG 和必要的缩略图。
- 不接受任意文件路径、URL、脚本或用户提供的 SVG。
- 不把完整批注文字塞进图片。
- 主进程不导入 sharp。
- worker 中断、排队超时或预算超限时保留编辑，不显示成功。

编号只使用受限数字和固定绘制资源，避免从批注文字拼 SVG 或 HTML。

## 6. 应用内部数据

共享包拟新增 browser-annotations.ts，集中类型、预算和校验。下面为字段建议，不是现有接口。

### 6.1 本地临时锚点

仅存在宿主当前页面会话中：

| 字段 | 含义 |
| --- | --- |
| editorId / generation | 拒绝旧事件 |
| owner / target / sessionId / tabId | 所属范围 |
| documentEpoch / frameHandle | 当前文档身份 |
| backendNodeId 或区域选区 | 临时命中目标 |
| visibleQuads | 当前可见几何 |
| pendingText | 未提交文字，由可信浮层持有 |

不把临时节点引用写进模型输入。重启不恢复旧 backendNodeId。

### 6.2 持久批注附件

| 字段 | 含义 |
| --- | --- |
| id / version / revision | 附件身份与固定版本 |
| capturedAt | 截图时间 |
| width / height | 基础图像素尺寸 |
| baseFile / markedFile | 应用内部基础图与最终标记图的可信文件引用 |
| comments | 批注列表 |
| comments[].id / number | 稳定身份与显示编号 |
| comments[].text | 用户填写的文字 |
| comments[].quads | 只用于图上联动的归一化几何 |
| sourceDisplay | 可选的来源显示信息，不含完整敏感查询参数 |
| sceneHash | 本地分组和一致性依据 |

持久模型没有 DOM、HTML、CSS、selector 或源码路径。

history 中可保留预览几何，以便点击文字高亮截图。它们不发送到引擎。

同一草稿内编号唯一。编号分配与恢复跟随草稿，不依赖页面组件计数器。

### 6.3 与普通附件的关系

批注是界面上的一个逻辑附件，不能在输入框同时出现“批注卡片”和一张重复普通图片。

运行时最终只把 markedFile 的消息副本放进引擎图片列表。

baseFile 不放入普通 files 列表，不被默认附件序列化器误发。

关联采用稳定标识与可信文件引用，不能靠文件名恰好相同来判断。

## 7. 持久存储与远程设备

### 7.1 控制端恢复暂存

新增账号和目标隔离的批注恢复暂存目录，保存：

- 未完成提交的编辑文字。
- 已采集但尚未被执行端确认的基础图、标记图。
- 原提交标识和目标身份。
- 保存阶段与可恢复错误。

目录名由宿主生成，不接受网页或 renderer 提供的任意路径。先写临时文件并刷盘，再原子发布 manifest。

不使用进程退出就清理的 monkeyai-paste 目录。

256 MiB 是建议的待保存素材总预算。仍被恢复记录引用的文件不可静默按 TTL 删除。配额不足时明确提示用户清理。

### 7.2 执行端的权威副本

执行端在当前会话工作区的受控应用目录中持有固定版本文件与批注快照。

建议路径为 .monkeyai/browser-annotations/<附件ID>/<版本>/，保存 base.png、marked.png 和受限 manifest。路径由执行端分配。

现有普通消息图片仍复制到 .monkeyai/uploads/attachment-*，沿用已有消息附件生命周期。

记录必须引用实际存在、尺寸和摘要相符的文件。相对路径受工作区与真实路径守卫约束。

### 7.3 新增应用层保存入口

建议新增以下 runtime 方法，并接入已有方法表、操作确认和能力协商：

| 拟新增方法 | 用途 |
| --- | --- |
| _monkeyai/browser-annotations/commit | 接受当前会话的截图文件来源与批注内容，校验后保存固定版本，返回可信引用 |
| _monkeyai/browser-annotations/get | 按原提交身份查询保存结果，解决确认丢失与恢复 |

本机来源由可信宿主给出。远程来源只能使用当前会话已经完成的上传槽位，不接受控制端本机绝对路径。

commit 保存批注资产，不自动发送，也不自行覆盖整个对话草稿。

同一提交标识、相同内容返回原结果；同一标识、不同内容返回冲突。结果未知时查询原操作，不新建一份相同批注。

这些是应用内部方法，不是暴露给模型的 MCP 工具。

### 7.4 复用已有文件传输

远程截图复用 UploadSelections、ClientUploads、执行端上传槽位、摘要核验与完成查询。

需要抽出“上传已有来源并取得完成引用”的内部方法，供批注资产保存使用。不能为了上传截图先偷偷 queue add 一条消息。

现有 stageBegin 只支持设计用途，不能把普通批注伪装成 design-import 或 design-export。批注使用普通附件来源，或在共享上传契约中显式增加受限用途；主方案优先扩展原生内部来源登记，复用普通附件用途。

上传确认前控制端暂存仍被租用。草稿保存确认后才回收不再需要的副本。

执行端无需打开控制端网页。任何支持相应应用协议的客户端都可凭设备文件引用查看已保存截图。

### 7.5 回收

区分未引用暂存、草稿版本、队列版本和已发送历史版本。

- 未完成事务的孤儿文件可以在恢复核对后清理。
- 草稿移除后，只有确认无其他引用的资产可回收。
- 队列与消息拥有独立固定版本，不因编辑原草稿失效。
- 已发消息图片沿用现有工作区保留规则。
- 删除会话默认是否保留工作区，沿用当前产品规则。
- 不跨账号或跨目标做全局文件去重。
- 不以“超过 30 天”为理由删除仍有效的草稿素材。

实现采用明确所有权和可重建引用扫描，不先引入通用垃圾回收框架。

## 8. 草稿与发送事务

### 8.1 本地浮层提交到草稿

状态建议为：选择中 → 编辑中 → 采集中 → 素材已保存 → 草稿待确认 → 已加入输入框。

流程：

1. 宿主产生截图与本地恢复记录。
2. 会话客户端把截图保存到目标 runtime，取得固定版本。
3. 在当前最新草稿上追加批注，不覆盖用户刚输入的新文字。
4. 等待草稿持久写入确认。
5. 通知宿主提交完成。
6. 收起浮层并显示固定编号。

只有第 4 步成功，才显示“已加入输入框”。

失败仍保留原文字、提交标识及已完成阶段。重试从可确认的阶段继续，不重复截图和上传。

现有 insertMessage 返回 void，不能用于判断上述追加已经成功。新增带明确结果的批注追加动作，不绕开禁用态、目标模式、上传能力和会话就绪检查。

### 8.2 草稿修订

现有草稿正文、附件和引用字段需要增加 browserAnnotations 与相应版本信息。

增加修订比较，处理截图保存期间用户继续打字、切页面或另一个窗口修改草稿的情况。

沿用现有 _monkeyai/draft/set，并在协商的新能力内支持 expectedRevision 与返回 revision。

冲突时重新读取并合并明确的批注变更，不把整份旧草稿重试覆盖。

旧客户端不支持批注字段时，不允许其静默覆盖含批注的新草稿。能力限制只作用于相关写入，不要求无关旧会话全部迁移。

空草稿判定、保存恢复、输入历史、队列编辑借用输入框和失败备份都要纳入批注字段。

### 8.3 聊天发送

聊天发送时冻结完整草稿版本。

批注文字非空即可发送，不依赖额外正文。与消息引用和设计偏好的组合保持原有顺序。

队列受理确认后，只清除已经发送的那一份内容。期间新输入的文字与新批注必须保留。

运行中消息进入现有待发送列表，不提前生成正式聊天气泡。插话与普通发送都使用同一冻结版本。

待发送消息的 beginEdit、update、endEdit、remove、move、sendNow 均需要理解批注快照。保存编辑时生成新版本，不修改正在提交的版本。

## 9. 队列、引擎输入与历史

### 9.1 队列保存

SessionQueueRequest、QueuedMessage 和对应 Go 结构增加可选 browserAnnotations。

入队时校验每一份 markedFile 和批注内容，复制最终发送图片，形成与普通附件一致的固定消息来源。

保存 queue.json 后再确认受理。重启恢复、未知 steer 与停止暂停都沿用现有机制。

不把图片字节放进 queue.json 或 drafts.json。

### 9.2 给引擎的内容

在现有 attachmentMessage 前统一生成用户文字：

- 保留用户补充正文。
- 依附件顺序列出“网页批注 A（对应图片名称）”。
- 按编号列出该图的用户批注。
- 继续通过现有图片路径行附上标记截图。

附加内容只包含用户文字与图片名称，不包含内部版本、设备身份、选区坐标、页面结构或基础图。

用户批注属于用户本次要求，不能错误地放进“历史引用仅作参考”的区块。现有消息引用包装应包住已经组合完成的本次要求。

两条发送路径都必须接入：

- apps/runtime/internal/session/input.go:250 的正常发送。
- apps/runtime/internal/session/queue_dispatch.go:172 的插话发送。

重复进入队列准备阶段不能重复追加批注文字或图片。

### 9.3 原始事件与重建

不能仅在前端缓存或 replay 中补一张批注卡片。

建议在应用自己的事件信封增加可选的已冻结 inputSnapshot，其中保留原用户正文与批注预览元数据。引擎实际 JSON-RPC message 仍原样记录。

- 正常发送在原出站消息记录中关联 queueMessageId 与 inputSnapshot。
- 插话在出站记录保存同一冻结快照，再由原生接收事件的已有关联确定正式用户消息。
- 不能只在 queue.json 保留元数据，因为出队后它会消失。
- 不能解析任意用户文本中的“网页批注”字样来恢复可信元数据。
- 新快照由 runtime 校验生成，不采信网页或客户端伪造的历史消息。
- 重建时恢复专用卡片，并去掉重复的普通图片展示与自动拼接文本。
- 缺少新字段的旧日志继续显示普通文字和附件，不猜测生成批注。

需要更新事件校验、投影、检查点和冻结 fixture。具体格式版本在实施时按当前常量递增，不在方案里假设一个新版本号。

## 10. 前端接线与组件

### 10.1 浏览器

BrowserChrome 增加批注开关和当前模式。BrowserPane 管理当前标签页的选择请求与状态展示。

浏览器浮层通过固定应用路由加载专用编辑组件。它不复用整个聊天输入框，避免附件、规则和目标等无关功能进入浮层。

NativeViewport 保留现有主界面弹窗遮挡行为。专用原生编辑层不通过添加普通 Dialog 来隐藏整张网页。

网页当前标记与截图内标记使用同一套颜色、编号和轮廓规则。不要把截图样例中网页本身的下划线误当成新增自由画笔需求。

### 10.2 对话

ConversationComposer 增加批注逻辑附件插槽与操作。复用现有附件网格和共享 240px 宽、28px 高附件条，单个附件也不拉伸，18px 缩略图与单行数量标题同排显示，不覆盖普通附件的宽度、内边距或列表限高。

建议新增 BrowserAnnotationAttachment 与共享预览组件，分别用于草稿、待发送和历史；通过只读或编辑权限参数区分，不复制三套界面。

预览复用现有 Dialog、图片缩放和文件读取边界。提供文字与图上编号联动。

SessionPage 的显式追加回调校验账号、设备、会话和草稿代次。组件重挂载或选中页变化不改变接收目标。

### 10.3 文案与样式

文案进入现有国际化目录。默认按客户端语言呈现。

应用界面使用现有字号、控件高度、强调色和浮层阴影。Win7 不使用缺少回退的 CSS、原生 popover 或未登记颜色表达式。

预览中已完成图片不保留多余滤镜和变换，遵守当前兼容要求。

## 11. 建议改动文件

下面的“新增”路径用于实施定位，不表示文件已经存在。实际拆分以最小完整改动为准。

| 层 | 现有改动位置 | 建议新增 |
| --- | --- | --- |
| 应用协议 | packages/protocol/src/sessions.ts；packages/protocol/src/index.ts | packages/protocol/src/browser-annotations.ts |
| 宿主桥 | packages/host-bridge/src/workspace.ts；packages/host-bridge/src/index.ts | 在既有接口中增加受限批注能力，不另建通用 RPC 桥 |
| 原生协调 | apps/desktop/src/main/browser-host.ts；apps/desktop/src/main/workspace-host.ts | apps/desktop/src/main/browser/annotations.ts |
| 调试会话 | apps/desktop/src/main/browser/embedded.ts | apps/desktop/src/main/browser/debugger-session.ts |
| 原生浮层 | apps/desktop/src/platform/index.ts；apps/desktop/src/platform/modern.ts；apps/desktop-win7/src/adapters/platform.ts | apps/desktop/src/main/browser/annotation-overlay.ts；专用最小 preload |
| 图片操作 | apps/desktop/src/image-worker/protocol.ts；apps/desktop/src/image-worker/operations.ts | 在原有 worker 操作中扩展，不另起图片服务 |
| 恢复暂存与上传 | apps/desktop/src/main/upload-selections.ts；apps/web/src/services/acp/uploads.ts | 批注协调器下的受限素材暂存实现 |
| 工具栏 | apps/web/src/features/workspace/BrowserChrome.tsx；apps/web/src/features/workspace/BrowserPane.tsx | 应用内可信批注编辑页面与组件 |
| 会话输入 | apps/web/src/features/sessions/ConversationComposer.tsx；composer-types.ts；drafts.ts；submission.ts；apps/web/src/pages/SessionPage.tsx | apps/web/src/features/sessions/BrowserAnnotationAttachment.tsx |
| 消息展示 | apps/web/src/features/sessions/TranscriptView.tsx；既有待发送组件与消息类型 | 共用批注预览组件 |
| runtime 接入 | apps/runtime/internal/app/draft_files.go；queue_params.go；方法表与初始化能力 | 批注资产 commit/get 处理 |
| 存储与投影 | apps/runtime/internal/store/profile.go；queue.go；types.go；eventlog.go；projector.go | apps/runtime/internal/store/browser_annotations.go |
| 引擎输入 | apps/runtime/internal/session/inputs.go；input.go；queue_dispatch.go；相关事件关联 | 集中批注文字投影，不散落拼接 |
| 文档 | docs/LOCAL-STORAGE.md；相关模块 guidelines.md | 实施时记录新增目录和协议状态 |

不因本功能重构全部浏览器工具、全部草稿系统或全部附件服务。

## 12. 安全与故障要求

- workspace:browser:* 延续可信工作台主 frame 校验。
- 新原生浮层的 IPC 按宿主登记的 WebContents 与 editorId 单独准入，不为了浮层放宽通用 IPC。
- 主进程从真实页面和窗口查找身份，不采信 renderer 自报 owner、设备或工作区。
- DOM 与标记点击均当作不可信输入。
- 文本通过受限数据消息传递，绝不拼 executeJavaScript 字符串或 innerHTML。
- 外部网页拿不到通用 ipcRenderer 或批注正文。
- 页面导航、会话删除、账号切换、设备代次变化和浮层销毁取消旧事务。
- 异步完成前后都复核身份，不能只在开始时检查。
- 截图日志只记录阶段、尺寸、字节数和固定错误类型，不记录截图、批注全文、Cookie 或敏感地址。
- 预览使用受保护文件读取，不把 file URI 当成可共享链接。
- 远程文件身份与会话范围逐次核验，不能把控制端路径传给执行端。
- 预算按产品方案第 11 节集中实现，并与现有上传上限取更严格值。
- 图片失败不能静默删掉截图只发文字。
- 模型不支持处理图片时明确提示，不假装发送了可理解的截图。

错误至少区分：页面变化、目标失效、调试冲突、截图失败、图片预算、保存失败、上传失败、草稿修订冲突、目标已切换、能力不支持和结果待确认。

## 13. 验证与测试

本文为文档交付，不表示下列测试已经执行。实施时优先复用现有测试入口，新行为用独立新测试文件覆盖。

### 13.1 纯数据与存储

- 类型校验、未知字段、数值边界、Unicode 码点和预算。
- 图片与批注配对，编号稳定，版本不可变。
- 有批注但无正文的草稿和消息有效。
- 草稿修订冲突与多窗口合并。
- 资产提交的幂等、相同标识不同内容冲突、确认丢失。
- 保存中崩溃与孤儿恢复，不覆盖已有完整版本。
- 队列 add/update/sendNow、暂停、重启和未知结果。
- 普通发送与插话的冻结快照一致。
- 只有原始事件时能重建同样的卡片。
- 旧日志和冻结样本继续可读。
- 引擎输入没有 DOM、坐标、基础图或重复图片。

### 13.2 原生集成

- 自动化与批注共享连接，释放一方不破坏另一方。
- DevTools 冲突不会被抢占。
- 检查完整指针周期，没有链接、删除或表单误触。
- 主 frame、iframe、OOPIF、SVG、组件内部和区域选择。
- 页面导航、异步目标移动、遮挡、隐藏与销毁。
- 浮层位置、边缘避让、输入法、Escape 和焦点归还。
- 窗口移动、设备工作台切换、独立窗口与隐藏。
- 截图只包含网页内容，不包含浮层、聊天和工具栏。
- 网页 CSS 白页可以正常截图。
- 系统缩放与网页缩放不同组合下标记准确。
- 第三方页不能读取浮层正文，也不能伪造聊天提交。

### 13.3 UI 与双机

- 同画面合并、画面改变分组、编辑删除和附件数量。
- 草稿、队列、历史使用同一预览，历史只读。
- 中文输入与多行、明暗主题、窄屏、矮窗口。
- 重启恢复、失败重试、只发送批注。
- Mac 与 Windows 双机：控制端截图，执行端文件可读。
- 控制端关闭网页后，执行端历史仍能打开。
- 旧连接能力限制不会静默丢掉批注。

### 13.4 现有检查入口

实施后根据影响范围运行：

- pnpm --filter @monkeyai/web typecheck
- pnpm --filter @monkeyai/desktop typecheck
- pnpm --filter @monkeyai/web test
- pnpm --filter @monkeyai/desktop test
- pnpm test:runtime-go
- pnpm contract
- pnpm contract:engine
- pnpm check:layers
- pnpm --filter @monkeyai/web build:win7
- pnpm check:win7-css --input apps/web/dist-win7 --output .cache/win7-css-strict.json --strict
- pnpm test:win7-host

还要新增有明确前置条件的原生批注烟测，并在 Electron 22 / Chromium 108 的实际 Windows 7 SP1 上验收。样式检查或模拟 DOM 不能代替这一步。

## 14. 实施顺序与交付门槛

实施顺序不是删减功能的版本划分。

| 顺序 | 工作 | 阶段完成依据 |
| --- | --- | --- |
| 1 | 在两代宿主验证选择、事件消费、可信浮层与共享调试连接 | 原生技术门槛通过；不使用网页文字输入泄露的替代方案 |
| 2 | 定义应用数据、预算、能力协商、存储与固定版本 | 校验、恢复和兼容 fixture 通过 |
| 3 | 接入截图、标记合成、画面分组与提交事务 | 截图与文字对得上，失败无假成功 |
| 4 | 完成就地编辑、网页标记与输入框附件 | 双向编辑删除、预览与持久恢复可用 |
| 5 | 打通队列、普通发送、插话、历史和远程文件 | 固定版本端到端可读，没有重复发送 |
| 6 | 完成安全、异常、两代宿主与双机验收 | 产品方案 D01–D24 全部有实际证据 |

门槛 1 若发现旧内核能力差异，先在相同交互下实现平台适配，不通过删除 Win7 功能规避。

最终交付不得只演示“能选中、能截图”。需要完整通过产品方案的验收表。

## 15. 实际实现与验收状态

### 15.1 已落地

- 批注附件复用普通附件条尺寸：宽 240px、高 28px、18px 缩略图、单行数量标题和 20px 删除按钮；宽度、内边距与输入框附件限高均沿用共享规范，点击仍预览固定截图与全部文字。
- 工具栏提供原生元素点选与区域框选；共享 debugger 引用计数租约，手动选择与整次自动化操作互斥。
- 选中后暂时定格当前网页截图，在可信主界面就地输入。这里没有另建专用原生编辑浮层，与第 3.2 节原方案不同。正文不进入第三方网页 DOM。
- 实际键盘操作为 Enter 换行、Ctrl/⌘+Enter 加入聊天，与产品原目标的 Enter 提交不同，尚未按 D05 完整验收。
- 本机素材为内容寻址的不可变 PNG，使用临时文件写入、sync 和 rename 发布；会话删除清理素材。
- 草稿、上传、队列编辑、普通发送、插话和历史保存 browserAnnotation 元数据。ACP 协商 browserAnnotations.version=1，旧运行时拒绝会丢失元数据的发送或写入。
- 模型只收到固定标记 PNG 与批注文字。底图、URL、选区几何和 DOM/CSS/selector 不进入模型输入，聊天发送不重新截图。
- 网页编号通过隔离上下文的 closed shadow 装饰呈现，标记点击请求回到可信编辑界面；滚动、尺寸和页面变化隐藏标记。
- 无法可靠获得跨进程嵌入页坐标时，明确提示改用区域批注，不宣称精确识别。

### 15.2 已取得的证据

- 真实现代 Electron 烟测：`node apps/desktop/scripts/browser-annotation-smoke.mjs`。使用生产 BrowserHost、现代平台适配器、真实 BrowserPane、ConversationComposer 和批注组件，仅访问本机回环网页及隔离 profile。
- 烟测确认原生点选成功、网页按钮点击数为 0、加入聊天只添加草稿、固定图片与文字预览可用、静止页面恢复编号，且批注附件遵守普通附件尺寸和限高。
- 运行截图保存在 `.cache/browser-annotation-smoke/`，已展示就地输入和图片/文字预览。
- 前端与桌面类型检查、现代宿主全量测试、Go runtime 全量测试、Win7 宿主测试及契约测试均有通过记录。
- 提交前再次通过前端/桌面类型检查、53 项前端针对性回归、58 项宿主针对性回归和真实 Electron 烟测。兼容版前端构建及严格 CSS 检查通过，日志见 `.cache/browser-annotation-win7-build.log`，仍不替代 Win7 实机。
- Go 新回归覆盖仅批注发送、排队编辑、插话、固定文字投影与历史重建。共享契约金样只增加新协商字段，没有重新生成冻结历史夹具。

- 附件尺寸补充回归 `node apps/web/test/message-quotes.browser.mjs` 及 `--electron22` 均通过，覆盖深浅主题和 1080/390px 窗口；确认混合与单个批注均不超过统一 240px 宽且高 28px、缩略图 18px、窄栏删除按钮 20px，固定图与多行全文可预览，删除不改正文或其他附件，历史仍只读。

### 15.3 未通过或未验证

- 最近一次前端全量回归为 2911 通过、5 失败，并非全量通过。两个停止按钮测试的 undefined/false 断言与 HEAD 原有表达式一致；另外三项为 phone pairing、sidebar avatar 和 workspace-layout/PhonePairingHost，涉及并行改动，未归入本次修复。
- D01–D24 尚无完整逐项证据。连续批注、标记点击回编辑、区域拖选、删除中间编号、窄/矮窗口、明暗主题等完整原生 UI 场景仍待补验。
- 远程文件复用现有传输与身份边界，但没有完整双机批注验收证据。
- 没有 Windows 7 SP1 实机证据。宿主测试或兼容构建不能替代实机能看清、能点、能输入和能滚动的验收。

本次未修改 vendor/ohmyagent、独立引擎仓库或服务端。不涉及发布、打标签或推送。
