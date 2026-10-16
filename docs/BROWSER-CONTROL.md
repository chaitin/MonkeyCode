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

修改扩展源码后重新构建，并在浏览器扩展管理页重新加载扩展。native host 异常退出时可在设置的「连接管理」中点击「重新连接」重启连接组件。

工作区「浏览器 → 系统浏览器」和「设置 → 浏览器」使用相同的连接引导：

1. 点击「开始连接」，应用准备本机连接并展开安装说明；本机连接已准备好时显示「查看安装步骤」。
2. 选择 Chrome 或 Edge，复制对应的扩展管理地址，在浏览器地址栏粘贴并打开。
3. 开启「开发者模式」，点击加载已解压扩展的按钮，再复制并选择扩展文件夹。安装完成后自动显示已连接的浏览器；「检查连接」会重新查询宿主连接状态。

扩展始终从签名包内的 `Resources/browser-extension` 加载，不复制到可写目录：同一个扩展 ID 落在用户可写的位置，等于把它交给任何能写主目录的进程。macOS 的选择框不能点进 `.app` 包，但「前往文件夹」（⌘⇧G）接受包内路径，所以按钮复制的就是那条路径（Windows 粘进「文件夹」栏，Linux 按 Ctrl+L）。开发环境直接用 `apps/browser-extension/dist-dev`。完整路径默认收在「查看文件夹路径」中。当前仓库交付可加载的扩展文件；商店发布是独立的发行步骤。

连上之后对话默认就带浏览器工具：直接说要打开的网址，或让 Agent 自己在 `browser_tabs` 里挑一个你已经打开的页面。「AI 使用的网页」列出本对话用过的网页，每张卡片并排提供「查看网页」「暂停 AI 操作」和「停止使用此网页」，操作结果通过 toast 提示。暂停后可自行操作，再点「继续 AI 操作」；停止使用会释放当前页面但不关闭网页，后续任务仍可重新使用。列表标题右侧的「关闭此对话的浏览器访问」会关闭本对话的全部浏览器工具。连接尚未完成时不显示空页面列表。

设置中「连接管理 → 断开所有浏览器」会断开浏览器并清理本安装实例的 native host 注册，影响所有对话；之后可再次连接。它保留会话历史和用户的浏览器页面。

## 范围与边界

`browser_tabs` 列出该浏览器所有 http(s) 标签页，对话可以接管其中任意一个、或新开任意网站。列表本身不接管任何页面，第一次对某个标签页用工具时才挂上调试器；用户解除之后该页重新出现在列表里，再次接管是一次新的授权（句柄也换新）。仅存的边界是 web 本身：`chrome://`、扩展页和其它非 http(s) 页面不可见也不可控，标签页离开 web 会立即停控；已被别的对话占用的标签页不出现在列表里，一个标签页同一时间只归一个对话，操作串行。

对话默认带上 `monkeyai_browser`，不需要任何开启动作；手动关掉过浏览器工具的对话保持关闭。浏览器里任何一个页面的内容都可能左右 Agent 的下一步——页面文本始终按外部数据处理，但没有 origin 围栏，页面卡片上的暂停和停止使用是随时可用的刹车。

工作区不提供手动选择上传文件的入口；协议中的上传工具仍只接受宿主预先暂存的文件句柄。下载管理需先在扩展 popup 授予下载管理权限；只跟踪工具发起的下载。

浏览器面板不单独切换审批模式，沿用对话输入框中的「自动」或「免审批」设置。历史 `default` 模式仍由运行时兼容。`auto` 和 `bypassPermissions` 都不能绕过页面控制状态、暂停状态或结果待核对状态。当前引擎的 `plan` 模式不开放浏览器 MCP 工具。

## 当前代码能力与范围

