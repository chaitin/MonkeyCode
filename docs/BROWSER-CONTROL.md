# 浏览器控制

Desktop 通过 MonkeyAI Browser 扩展控制用户的 Chrome / Edge，直接使用该浏览器中的登录状态。装上扩展就是授权本身：没有逐页共享，也没有逐次确认。Agent 的操作经过本机 MCP 和标签页队列；用户可以暂停、接管或解除任意一个页面。

完整架构、源码对应关系、当前缺口与发布验收要求见 [Desktop 控制用户浏览器技术方案](BROWSER-CONTROL-PLAN.md)。下文描述当前工作区能力，平台支持以实际发布验收为准。

## 使用

开发环境先安装依赖并构建固定版本的引擎：

```sh
pnpm install --frozen-lockfile
pnpm engine
pnpm dev
```

`pnpm dev` 会准备开发版扩展和 native host。单独准备可以使用 `pnpm browser:prepare:dev`。

当前桥接协议为 4，Desktop、helper 和扩展须同步更新。修改扩展源码后重新构建，并在浏览器扩展管理页重新加载扩展。桌面侧 native host 异常退出、启动失败或握手超时时会自动退避重启；连续失败 5 次后冷却 60 秒再试，连续稳定运行 30 秒后重置失败计数。协议版本不匹配时不自动重试，需要修复安装或更新。仍可在设置的「连接管理」中点击「重新连接」立即重试。主动断开所有浏览器或退出应用会取消待执行的重启。重启只恢复连接组件，不重放结果不确定的浏览器操作。

工作区「浏览器 → 系统浏览器」和「设置 → 浏览器」使用相同的连接引导：

1. 点击「开始连接」，应用准备本机连接并展开安装说明；本机连接已准备好时显示「查看安装步骤」。
2. 选择 Chrome 或 Edge，复制对应的扩展管理地址，在浏览器地址栏粘贴并打开。
3. 开启「开发者模式」，点击加载已解压扩展的按钮，再复制并选择扩展文件夹。安装完成后自动显示已连接的浏览器；「检查连接」会重新查询宿主连接状态。

扩展默认从签名包内的 `Resources/browser-extension` 加载，不复制到可写目录：同一个扩展 ID 落在用户可写的位置，等于把它交给任何能写主目录的进程。AppImage 是唯一例外：它把资源挂在 `/tmp/.mount_*` 的随机目录里，进程退出就卸载，浏览器记住的路径下次必然失效，所以启动时把扩展复制到 `${userData}/browser-extension`（默认 `~/.config/MonkeyAI/browser-extension`，目录 0700，按版本标记整份刷新），界面展示和复制按钮都用这条稳定路径；数据位置迁移后路径随之变化，需要在浏览器里重新选择一次扩展目录。其余平台（deb、Windows、macOS）仍只复制路径文本。macOS 的选择框不能点进 `.app` 包，但「前往文件夹」（⌘⇧G）接受包内路径，所以按钮复制的就是那条路径（Windows 粘进「文件夹」栏，Linux 按 Ctrl+L）。开发环境直接用 `apps/browser-extension/dist-dev`。完整路径默认收在「查看文件夹路径」中。当前仓库交付可加载的扩展文件；商店发布是独立的发行步骤。

连上之后对话默认就带浏览器工具：直接说要打开的网址，或让 Agent 自己在 `browser_tabs` 里挑一个你已经打开的页面。「AI 使用的网页」列出本对话用过的网页，每张卡片并排提供「查看网页」「暂停 AI 操作」和「停止使用此网页」，操作结果通过 toast 提示。暂停后可自行操作，再点「继续 AI 操作」；停止使用会释放当前页面但不关闭网页，后续任务仍可重新使用。列表标题右侧的「关闭此对话的浏览器访问」会关闭本对话的全部浏览器工具。连接尚未完成时不显示空页面列表。

设置中「连接管理 → 断开所有浏览器」会断开浏览器并清理本安装实例的 native host 注册，影响所有对话；之后可再次连接。它保留会话历史和用户的浏览器页面。

## 在对话中点名浏览器或标签页

已有会话输入 `@` 可同时搜索工作区文件、内置浏览器、已连接的系统浏览器和它们的标签页。按页面标题或域名查找。同一浏览器中的同名页另列站点与路径，例如 /orders/123；路径仍相同的显示标签页编号，不复制查询串或片段。可以用显示出的路径或编号筛选；需要比对时可以在同一条消息里选两页。在同一输入框里复制或剪切完整标签再贴回会保留引用；贴到另一会话或纯文本编辑器只带名称，不会指定页面。候选只做发现，不授予权限、不激活页面。首页在会话建立前不枚举系统浏览器页面。

