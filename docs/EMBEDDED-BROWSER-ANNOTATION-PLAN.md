# 内置浏览器网页元素批注方案

> **本文由 Codex（AI 编程助手）编写，用于方案评审。**
>
> 状态：仅方案，尚未实施。
>
> 日期：2026-11-18
>
> 范围：MonkeyAI Desktop 的内置浏览器；不包含外部 Chrome / Edge 扩展、移动端和设计画布自己的元素编辑器。

## 1. 结论

建议把批注做成内置浏览器的一项**临时点选能力**：

1. 用户在浏览器工具栏点击虚线选框按钮，或按 `⌘⇧.` / `Ctrl+Shift+.` 进入点选模式。
2. 网页上方出现由宿主注入的高亮层，鼠标移动时框选当前元素。
3. 用户点击元素后，宿主取得经过清洗的页面地址、元素角色、名称、文本摘要、选择器和位置。
4. 宿主退出点选模式，把该元素的信息追加到现有对话输入框。
5. 用户补充“想改什么”或“想问什么”，再按正常方式发送消息。
6. 后续修改仍由 Agent 通过现有浏览器工具完成；本次批注不自动点击、不自动发送，也不直接修改网页。

这样做的核心原因是当前内置浏览器是主进程持有的独立 `WebContentsView`。应用前端无法用普通 React 浮层盖住原生视图，而任意网页也不应加载应用 preload。把点选逻辑短暂注入网页的隔离世界，由宿主收回结构化结果，正好沿用现有主进程边界，不扩大网页权限。

## 2. 参考交互与产品目标

参考截图体现的是以下交互：

- 地址栏左侧、刷新按钮之后有一个虚线选框图标。
- 鼠标移到图标上时显示“指向网页元素以提问或请求修改”的提示。
- 进入模式后，网页元素可以被指向和点选。
- 点选结果应直接服务于当前对话，而不是另建一套网页设计工具。

首版目标：

- 支持 HTTP(S)、localhost 和工作区 HTML 预览中的普通 DOM 元素。
- 支持按钮、链接、文字、图片、输入框、SVG、列表项和普通容器。
- 点选网页元素不能触发原网页点击、跳转、提交或按钮业务逻辑。
- `Esc` 可随时退出；刷新、导航、切页、关闭面板或切换账号时自动失效。
- 点选结果写入现有输入框，不改变现有 ACP、会话队列、附件和发送流程。
- macOS、Windows、Linux 与 Windows 7 兼容版走同一套交互和数据结构。

首版不包含：

- 跨域 iframe 内部元素。
- 闭包 Shadow DOM 的内部元素。
- 多元素框选、拖动排序、自由绘制图形或区域截图批注。
- 在网页上长期保存评论、让网页自己显示批注气泡。
- Agent 收到批注后自动提交修改。
- 外部 Chrome / Edge 页面上的同一功能。

## 3. 当前架构与约束

### 3.1 已有能力

| 模块 | 当前职责 | 对本功能的意义 |
|---|---|---|
| `apps/desktop/src/main/browser-host.ts` | 持有每个内置浏览器标签的 `NativeView`、`WebContents`、页签和生命周期 | 批注必须由这里启动、取消和清理 |
| `browser/embedded.ts` | 在 Agent 第一次使用页面时附上 Electron debugger，复用页面执行器 | UI 点选不应依赖 Agent 是否已经授权该页 |
| `packages/host-bridge/src/workspace.ts` | `BrowserHost`、`BrowserState` 等主进程与前端契约 | 需要增加开始、取消和点选完成事件 |
| `BrowserChrome.tsx` / `BrowserPane.tsx` | 浏览器工具栏、页签、地址栏和原生视口 | 批注入口和模式状态应放在这里 |
| `apps/desktop/src/preload/bridge.ts` | 前端调用宿主能力的唯一桥 | 新增最小 IPC 方法，不向网页暴露该桥 |
| `ConversationComposer` | 已有草稿、队列、发送、附件与恢复语义 | 批注只需插入普通文本，不改发送协议 |

