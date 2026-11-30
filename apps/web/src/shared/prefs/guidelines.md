# prefs/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

所有会话统一写入 workspaceChatSide、workspaceChatWidth 和 workspaceChatHeight。
浏览器页头使用设备级 browserTabsExpanded 布尔偏好，默认显示工具导航；切换到标签模式会原位替换工具导航，不增加高度；手动选择持久化并在工作台间同步，标签数量变化不改写它。
停靠支持四边，宽度限制 320–960px，高度限制 220–720px。
designChat 字段只用于旧布局恢复；每个会话的明确选择优先于全局默认。

自定义背景 `customBackground` 仅经宿主保存在本机，并在设备工作台间广播；静图是有界 data URL，动图和视频只存 `wallpaper:` 引用，字节在渲染进程的 IndexedDB。恢复时用共享契约校验，损坏值回退无背景。`backgroundPreview` 只作即时预览，不写宿主；背景保存等待宿主成功，失败不替换持久状态。

- store.ts: 恢复、校验和保存应用界面偏好（含侧栏账号行打码开关 hideIdentity，以及用户气泡 Markdown 排版开关 renderUserMarkdown，默认开，桌面宿主白名单同步放行）；主题色支持预设或 custom，自定义色 customAccent 仅恢复六位十六进制色号，切回预设仍保留；订阅宿主广播，让设备工作台共享主题、自定义色、语言和快捷键。拖出来的侧栏宽度、设计对话栏宽度和贴顶/贴底高度只在各自范围内恢复，侧栏范围常量（`SIDEBAR_WIDTH_MIN` / `MAX`）与手柄和桌面宿主白名单共用。 界面缩放 uiScale 默认 100%，仅恢复共享契约中的六档值，经宿主在设备工作台间同步。

语言偏好在设备写入成功后提交。启动读取和保存回执均不能覆盖更新的宿主广播。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
