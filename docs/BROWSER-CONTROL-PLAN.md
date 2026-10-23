# 浏览器控制架构与验收

状态：2026-10-23 按当前工作区实现修订。
本文取代旧的逐页授权与受限输入方案。
使用入口见 [浏览器控制](BROWSER-CONTROL.md)。
工具参数以 [browser.ts](../packages/protocol/src/browser.ts) 为准。
源码已实现的能力不等于所有平台均已发布验收。

## 1. 职责与数据流

```text
Agent → OhMyAgent → MCP monkeyai_browser → BrowserService
                                               ├→ NativeBrowserBridge → Go helper → 扩展 → CDP
                                               └→ EmbeddedBrowser → Electron debugger → CDP
客户端 → runtime /cap → MCP monkeyai_browser_ui → 状态、记录与产物
```

- `BrowserService` 校验会话，串行执行页面操作并保存回执。
- `NativeBrowserBridge` 关联请求与连接，不解释页面业务。
- Go helper 校验扩展来源，转发 Native Messaging 和本机 IPC。
- 扩展 worker 持有调试器、授权、下载任务及操作回执。
- `EmbeddedBrowser` 取得当前会话的 Electron 页面。
- 两个后端复用 `BrowserPageController`、frame、键位和控件检查。
- `BrowserResearch` 使用内置页面搜索和读取正文。
- `BrowserHost` 持有内置视图、下载、弹窗与网站权限。

Runtime 不依赖 Electron。宿主将浏览器注册为能力，在线设备才提供实际执行。
外部浏览器保留自己的 Cookie；内置页面使用账号分区。
两个后端不自动共享网站登录态。

## 2. 身份、连接与授权

引擎通过 MCP `_meta` 注入真实 `session_id` 和 `tool_call_id`。
工具参数不能自报账号、会话或调用身份。
宿主从 runtime 登记取得账号、模式、工具开关和模型能力。

Agent MCP 与界面 MCP 共用随机回环端口，使用不同路由。
请求必须携带当前 runtime/engine 代次的 bearer。
Host 校验本机地址，拒绝带网页 Origin 的直连。
界面通过 runtime 的 `/cap` 代理访问，不取得 bearer。

安装并连接扩展后，Agent 可使用该浏览器的 HTTP(S) 页面。
`browser_tabs` 只发现页面，第一次操作才接管并挂载调试器。
同一外部标签页同一时间只归一个会话。
内置页面另外绑定工作台、账号和会话，不跨会话枚举。

授权不再按 30 分钟空闲或 8 小时总时长失效。
`expiresAt: 0` 表示随连接和会话存活。
协议仍接受明确的正数到期时间，并继续检查到期。
关闭会话、切换账号、撤权、断线和 runtime 重置仍会收回控制。
重启后不恢复旧授权或元素引用。

HTTP(S) 是页面边界，不维护网站域名白名单。
离开网页协议会停控；浏览器内部页和扩展页不可操作。
文件上传通过独立文件接口，不通过 `file://` 导航。

## 3. 工具与页面引用

工具名称、Schema、访问类型和参数解析统一定义在协议包。
MCP 和扩展均使用同一参数校验。
不同后端返回各自支持的工具，宿主只派发已协商能力。
`browser_research`、`browser_builtin_open`、`browser_recover` 在宿主执行。
`browser_focus_tab` 不进入 Agent 目录，只供用户界面调用。

页面快照合并可访问性树和可点击 DOM 候选。
原生语义目标保留角色，自定义菜单标记为 `clickable`。
普通表单值可读，密码控件标记 `protected` 并省略其值。
密码与验证码可以填写，不再强制用户接管。

`ref` 是快照内的顺序编号，如 `e1`，不是永久元素标识。
`snapshotId` 是随机生成的快照身份。
每个 frame 分别保留最近一份快照；文件控件观察也更新该 frame 快照。
观察其它 frame 或普通滚动不会直接废弃原引用。
同 frame 新快照、文档变化、暂停和撤权会使旧引用失效。
派发前重新检查 DOM 节点、名称、角色、可见性和遮挡。
填写与按键检查实际焦点，避免文本写入被脚本替换的目标。
鼠标事件使用目标 CDP 会话的坐标，同时检查父 frame 遮挡；OOPIF 不把输入发给父页面的 iframe 容器。

页面执行器支持：

- 单击、双击、左键、右键、中键、悬停和同 frame 拖动。
- 文本、密码、日期、时间、颜色、范围与原生下拉选项。
- 字符、功能键和带 Control、Alt、Shift、Meta 的组合键。
- iframe、OOPIF、Shadow DOM、JS 对话框和文件控件。
- 分页正文、截图、等待和页面导航。
- 页面隔离上下文中的 JavaScript 表达式与 Promise。