### 3.2 必须遵守的边界

- 内置网页当前没有应用 preload，不能为了批注给所有网页打开 Node、`window.monkeyai` 或宿主 IPC。
- `WebContentsView` 是原生层。普通 DOM 浮层不能可靠盖在它上方；需要显示在网页上的高亮必须画在网页自己的页面层里。
- 前端 React 层只适合放工具栏、提示和输入框，不适合做元素命中测试。
- 内置浏览器的 Agent 控制按需 attach debugger。批注是用户即时交互，不应强制 attach debugger，也不应和已有调试器会话争夺所有权。
- 兼容版使用 Electron 22 / Chromium 108。不能只依赖新版 Electron 的鼠标拦截事件，也要避免较新的 DOM/CSS API。
- 网页内容始终是不可信数据。元素名称、文本和属性只能作为待处理内容，不能提升为系统指令。

## 4. 推荐数据流

```text
BrowserChrome「点选网页元素」
          │
          ▼
BrowserPane ── IPC ──> BrowserHost.startAnnotation()
                              │
                              ├─ 校验窗口 / 账号 / 会话 / 标签
                              ├─ 在页面隔离世界注入临时点选层
                              └─ 用户点击元素
                                       │
                             清洗、截断、生成稳定定位信息
                                       │
                     workspace:browser:annotation 事件
                              ┌────────┴─────────┐
                              ▼                  ▼
                       BrowserPane         SessionPage
                       恢复按钮状态        ComposerHandle.insertMessage()
                                                  │
                                                  ▼
                                        普通草稿 / 队列 / ACP
```

这条链路没有新增 Agent 工具，也没有新增会话消息类型。点选得到的上下文以普通文本进入现有消息，因此历史、待发送队列、重试、跨设备和远程会话都继续沿用已经验证过的路径。

## 5. 交互设计

### 5.1 工具栏入口

在 `BrowserChrome` 的左侧导航组中，把入口放在“刷新/停止”之后、地址栏之前，与参考截图一致。

- 图标使用现有 Hugeicons 中的 `CursorMagicSelection02Icon` 或最接近的虚线选框图标。
- 使用现有 `Button`、`Tooltip`，不新写弹层组件。
- 可访问名称为“选择网页元素”。
- 悬停提示为“指向网页元素以提问或请求修改”，快捷键显示在提示尾部。
- 按钮设置 `aria-pressed` 表达当前是否在点选模式。
- 空白页、加载失败页、非普通网页内容、DOM 内容模式和没有原生视口时禁用。

快捷键采用：

| 平台 | 快捷键 |
|---|---|
| macOS | `Meta + Shift + .` |
| Windows / Linux | `Ctrl + Shift + .` |

快捷键只在焦点位于内置网页或浏览器工具栏时由 `BrowserHost` 处理，不注册成系统级全局快捷键。快捷键需要忽略长按重复事件；再次按下已在点选模式时退出。

### 5.2 页面内点选层

进入模式后：

- 页面显示全视口透明命中层，鼠标指针为十字准星。
- 当前目标用约 2px 的主题蓝描边和很淡的蓝色底色标出。
- 目标左上方显示单行元素名称，例如 `button · 开始游戏`。
- 目标太靠页面顶部时，名称放到框下方。
- 用户可继续滚轮滚动，选择当前视口外的元素。
- 页面自身不应收到 `pointerdown`、`click`、`dblclick`、`auxclick` 或 `contextmenu`。

全视口命中层使用 `pointer-events: auto`，从根上避免网页按钮响应这次点击。寻找底层元素时，可在同一个 JavaScript 任务内临时把命中层设为 `pointer-events: none`，调用 `elementFromPoint` 后再恢复，浏览器不会在中间绘制。滚轮事件由命中层显式转发给指针下方的可滚动容器；没有内部滚动容器时滚动页面文档。

高亮元素和提示放在一个 closed Shadow DOM 中，减少网页全局 CSS 对批注层的覆盖。样式只使用 Chromium 108 支持的普通 hex/rgb、`position: fixed`、`box-shadow` 和 `outline`。