| 工具 | 行为 |
|---|---|
| `browser_tabs` | 列出浏览器里所有 http(s) 标签页；列出不等于接管 |
| `browser_snapshot` | 主 frame 或指定 frame 的可访问性结构、自定义点击目标、元素引用和截断标记 |
| `browser_screenshot` | 页面 JPEG、给模型的 MCP image block、可回看的产物 |
| `browser_navigate` | 导航到任意 http(s) 地址，复用浏览器 Cookie |
| `browser_click` | 校验观察过的节点、名称、可见性和遮挡后派发点击；原生语义目标同时校验角色 |
| `browser_fill` | 普通文本控件输入；返回是否与期望文本相符，不回传字段内容 |
| `browser_press_key` | 枚举的页面按键，包含 Enter、Tab、方向键和全选 |
| `browser_scroll` | 有限距离滚动及观察到的位置 |
| `browser_wait` | 等待页面就绪、文本或 URL 片段，最多 30 秒 |
| `browser_open_tab` / `browser_close_tab` / `browser_focus_tab` | 新开一个属于本对话的页、关闭本对话开的页、将页面置前 |
| `browser_frames` | frame 关系和文档句柄，包含 OOPIF |
| `browser_dialogs` / `browser_handle_dialog` | 观察并接受 / 拒绝指定 JS dialog |
| `browser_upload_files` / `browser_file_inputs` / `browser_upload` | 查询用户选择的文件、观察文件控件并设置这些文件 |
| `browser_download` / `browser_downloads` / `browser_cancel_download` | 发起、跟踪和取消本对话为该页发起的下载 |

扩展相关工具共 21 个。源码包含主 frame、Shadow DOM、iframe/OOPIF、dialog 和文件传输实现，兼容性与故障验收逐项进行。网页弹出的新页就是普通标签页，出现在 `browser_tabs` 里。坐标工具和 Safari / Firefox 支持属于后续设计。同一 Agent MCP 另有 `browser_research` 和 `browser_builtin_open` 两个工具，用桌面内置浏览器检索或读取网页，不进入扩展能力协商。这两个工具只在后台加载和读取页面，不挂到窗口上，因此不会把用户正在输入的键盘焦点交给不可见的页面；用户打开浏览器面板时页面才挂载显示。

自定义 `div/span` 菜单缺少 ARIA 角色时，快照会根据 DOM 点击监听器或 `cursor: pointer` 补充 `clickable` 引用。补充目标限定在当前 frame，每次最多检查 200 个，超过上限会报告截断。手形光标是候选线索，不保证业务操作成功；点击仍需 `snapshotId + ref`，并复核同一节点的文字、可见性、禁用状态和遮挡。普通正文不会仅因含有目标文字就获得引用。

候选具有可见名称后才去除重复祖先，无名装饰图标不会挤掉菜单引用。快照达到 1000 个节点或 60 KiB 节点正文上限时，优先裁减没有引用的正文，并记录 `omitted`。元素状态检查沿 Shadow DOM 宿主和插槽向上检查禁用、隐藏及 inert 状态。

密码输入和验证码由用户接管。扩展默认不返回输入框值，密码字段不产生可填写引用。页面文本作为外部数据处理；工具不接受任意 JS、CDP 方法、Cookie 导出或模型指定的会话身份。

按键和文本输入会检查实际焦点所在的 frame、Shadow DOM 和控件类型。网页脚本把焦点移到未授权 iframe 或密码框时会阻止输入；填写目标被换走时不会继续把文字写入其它控件。

输入命令完成不等于业务提交成功。连接丢失且无法确定交互结果时，页面进入「等待核对结果」，后续交互停止。用户核对页面后再恢复，不能自动重放提交。

## 实现与生命周期

```text
apps/web → ACP → Runtime → OhMyAgent → MCP（monkeyai_browser）→ BrowserService
   │                ↑ capability/session                          ↓
   │                main（能力进程，经 /acp 注册浏览器能力）    native host → 扩展 → CDP
   └→ Runtime /cap → MCP（monkeyai_browser_ui）→ BrowserService：控制状态、操作记录、产物与变化通知
```

浏览器是一项能力（[运行时架构](RUNTIME-ARCHITECTURE.md)第 4 节）：main 以 ACP 客户端身份连 runtime 的 `/acp`，注册清单 `browser`。清单给出两个 MCP 服务：引擎用的 `monkeyai_browser`，界面用的 `monkeyai_browser_ui`（不进引擎配置）。两者只监听随机 loopback 端口，使用每个 Runtime / 引擎代次的随机 bearer。bearer 只出现在清单与临时资源配置里，不进入 renderer、用户 MCP 配置或会话日志；界面经 runtime 的 `/cap/monkeyai_browser_ui/mcp` 转发，转发时换上清单里的凭据。