浏览器引用按会话和本次连接匹配；页面引用还核对标签页身份、标题和完整地址。发送和实际使用时分别核对，已关页、断开、换址或宿主重启要求重选，不用同名页顶替。关闭了浏览器工具的会话不会列出浏览器。选浏览器不改变消息里另一个目标。选择具体页面的任务应按来源分别报告结果。

当前扩展按页列举在线标签；旧扩展仍只能返回单次枚举的前 128 项。桌面不因所有来源合计超过 256 项而丢弃在线页的引用。隔离环境运行 `node apps/desktop/scripts/browser-smoke.mjs --mentions` 可用真实内置页与 Chrome 扩展核对结果及断连。

## 范围与边界

`browser_tabs` 列出该浏览器所有 http(s) 标签页，对话可以接管其中任意一个、或新开任意网站。列表本身不接管任何页面，第一次对某个标签页用工具时才挂上调试器；用户解除之后该页重新出现在列表里，再次接管是一次新的授权（句柄也换新）。仅存的边界是 web 本身：`chrome://`、扩展页和其它非 http(s) 页面不可见也不可控，标签页离开 web 会立即停控；已被别的对话占用的标签页不出现在列表里，一个标签页同一时间只归一个对话，操作串行。

对话默认带上 `monkeyai_browser`，不需要任何开启动作；手动关掉过浏览器工具的对话保持关闭。浏览器里任何一个页面的内容都可能左右 Agent 的下一步——页面文本始终按外部数据处理，但没有 origin 围栏，页面卡片上的暂停和停止使用是随时可用的刹车。

上传工具接受执行设备的绝对路径，也接受已暂存的文件句柄。Agent 生成的文件可直接上传，无需手动选择。宿主先复制文件并校验内容。文件选中后，成功或结果未知的操作保留副本到页面关闭或解除控制，供网页稍后提交；确定失败的路径上传立即回收。下载管理需先在扩展 popup 授予下载权限；只跟踪工具发起的下载。

浏览器面板不单独切换审批模式，沿用对话输入框中的「自动」或「免审批」设置。历史 `default` 模式仍由运行时兼容。`auto` 和 `bypassPermissions` 都不能绕过页面控制状态、暂停状态或结果待核对状态。宿主在 `plan` 模式允许观察工具，拒绝交互工具；引擎自身的 MCP 权限判断仍可能阻止调用，不能据此宣称整个引擎已支持计划模式浏览器。

## 当前代码能力与范围

| 工具 | 行为 |
|---|---|
| `browser_tabs` | 列出外部浏览器 HTTP(S) 标签页，以及本会话的内置前台页、后台页和原生弹窗；列出不等于接管 |
| `browser_snapshot` | 主 frame 或指定 frame 的可访问性结构、自定义点击目标、元素引用和截断标记 |
| `browser_screenshot` | 页面 JPEG、给模型的 MCP image block、可回看的产物 |
| `browser_navigate` | 导航到任意 http(s) 地址，复用浏览器 Cookie |
| `browser_click` / `browser_hover` / `browser_drag` | 校验节点后点击、悬停或拖到同 frame 的另一元素；点击支持右键、中键和双击 |
| `browser_fill` / `browser_select` | 填写文本、密码、日期、时间等控件，或按值选择原生下拉选项；返回值匹配结果 |
| `browser_press_key` | 字符、功能键和组合键；`Mod` 对应当前平台的 Command 或 Control |
| `browser_scroll` | 有限距离滚动及观察到的位置 |
| `browser_wait` | 等待页面就绪、文本或 URL 片段，最多 30 秒 |
| `browser_open_tab` / `browser_close_tab` | 在外部浏览器新开页面；关闭已接管的外部或内置页面，包含用户原先打开的页面 |
| `browser_frames` | frame 关系和文档句柄，包含 OOPIF |
| `browser_dialogs` / `browser_handle_dialog` | 观察并接受 / 拒绝指定 JS dialog |
| `browser_upload_files` / `browser_file_inputs` / `browser_upload` | 查询暂存文件、观察文件控件，并上传绝对路径或文件句柄指定的文件 |
| `browser_download` / `browser_list_downloads` / `browser_cancel_download` | 内置或外部浏览器均可发起、跟踪和取消本对话为该页发起的下载；按下载编号可单查当前状态，不传编号则列出记录；查询不等待，完成后才返回本地路径，内置下载不依赖扩展 |
| `browser_read` | 不导航，按偏移连续读取当前页面或 frame 正文 |
| `browser_evaluate` | 在页面隔离上下文执行脚本；正常返回 JSON 值，遇到 JS dialog 返回待处理状态 |
| `browser_recover` | 观察未知结果后恢复后续操作，不重放原动作 |