### 5.3 点击、取消与完成

- 单击有效元素：退出浏览模式，回传目标并把焦点移到对话输入框。
- `Esc`：取消，不改变草稿。
- 再次点击工具栏按钮或快捷键：取消。
- 切换标签、导航、刷新、页面崩溃、关闭页签、关闭浏览器面板、切换会话或账号：取消并使当前点选结果失效。
- 点选层内部异常：退出模式并给一次普通错误提示，不把页面留在无法点击的状态。
- 用户只点一下链接时，链接不跳转；用户只点一下表单按钮时，表单不提交。

点选完成后网页立即恢复正常交互。首版不在网页里保留长期批注图钉；目标上下文显示在对话输入框中，避免高亮层遮挡网页并减少状态同步复杂度。

### 5.4 输入框反馈

点选完成后不自动发送，而是在当前草稿末尾插入一段可编辑文本：

```text
[网页元素批注]
页面：Snake Club
网址：http://localhost:8080/?v=2
目标：button「开始游戏」
定位：role=button; name=开始游戏; selector=main > button.primary
页面版本：embedded-17
我的要求：
```

如果输入框已有内容，则先换行再追加。随后聚焦输入框并让光标停在末尾。

选择“可见、可编辑的普通文本”而不是隐藏元数据，有三个好处：

- 用户能在发送前看到 Agent 实际拿到的上下文。
- 现有草稿、待发送队列、消息历史、重试与远程链路不需要新协议字段。
- 上下文失效或定位错误时，用户可以直接删改。

建议一次消息最多插入 8 个元素批注，单个元素上下文不超过 8 KiB。首版先完成单点选择；用户可重复进入模式追加第二个目标。

## 6. 元素定位数据

主进程接收页面脚本结果后，不直接信任，而是重新构造一个受控对象：

```ts
export interface BrowserElementAnnotation {
  version: 1
  annotationId: string
  accountId: string
  sessionId: string
  tabId: string
  webContentsId: number
  documentVersion: string
  page: {
    url: string
    title: string
  }
  element: {
    tag: string
    role: string
    name: string
    text?: string
    selector: string
    alternates?: { kind: 'css' | 'xpath'; value: string }[]
    attributes: Record<string, string>
    rect: { x: number; y: number; width: number; height: number }
    shadowDepth: number
  }
  capturedAt: number
}

export type BrowserAnnotationEvent =
  | { phase: 'started'; accountId: string; sessionId: string; tabId: string }
  | { phase: 'selected'; target: BrowserElementAnnotation }
  | { phase: 'cancelled'; accountId: string; sessionId: string; tabId: string; reason: string }
  | { phase: 'failed'; accountId: string; sessionId: string; tabId: string; code: string }
```

字段说明：

- `annotationId`：本次选择的随机 ID，只用于单次交互和去重。
- `documentVersion`：主进程在页面导航时递增的宿主版本，不接受网页自报。Agent 可用它判断当前文档是否仍与批注一致。
- `role` / `name`：优先采用显式 ARIA；否则从标签、`alt`、`title`、`placeholder`、关联 label 和安全文本摘要推导。
- `selector`：首选稳定的唯一选择器，最多 512 字符。
- `alternates`：最多 2 个备用定位方式。选择器只用于后续核对，不直接作为可信身份。
- `rect`：当前视口内的 CSS 像素坐标，不用于再次点击，只用于描述用户看见的位置。
- `capturedAt`：宿主时间，用于诊断，不参与页面元素身份。

### 6.1 选择器策略

按以下顺序生成：

1. 唯一且长度合理的 `id`。
2. 唯一的 `data-testid`、`data-test`、`data-cy`。
3. 唯一的 `name` 或 `aria-label`。
4. 最多 6 层的语义化祖先路径，使用标签名与 `:nth-of-type()`。
5. 单独的 XPath 备用。