会话的执行权限随 `_monkeyai/capability/session` 收放：`preparing` 在引擎采用新配置之前只收窄，`active` 在采用之后给出实际访问，`stopped` / `resumed` 对应取消与下一轮，`closed` / `released` 对应关闭与删除。引擎重启时 runtime 发 `_monkeyai/capability/reset`：BrowserService 撤销旧代次、换新 bearer，main 重新注册后才应答。

引擎在 MCP `tools/call` 的 `_meta` 里带上执行上下文中的真实 `session_id` 和 `tool_call_id`。宿主把 `tool_call_id` 当作必填项：缺失直接以 `invalid_browser_identity` 拒绝，任何派发之前。去重和操作记录归属都依赖这个身份可信，所以它不接受来自工具参数的值。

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

macOS / Linux 注册到用户级 Chrome 和 Edge NativeMessagingHosts；Windows 使用 HKCU 注册表键。AppImage 将 helper 复制到稳定的用户目录，避免引用卸载后消失的挂载路径。已经注册的安装实例会在下次启动时修复移动或更新后的路径。

扩展商店为项目分配签名身份后，应更新发行版 `manifest.json` 的 public key，再重新构建扩展和 helper，使 `allowed_origins` 与商店扩展 ID 一致。私钥、商店凭证不进入仓库。

## 数据与验证

浏览器操作记录归 main 管理，路径为 `profiles/<accountId>/browser/sessions/<sessionId>/`。`operations.jsonl` 记录 intent、结果、拒绝及不确定状态；`artifacts/` 存放页面结构和截图。删除墓碑保存在 `browser/deleted.jsonl`，防止在途操作重新创建已删除记录。

页面元素引用、控制状态和列出的标签页句柄只在内存中存在。单截图上限 2 MiB，单结构产物上限 128 KiB，每账号浏览器产物总量上限 256 MiB；清理旧产物后仍保留操作摘要。引擎自己的会话历史可能同时保存工具内容及图片，该配额只约束宿主产物。

上传副本保存在会话 `uploads/` 下，单文件 64 MiB、每授权最多 10 个有效文件、每账号暂存 256 MiB，句柄有效期 15 分钟。过期、撤权和重启后自动回收副本，在途操作用租约保护文件。解除页面控制会取消可管理的未完成任务下载，已完成文件保留；下载权限被用户撤销时需在浏览器管理，或恢复权限后重试清理。发现下载跳转到未授权来源时，禁止回传文件路径并取消仍在进行的下载；这不等于跳转前的网络拦截。

验证命令：

```sh
pnpm check
pnpm browser:smoke
```

`browser:smoke` 使用 Chrome for Testing、独立 profile、独立 native host 名称和本地 fixture，自动启动界面预览并清理进程。可以通过 `MONKEYAI_TEST_CHROME` 指定测试浏览器可执行文件。现有测试场景包含基础工具、登录态复用、密码过滤、输入回读、Shadow DOM、frame、dialog、多页、Agent 自建页、任意标签页按需接管及解除后重新接管、上传下载、重复提交保护、旧引用拒绝、暂停/恢复及 Desktop 控制面板。隔离测试扩展预置下载权限，首次授权与拒绝仍需额外验收。截图输出到 `.cache/browser-tests/`。

独立的真实引擎测试验证 MCP 图片进入模型消息、可信工具调用 ID 与历史关联、凭据不落盘；Runtime 测试验证创建、取消、模式变化、重启、恢复和删除。Go helper 测试覆盖 framing 与 origin 校验，真实进程测试覆盖 Native Messaging 双向通信和关闭。

CI 安装 Chrome for Testing，执行端到端验证并保存截图。本轮 macOS arm64 验收通过 791 项 Node 测试、Go helper 测试、真实 Electron Runtime 检查，以及 Chrome for Testing 152.0.7977.75 / Edge 148.0.3967.70 的全部工具与控制界面测试。已构建 `apps/desktop/dist/mac-arm64/MonkeyAI.app` 并核对资源和 fuses；Windows / Linux helper 交叉编译通过，注册逻辑由平台参数测试覆盖，系统级安装/签名仍由对应平台发布流程验证。