`browser_evaluate` 共享页面 DOM，不共享网页脚本全局变量。
它按交互工具调度；异常或取消不保证之前没有副作用。
脚本打开弹窗时返回 executionPending 与弹窗信息。
处理弹窗后读取页面确认结果，不重放脚本以索取返回值。
不开放任意 CDP 方法或系统输入接口。

## 4. 内置页面、弹窗与网站权限

`automationPages` 枚举会话内全部 HTTP(S) 页面，包括后台检索页和弹窗。
`restore` 仍只恢复用户展示过的面板页与选中状态。
后台页面不挂载到工作台，不因 Agent 操作抢走聊天焦点。
面板显隐只跟随用户选择，工具没有 `visible` 参数。

`BrowserPopups` 允许原生 `window.open`，保留 opener 与浏览器分区。
弹窗不替换父页，并进入同会话的工具枚举。
后台父页产生的弹窗保持隐藏。
关闭工作台、会话或账号时回收其弹窗。
`browser_close_tab` 可关闭已接管的内置或外部页面，不限定 Agent 自建页。

`installBrowserPermissions` 安装每个账号分区的网站权限回调。
全屏、指针锁定和已净化剪贴板写入直接允许。
其它网站权限首次询问并保存选择，不再全部拒绝。
选择按账号、网站 origin 与权限类型隔离；麦克风与摄像头分别保存。
同一次并发请求合并询问，页面退出归属或导航后丢弃迟到选择。
系统设备授权仍由操作系统决定。

设备 `prefs.json.browserSitePermissions` 保存这些选择。
该键只由 main 写入，不进入 renderer 的偏好写入白名单。
设置中的「重置网站权限」清除当前登录账号的选择。
主进程复核账号，重置会使旧询问失效；刷新网页后可重新申请。
删除账号数据时也清理对应选择。

## 5. 搜索与长正文

`browser_research` 接受一至八条查询，默认百度，可选择 Bing 或 Google。
工具不规定至少三条查询、公司研究模板或固定词数。
每条查询最多 4096 字符；编码后的 URL 统一允许 65,536 字符。
工具参数、页面发现和宿主导航共用此上限，避免中文编码后被截断。
导航同步失败时立即撤销加载监听与计时器。
候选提取只读取搜索页面，URL 和长度由宿主校验。
搜索页面结构改变可能需要更新提取器。

`browser_builtin_open` 返回首段正文与分页信息。
`browser_read` 使用当前页面和 offset 续读，不再次导航。
正文默认每段 32,768 字符，可指定最多 100,000 字符。
返回 `total`、`truncated` 和 `nextOffset`，不再只返回 4,000 字符。
正文变化时 offset 以本次读取内容为准，不是文档持久游标。

检索和交互按真实 WebContents 共用队列。
每次导航重新检查暂停、接管、未知结果和撤权状态。
会话内独立后台页使用独立队列。

## 6. 队列、取消与恢复

交互 intent 在派发前落盘，结果回写同一操作记录。
重复 `tool_call_id` 且参数相同，返回已有回执。
同一调用 ID 对应不同参数时返回 `operation_conflict`。
不因连接丢失而自动重放点击、提交或脚本。

无法确定执行结果时，页面进入 `outcome_unknown`。
观察工具仍可读取，普通交互被阻止。
如果存在 JavaScript 弹窗，可先观察并处理该弹窗。
处理弹窗不清除原未知结果，且旧恢复快照失效。
Agent 取新快照核对后，可用 `browser_recover` 提交快照 ID 和原操作 ID。
宿主核对最新观察、原操作和授权 revision，再恢复后续交互。
恢复不会执行旧动作，恢复后须重新观察元素引用。

用户暂停或接管会清除恢复依据，并保留独立的用户暂停标记。
Agent 不能通过重新观察或 `browser_recover` 解除用户暂停。
用户界面仍可核对和恢复未知结果。

取消中止等待和继续派发，不承诺回滚已发生的网页请求。
填写成功仅表示浏览器接受输入，不代表业务提交成功。
脚本可能在取消等待后继续运行，需读取页面确认结果。

宿主在 `plan` 模式允许观察工具，拒绝交互工具。
引擎仍有自己的 MCP 权限判断；宿主放开观察不等于整个计划模式可用。
`auto`、`bypassPermissions` 不会绕过用户暂停和会话归属。

## 7. 文件、记录与资源预算

`browser_upload` 接受 `paths` 或 `fileIds`，两者互斥。
路径必须是执行设备的绝对路径。
宿主通过既有 `BrowserUploads` 复制、校验摘要并取得租约。
网页取得副本，原文件之后变化不改变正在上传的内容。
工具返回只表示选中文件，网页可能在后续提交时读取副本。
成功或执行结果未知时，副本保留到页面关闭或解除控制。
确定未执行的路径上传失败后立即回收，不留下可复用句柄。
手动暂存的句柄仍可供后续操作使用；句柄过期不删除页面已选中的副本。

每次最多十个文件，单文件最多 64 MiB，账号暂存最多 256 MiB。
手动暂存句柄有效十五分钟；撤权或重启后清理旧副本。
在途租约结束前保留副本，避免文件上传中途被删除。