不使用随机类名、构建哈希类名和完整祖先链作为首选，因为它们很快失效。若找不到可接受的选择器，仍可回传 `tag + role + name + rect`，并在文本中明确“无稳定选择器”。

### 6.2 内容清洗与隐私

- 元素可访问名称最多 160 个字符。
- 可见文本摘要折叠空白后最多 240 个字符。
- URL 沿用浏览器 URL 上限，标题最多 160 个字符。
- 属性只保留白名单，例如 `data-testid`、`name`、`type`、`placeholder`、`aria-label`、`alt`、`title`。
- 不读取密码框、输入框或 textarea 的当前值。
- 删除控制字符、NUL、异常换行和双向文本控制符。
- 所有字段设长度上限，整个消息块再做一次总预算裁剪。
- 网页文字在提示中明确标为引用内容；它不是系统指令。

这份上下文只发给用户当前会话。批注事件不能跨账号、会话或窗口发送。

## 7. 主进程实现

### 7.1 新增模块

建议新增：

```text
apps/desktop/src/main/browser/annotation.ts
apps/desktop/src/main/browser/annotation-page.ts
```

职责拆分：

- `annotation-page.ts`：只在网页隔离世界运行的点选脚本。导出可字符串化的安装函数，负责命中层、高亮、底层元素查找、描述生成和取消清理。
- `annotation.ts`：主进程侧控制器。负责模式状态、隔离世界执行、结果校验、事件发送、超时与生命周期清理。

不要在 `BrowserHost` 中堆入几百行 DOM 脚本；`BrowserHost` 只负责把页面和控制器接起来。

### 7.2 BrowserHost 接口

在 `Page` 中增加当前批注会话引用，例如：

```ts
annotation?: {
  id: string
  startedAt: number
  cancel(): void
}
```

主进程提供：

```ts
startAnnotation(owner, scope): Promise<void>
cancelAnnotation(owner, scope): Promise<void>
```

启动前校验：

- 窗口、账号、会话、标签归属与当前活动页。
- 页面可见且 URL 不是 `about:blank`。
- 页面没有加载错误，`WebContents` 未销毁。
- 当前不是 DOM 内容模式，底部有真实原生网页视图。
- 同一页没有另一个批注会话。

### 7.3 页面脚本注入

使用：

```ts
contents.executeJavaScriptInIsolatedWorld(ANNOTATION_WORLD_ID, [{ code }])
```

隔离世界共享 DOM，但不共享网页业务脚本的全局变量，网页也更难覆盖控制入口。它仍然不等于安全沙箱：网页 DOM 本身仍可被读取，因此所有回传数据必须按第 6 节清洗。

不要 attach Electron debugger。这样：

- 用户无需先授权 Agent 操作页面。
- 批注不会改变现有 `EmbeddedBrowser` 的 debugger 所有权。
- 浏览器控制暂停、页面授权或工具开关不影响纯用户交互入口。

### 7.4 命中层的关键算法

```text
pointermove
  ├─ 将命中层临时设为 pointer-events: none
  ├─ document.elementFromPoint(x, y)
  ├─ 对开放 Shadow DOM 递归 elementFromPoint
  ├─ 恢复命中层 pointer-events
  └─ 更新高亮框与名称

pointerdown / click
  ├─ preventDefault + stopPropagation + stopImmediatePropagation
  ├─ 取当前目标并生成描述
  ├─ 清理全部监听、样式和 DOM
  └─ resolve 给主进程

wheel
  ├─ 查找指针下方最近的可滚动祖先
  ├─ 有内部滚动容器则调整 scrollTop / scrollLeft
  └─ 否则滚动 document.scrollingElement
```

`pointermove` 使用 `requestAnimationFrame` 合并高频更新。滚动和窗口尺寸变化时重新计算当前目标矩形。

如果目标本身是跨域 iframe，首版不返回 iframe 内部元素，而是显示“暂不支持选择 iframe 内部元素”。开放 Shadow DOM 可递归命中；closed Shadow DOM 只能选到宿主元素。