`browser_research`、`browser_builtin_open` 和 `browser_recover` 在宿主执行，不进入扩展能力协商。各标签页的 `tools` 返回实际可用能力。`browser_focus_tab` 仅供用户界面调用，Agent 不控制面板显隐或系统焦点。

脚本打开 JS dialog 时，`browser_evaluate` 返回 `executionPending: true` 和 dialog。调用 `browser_handle_dialog` 后，原脚本继续执行；不要重放脚本。若先前操作已进入结果未知状态，仍可观察并处理 dialog，再取得新快照并调用 `browser_recover`。用户主动暂停时，交互仍需先由用户恢复。

内置浏览器与扩展复用页面执行器。网页弹出的新页出现在 `browser_tabs` 中；内置弹窗保留 `window.opener` 和原分区，不把父页面改成弹窗地址。后台父页产生的弹窗保持隐藏。网站申请摄像头、麦克风、定位等权限时，宿主首次询问并按账号和网站记住选择；可在设置中点击「重置网站权限」，刷新网页后重新申请。重置仅作用于当前登录账号，旧弹窗的迟到选择不会重新写回；全屏、指针锁定和已净化的剪贴板写入直接允许。系统授权和网站自身要求仍生效。

检索支持一至八条查询，每条最多 4,096 字符，默认百度，可选择 Bing 或 Google；不再要求至少三条或固定查询策略。URL 在参数、宿主和扩展共用 65,536 字符上限，覆盖中文查询编码后的地址。打开正文默认返回 32,768 字符，并提供 `total`、`truncated` 和 `nextOffset`，截断时使用返回的 `tabId`、`textVersion` 和 `nextOffset` 调用 `browser_read` 续读（`offset` 取 `nextOffset`），正文未变时无需重新打开网页。原页消失或版本不一致时，丢弃已读片段，从原网址重新读取，不从同名标签中猜选。后台页面不挂载到工作台；只有用户显示面板才挂载。Safari / Firefox 与屏幕坐标工具仍未提供。

自定义 `div/span` 菜单缺少 ARIA 角色时，快照会根据 DOM 点击监听器或 `cursor: pointer` 补充 `clickable` 引用。补充目标限定在当前 frame，每次最多检查 200 个，超过上限会报告截断。手形光标是候选线索，不保证业务操作成功；点击仍需 `snapshotId + ref`，并复核同一节点的文字、可见性、禁用状态和遮挡。普通正文不会仅因含有目标文字就获得引用。

候选具有可见名称后才去除重复祖先，无名装饰图标不会挤掉菜单引用。快照达到 1000 个节点或 60 KiB 节点正文上限时，优先裁减没有引用的正文，并记录 `omitted`。元素状态检查沿 Shadow DOM 宿主和插槽向上检查禁用、隐藏及 inert 状态。

密码框有可填写引用，允许按任务需要输入密码或验证码。普通表单值会进入快照，密码值在普通快照中省略，并标记 `protected`。这不是对截图、页面正文或显式脚本读取的通用脱敏承诺。

`ref` 是当前快照中的顺序编号，如 `e1`，不是随机数或永久元素 ID。随机 `snapshotId` 区分快照；每个 frame 分别保留最近一份快照。观察另一个 frame 或普通滚动不会直接废弃原引用。同 frame 重新快照、文档变化或暂停会使对应旧引用失效；操作前仍校验节点身份和当前状态。

`browser_evaluate` 支持页面隔离上下文中的 JavaScript 和 Promise，可访问 DOM，但不共享网页脚本的全局变量。取消只停止等待，无法撤销已经发生的脚本副作用。工具不接受任意 CDP 方法或模型自报的会话身份。

按键和文本输入会检查实际焦点所在的 frame、Shadow DOM 和控件类型。网页脚本把填写焦点移到其它控件时会阻止继续输入；按键仍检查实际 frame 和控件，密码框不再被单独禁止。