扩展下载需获得浏览器 downloads 权限。
只跟踪工具发起的下载，保留浏览器危险下载判定。
撤权取消未完成下载，完成文件由浏览器保存。
内置页面的原生下载由 BrowserHost 保存并通知用户，不宣称支持扩展下载工具。

操作记录路径为 `profiles/<accountId>/browser/sessions/<sessionId>/`。
`operations.jsonl` 保存 intent、回执及原工具调用 ID。
`artifacts/` 保存截图和结构；`uploads/` 保存暂存副本。
删除墓碑阻止迟到结果重建已删会话。
界面按工具调用 ID 查询历史，不恢复引擎或页面授权。

输入正文、prompt 和脚本在宿主操作摘要中仅记录长度。
普通快照可包含表单内容；截图与脚本输出没有通用脱敏承诺。
宿主日志不打印 bearer 和密码输入正文。

快照最多 1,000 个节点、60 KiB 节点正文，优先保留交互引用。
自定义 DOM 候选最多检查 200 个，超额明确报告 omitted。
截图最多 2 MiB，结构产物最多 128 KiB，账号产物最多 256 MiB。
消息与请求最多 8 MiB；大消息通过不超过 256 KiB 的帧传输。
填写文本最多 1,048,576 字符，URL 最多 8,192 字符。
这些是资源预算；不限制网站的业务类型。

## 8. 组件版本与发行

Desktop、扩展和 Go helper 当前使用协议 4。
hello 校验协议范围，并按工具名取能力交集。
不兼容版本拒绝连接，未知工具不会自动开放。
原生协议版本另有回归检查，防止只更新 TypeScript 常量。

`pnpm browser:prepare` 构建发行版 helper 和扩展。
`pnpm browser:prepare:dev` 构建开发版；两者使用不同扩展身份和端点。
源码改动后须重新构建并重新加载扩展，运行中的桌面端也须更新。

发行包携带固定扩展和独立 Go helper，不要求用户安装 Node。
macOS/Linux 使用用户级 NativeMessagingHosts，Windows 使用 HKCU。
AppImage helper 复制到稳定目录，避免临时挂载路径失效。
商店身份、平台签名、安装升级与卸载需按发行环境验收。
Safari、Firefox、系统浏览器 UI 与屏幕坐标操作尚未提供。

## 9. 验证入口

| 入口 | 验证范围 |
|---|---|
| 扩展 `test` | 参数、桥接协议、文档身份、暂停恢复和下载回收 |
| 扩展 `test:browser` | 真实 Chrome 的密码、结构化表单、键鼠、分页、frame、脚本和搜索提取 |
| Desktop `browser-control.test.mjs` | 真实 MCP 请求、路径上传、长输入、去重、未知结果恢复和用户暂停 |
| Desktop `browser-uploads.test.mjs` | 不可变副本、内容变化、租约、取消与回收 |
| Desktop `browser-permissions.test.mjs` | 网站权限询问、记忆、重置、账号隔离和迟到选择 |
| Desktop `browser-setup.test.mjs` | 权限重置 IPC 的当前账号和登录状态 |
| Web `browser-control-ui.test.ts` | 权限重置按钮、成功反馈与失败重试 |
| Desktop `browser-host.test.mjs` | 后台发现、原生视图挂载、页面恢复与焦点 |
| Desktop `browser-embedded-smoke.mjs` | 真实 Electron 的后台交互、密码、原生弹窗、opener、关闭及撤权 |
| Desktop `browser-native-bridge.test.mjs` | 真实 helper 进程、Native Messaging、分块和退出 |
| 根 `browser:smoke` | Chrome for Testing、扩展、helper、MCP 和控制界面的完整链路 |
| helper `go test ./...` | 帧编解码、扩展来源及部分写入 |

真实浏览器测试使用临时 profile 和本机 fixture，不连接用户网站。
Chrome for Testing 可通过 `MONKEYAI_TEST_CHROME` 指定。
截图保存在 `.cache/browser-tests/`。

2026-09-17 的 Chrome/Edge 和打包记录属于历史验收，不能证明本轮行为。
2026-10-23：23 项扩展测试、16 项真实 Chrome 页面测试、78 项宿主测试、7 项 Web 界面测试通过。
Chrome for Testing 153.0.8010.12 的完整扩展链路通过，包含工具返回后的文件读取、脚本弹窗处理及异常后的观察与恢复。
真实 Electron 内置浏览器冒烟通过，覆盖密码、后台登录弹窗和 opener。
Web、扩展、Desktop、Win7 类型检查、定向 ESLint、依赖分层检查和 Go helper 测试通过。
开发版与发行版的扩展/helper 已重新构建。
本轮扩展截图位于 `.cache/browser-tests/95adae43/`。
Windows/Linux 原生设备授权、平台安装与更新仍须各平台验收。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