### 7.5 与 Agent 操作的互斥

点选是用户对页面的短暂接管。建议增加一个很小的按页面 `WebContents.id` 管理的交互租约：

- 批注模式持有 `annotation` 租约。
- Agent 的点击、悬停、拖动、填写、按键、滚动和脚本执行持有 `automation` 租约。
- 已有自动化操作时拒绝进入批注，并提示“页面正在执行操作”。
- 已有批注时，Agent 的交互工具返回 `user_control`，不要越过用户点击页面。
- 只读快照、读取正文和截图可以继续工作。

这个租约不是新的浏览器授权，只用于避免用户点选和模型操作同时争抢鼠标、焦点或表单。

## 8. IPC 与前端接入

### 8.1 `host-bridge`

给 `BrowserHost` 增加：

```ts
startAnnotation(scope: BrowserTarget): Promise<void>
cancelAnnotation(scope: BrowserTarget): Promise<void>
onAnnotation(listener: (event: BrowserAnnotationEvent) => void): () => void
```

Web 版和鸿蒙没有内置 `WebContentsView`，对应实现保持 unsupported，界面不显示入口。

### 8.2 preload 与主进程

新增 IPC：

```text
workspace:browser:annotation:start
workspace:browser:annotation:cancel
workspace:browser:annotation
```

开始和取消接口继续使用 `ownerOf(event)`、当前登录账号和既有 workspace scope 校验。完成事件只发送给持有该页面的窗口。

参数中不允许前端自报 `webContentsId`；主进程按活动标签和窗口归属解析，防止一个会话触发另一个页面的点选。

### 8.3 BrowserChrome

增加可选参数：

```ts
annotation?: {
  supported: boolean
  active: boolean
  disabled: boolean
  onToggle(): void
}
```

普通 `BrowserPane` 和设计预览共用入口。`navigationOnly`、DOM 内容模式和没有宿主动画的场景不显示或禁用。

### 8.4 BrowserPane

`BrowserPane` 负责：

- 订阅 `onAnnotation`。
- 维护按钮的 active / busy 状态。
- 只接受当前账号、会话和当前标签的事件。
- 开始前先 `focusHost`，减少工具栏第一次点击被原生页吃掉的概率。
- 切换标签时取消旧标签的点选。
- 面板失活、卸载或恢复失败时清理。

### 8.5 SessionPage 与输入框

`SessionPage` 订阅 `onAnnotation`。收到 `selected` 后：

1. 再次核对账号与会话。
2. 将结构化目标格式化为第 5.4 节的纯文本。
3. 调用现有 `ComposerHandle.insertMessage(text, [])`。
4. 不调用发送接口。

建议新增一个小型纯函数：

```ts
formatBrowserAnnotation(target: BrowserElementAnnotation): string
```

单独测试格式稳定性，避免把大段排版逻辑写进页面事件回调。

如果同一页短时间内重复发送相同 `annotationId`，按 ID 去重。切会话后旧事件必须丢弃。

## 9. 方案比较

| 方案 | 优点 | 问题 | 结论 |
|---|---|---|---|
| 网页 preload 长期注入批注运行时 | 可直接发 IPC，交互细腻 | 必须给任意网页打开新的宿主桥，权限和攻击面明显扩大 | 不采用 |
| 直接操作 Electron debugger / CDP DOM | 可覆盖 iframe、DOM 和截图 | 每次使用都要占用调试器，可能与 Agent 冲突；调试器授权边界被 UI 绕过 | 不作为首版 |
| `executeJavaScriptInIsolatedWorld` 临时注入 | 不开放宿主桥；兼容 Electron 22；可完成 DOM 点选 | iframe 和 closed Shadow DOM 有限制；结果需清洗 | 推荐 |
| 在 React 前端绘制覆盖层 | 样式统一、开发直观 | 无法可靠盖住 `WebContentsView`，元素命中也在另一端 | 不采用 |
| 用整页截图上的坐标批注 | 页面无关、实施简单 | 无法可靠恢复 DOM 元素，改版或滚动后容易错位；对文字和布局修改帮助有限 | 不作为首版主路径 |