输入命令完成不等于业务提交成功。连接丢失且无法确定交互结果时，页面进入「等待核对结果」，后续交互停止。Agent 可先取新快照核对，再用 `browser_recover` 提交该快照和原操作 ID 以继续；恢复不会重放原动作。用户暂停或接管后，Agent 不能自行解除。用户也可通过界面核对恢复。

## 实现与生命周期

```text
apps/web → ACP → Runtime → OhMyAgent → MCP（monkeyai_browser）→ BrowserService
   │                ↑ capability/session                          ↓
   │                main（能力进程，经 /acp 注册浏览器能力）    native host → 扩展 → CDP
   └→ Runtime /cap → MCP（monkeyai_browser_ui）→ BrowserService：控制状态、操作记录、产物与变化通知
```

浏览器是一项能力（[运行时架构](RUNTIME-ARCHITECTURE.md)第 4 节）：main 以 ACP 客户端身份连 runtime 的 `/acp`，注册清单 `browser`。清单给出两个 MCP 服务：引擎用的 `monkeyai_browser`，界面用的 `monkeyai_browser_ui`（不进引擎配置）。两者只监听随机 loopback 端口，使用每个 Runtime / 引擎代次的随机 bearer。bearer 只出现在清单与临时资源配置里，不进入 renderer、用户 MCP 配置或会话日志；界面经 runtime 的 `/cap/monkeyai_browser_ui/mcp` 转发，转发时换上清单里的凭据。

会话的执行权限随 `_monkeyai/capability/session` 收放：`preparing` 在引擎采用新配置之前只收窄，`active` 在采用之后给出实际访问，`stopped` / `resumed` 对应取消与下一轮，`closed` / `released` 对应关闭与删除。引擎重启时 runtime 发 `_monkeyai/capability/reset`：BrowserService 撤销旧代次、换新 bearer，main 重新注册后才应答。

引擎在 MCP `tools/call` 的 `_meta` 里带上执行上下文中的真实 `session_id` 和 `tool_call_id`，子代理另带 `parent_session_id`。未独立登记的子代理按父会话访问同一组外部与内置页面，实时沿用父会话的工具范围、计划模式、暂停、接管和撤权状态；已独立登记的会话始终使用自己的授权，不因携带父会话字段绕过限制。父子操作共用页面队列，但回执、去重身份及产物仍按各自 `session_id` 隔离。宿主把 `tool_call_id` 当作必填项：缺失直接以 `invalid_browser_identity` 拒绝，任何派发之前。身份字段只取自引擎注入的 `_meta`，不接受模型填写的工具参数。

新建和恢复会话通过 `session/create.resource_config` 下发宿主 MCP，并用 `preload_tools` 预加载已启用的 `browser_tabs` 入口。引擎在创建期间完成工具发现，其他浏览器工具通过 `CapabilitySearch → ToolLoad` 按需加载；明确打开的单工具开关也可加入预加载清单。预加载只准备 Schema，宿主仍在引擎返回真实会话 ID 后才登记执行权限。资源收紧先更新宿主执行范围；取消先停止浏览器派发；引擎退出、Runtime 重启和账号切换撤销旧实例的访问。

现有 `session/load` 会恢复引擎。新增的浏览器历史查询直接读宿主记录，不调用 `session/load`，也不恢复页面授权。关闭会话只解除外部页面控制，删除会话同时删除本会话浏览器记录；用户的标签页和网站登录态由浏览器持有。

完整状态和协议实现分别见 `packages/protocol/src/browser.ts`、`apps/desktop/src/main/browser/`（`capability.ts` 是清单与生命周期映射）、`apps/runtime/internal/session/capabilities.go` 和 `apps/browser-extension/src/`。

## 安装与打包

`pnpm browser:prepare` 构建发行版扩展和 helper；`pnpm browser:prepare:dev` 构建开发版。两者使用不同扩展 ID、native host 名称、helper 可执行文件和本地管道，开发注册不会覆盖发行版连接。

| 内容 | 发行版 | 开发版 |
|---|---|---|
| 扩展输出 | `apps/browser-extension/dist` | `apps/browser-extension/dist-dev` |
| 扩展 ID | `libpbmcohgkicjmbieofcjgkkgpdgfje` | `bphjfjelgdfihghgkbidaeeepihmfikk` |
| native host 名称 | `com.chaitin.monkeyai.browser` | `com.chaitin.monkeyai.browser.development` |
| helper | `monkeyai-browser-host[.exe]` | `monkeyai-browser-host-dev[.exe]` |