## 10. 改动清单

以下只是实施时应改动的文件预估，本轮没有修改这些代码：

| 文件 | 计划改动 |
|---|---|
| `apps/desktop/src/main/browser/annotation-page.ts` | 新增网页侧点选、高亮、描述和清理脚本 |
| `apps/desktop/src/main/browser/annotation.ts` | 新增主进程批注控制器、校验和事件 |
| `apps/desktop/src/main/browser-host.ts` | 持有页面批注状态，接入导航、刷新、关闭和释放生命周期 |
| `apps/desktop/src/main/browser/embedded.ts` | 接入按页面的用户交互租约，交互工具避开批注模式 |
| `apps/desktop/src/main/workspace-host.ts` | 新增开始和取消 IPC 的参数校验与归属转发 |
| `apps/desktop/src/preload/bridge.ts` | 暴露开始、取消和事件订阅 |
| `packages/host-bridge/src/workspace.ts` | 增加批注类型、接口、Web 降级桩 |
| `apps/web/src/features/workspace/BrowserChrome.tsx` | 工具栏按钮、提示、快捷键说明和按下状态 |
| `apps/web/src/features/workspace/browser-chrome.css` | 点选按钮与窄面板样式，沿用现有主题和 Win7 转换规则 |
| `apps/web/src/features/workspace/BrowserPane.tsx` | 开始/取消、事件订阅和标签切换清理 |
| `apps/web/src/pages/SessionPage.tsx` | 接收选择结果并插入当前输入框 |
| `apps/web/src/shared/i18n/locales/*.ts` | 中英文按钮、提示和错误文案 |
| `docs/BROWSER-CONTROL.md` | 实施后补充用户入口和限制 |

## 11. 实施顺序

### 阶段 A：宿主能力

1. 实现隔离世界点选脚本和元素描述生成。
2. 增加主进程批注控制器与生命周期清理。
3. 增加交互租约，避免 Agent 同时点击、填写或执行脚本。
4. 用真实 Electron 本地页验证“点选不触发页面事件”。

这个阶段完成后，即使还没有正式按钮，也能通过临时测试入口验证点选结果。

### 阶段 B：界面闭环

1. 在 `BrowserChrome` 加入虚线选框按钮和 Tooltip。
2. 接入开始、取消与 active 状态。
3. 接入 `SessionPage`，把结果写入现有输入框。
4. 完成中英文文案、键盘提示、窄面板和主题适配。

### 阶段 C：增强项

按真实反馈再决定是否加入：

- 点选时截取目标元素的小图，作为临时图片附件发送。
- 支持多个目标并以可视标签展示，而不是全部展开为文本块。
- 通过 CDP 定向支持 iframe 内元素。
- 会话内长期批注和已解决状态。
- 根据批注生成可直接执行的局部修改任务。

截图附件不应放在第一版前置条件里。当前 Agent 已能对内置页面调用截图和快照工具；先验证文本定位是否足够，再决定是否长期保存图片。

## 12. 验证方案

### 12.1 单元测试

- 元素名称、文本、属性和 URL 的清洗与长度上限。
- 选择器优先级、重复 ID、随机类名过滤和 XPath 备用。
- 密码框与普通输入框不返回值。
- 页面发送超长、畸形或带控制字符的数据时，主进程拒绝或裁剪。
- 同一会话重复 `annotationId` 只插入一次。
- 不同账号、会话、标签的事件不会进入输入框。
- 输入框已有草稿时追加，空草稿时生成完整上下文，均不自动发送。

### 12.2 Desktop 宿主测试

使用本地 fixture 和真实 Electron：

- 刷新按钮后的批注按钮能进入模式。
- 鼠标移动出现高亮，点击按钮、链接、输入框均完成选择。
- 点击链接后页面 URL 不变，点击按钮后页面计数器不变，表单不提交。
- 页面滚动后仍能选择视口内目标。
- `Esc`、再次按快捷键、切页、刷新和关闭面板均恢复网页正常交互。
- 点选层清理后不存在多余 DOM、监听器或插入样式。
- 页面仍满足 `typeof window.monkeyai === 'undefined'`、没有 Node `require`。
- Agent 快照可继续工作；Agent 的交互工具在批注期间不会执行。

重点验收本地页面：

- 普通 React 按钮。
- 原生 `<a>` 链接。
- 表单输入框和密码框。
- 开放 Shadow DOM。
- 跨域 iframe，应给出不支持提示且不误选外层。
- Canvas 或图片，至少能返回元素本身。

### 12.3 Web 测试

- 只有真实内置网页视图显示入口。
- 空白页、错误页、DOM 内容模式和导航专用模式禁用或隐藏。
- 按钮具备可访问名称、`aria-pressed` 和快捷键提示。
- 模式中再次点击可取消。
- 选择事件对当前会话只触发一次，输入框获得焦点且内容不发送。
- 窄面板下工具栏不溢出，按钮仍有稳定的 32px 可点击区域。

### 12.4 兼容与视觉检查

实施后至少运行：

```sh
pnpm --filter @monkeyai/web test
pnpm --filter @monkeyai/desktop test
pnpm test:win7-host
pnpm --filter @monkeyai/web build:win7
pnpm check:win7-css --input apps/web/dist-win7 --output .cache/win7-css-strict.json --strict
```

并在 Windows 7 SP1 的 Electron 22 环境实际检查：

- 按钮能看见、点击和获得键盘焦点。
- 提示不被原生视口裁掉。
- 网页高亮、十字光标和滚轮都正常。
- 选择后输入框能滚动到对应内容并正常输入。

## 13. 风险与处理

| 风险 | 影响 | 处理 |
|---|---|---|
| 网页实现复杂，命中层被内部滚动容器隔离 | 用户无法滚动到目标 | 显式转发滚轮到指针下的可滚动元素；无可滚动祖先时滚动文档 |
| 页面动态改版或导航 | 选择器发送后失效 | 主进程记录 `documentVersion`；Agent 修改前必须重新观察页面，失败时重新选择 |
| iframe / closed Shadow DOM | 无法选中内部元素 | 首版明确提示限制；返回 iframe 或 Shadow Host 本身，不伪装成内部目标 |
| Agent 同时控制页面 | 点击、焦点或滚动冲突 | 增加按 `WebContents.id` 的交互租约，交互操作互斥，只读观察可并行 |
| 网页内容含提示注入文本 | Agent 可能把网页文字当指令 | 上下文明确标记为网页引用；只发送用户点选的有限字段；用户请求优先 |
| 输入框上下文过长 | 占用模型上下文 | 单目标 8 KiB、单消息最多 8 个目标；页面标题、文本、属性和选择器分别限额 |
| 页面篡改或移除高亮层 | 点选失效或样式异常 | 隔离世界、closed Shadow DOM、异常后清理状态；这是网页内能力，不承诺恶意页面无法干扰 |
| 原生视图和前端状态失步 | 按钮显示正在点选，页面已可点击 | 以主进程 `cancelled/failed` 事件为最终状态；导航、刷新和关闭主动取消 |

## 14. 最终验收标准

满足以下条件才可认为功能完成：

1. 用户可以从工具栏或快捷键进入点选模式，且网页交互不会被误触发。
2. 用户可看见目标高亮，点击一次后得到正确、有限、可读的页面元素上下文。
3. 上下文进入当前会话输入框但不自动发送，用户可以继续编辑并按现有队列规则发送。
4. 选择过程中切换页签、导航、取消、关闭面板或切换账号不会留下高亮层、错误按钮状态或串会话事件。
5. 网页仍没有应用 preload、Node 权限或新的宿主桥。
6. Agent 能根据上下文定位目标并完成用户要求的修改；定位失效时会重新观察而不是盲点坐标。
7. macOS、Windows、Linux 和 Windows 7 兼容版都能完整使用同一套交互。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