`pnpm package` 编译目标平台的 helper、构建扩展并复制到安装包，验证文件完整性、架构和扩展身份匹配。发行包排除开发版 helper。原有 Electron fuses 保持关闭 RunAsNode 等能力，helper 是独立 Go 程序。

macOS / Linux 注册到用户级 Chrome 和 Edge NativeMessagingHosts；Windows 使用 HKCU 注册表键。逐个浏览器登记：某个浏览器写不进去（例如目录权限不允许）时只在连接状态里回传警告，其余浏览器照常完成安装与连接，全部失败才报错；未写成功的那个会在下次启动重试。AppImage 将 helper 与扩展分别复制到稳定的用户目录，避免引用卸载后消失的挂载路径。已经注册的安装实例会在下次启动时修复移动或更新后的路径。

扩展商店为项目分配签名身份后，应更新发行版 `manifest.json` 的 public key，再重新构建扩展和 helper，使 `allowed_origins` 与商店扩展 ID 一致。私钥、商店凭证不进入仓库。

## 数据与验证

浏览器操作记录归 main 管理，路径为 `profiles/<accountId>/browser/sessions/<sessionId>/`。`operations.jsonl` 记录 intent、结果、拒绝及不确定状态；`artifacts/` 存放页面结构和截图。删除墓碑保存在 `browser/deleted.jsonl`，防止在途操作重新创建已删除记录。

页面元素引用、控制状态和列出的标签页句柄只在内存中存在。授权以连接和会话生命周期为准，`expiresAt: 0` 表示不按空闲时长到期；不再有 30 分钟空闲和 8 小时总时长限制。单截图上限 2 MiB，单结构产物上限 128 KiB，每账号浏览器产物总量上限 256 MiB；清理旧产物后仍保留操作摘要。引擎自己的会话历史可能同时保存工具内容及图片，该配额只约束宿主产物。

上传副本保存在会话 `uploads/` 下，单文件 64 MiB、每授权最多 10 个有效暂存句柄、每账号暂存 256 MiB。手动暂存句柄有效期 15 分钟；已选进网页的副本保留到页面关闭或解除控制，句柄过期只停止复用。未选中的副本到期回收，确定失败的路径上传立即回收。撤权和重启回收副本，在途操作用租约延后删除。

解除页面控制会取消可管理的未完成任务下载，已完成文件保留；下载权限被用户撤销时需在浏览器管理，或恢复权限后重试清理。发现下载跳转到未授权来源时，禁止回传文件路径并取消仍在进行的下载；这不等于跳转前的网络拦截。

验证命令：

```sh
pnpm check
pnpm browser:smoke
```

`browser:smoke` 使用 Chrome for Testing、独立 profile、独立 native host 名称和本地 fixture，自动启动界面预览并清理进程。可以通过 `MONKEYAI_TEST_CHROME` 指定测试浏览器可执行文件。现有测试场景包含基础工具、登录态复用、密码过滤、输入回读、Shadow DOM、frame、dialog、多页、Agent 自建页、任意标签页按需接管及解除后重新接管、上传下载、重复提交保护、旧引用拒绝、暂停/恢复及 Desktop 控制面板。隔离测试扩展预置下载权限，首次授权与拒绝仍需额外验收。截图输出到 `.cache/browser-tests/`。

独立的真实引擎测试验证 MCP 图片进入模型消息、可信工具调用 ID 与历史关联、凭据不落盘；Runtime 测试验证创建、取消、模式变化、重启、恢复和删除。Go helper 测试覆盖 framing 与 origin 校验，真实进程测试覆盖 Native Messaging 双向通信和关闭。

CI 安装 Chrome for Testing，执行端到端验证并保存截图。2026-09-17 的 macOS arm64 历史验收通过 791 项 Node 测试、Go helper 测试、真实 Electron Runtime 检查，以及 Chrome for Testing 152.0.7977.75 / Edge 148.0.3967.70 的全部工具与控制界面测试。已构建 `apps/desktop/dist/mac-arm64/MonkeyAI.app` 并核对资源和 fuses；Windows / Linux helper 交叉编译通过，注册逻辑由平台参数测试覆盖，系统级安装/签名仍由对应平台发布流程验证。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
