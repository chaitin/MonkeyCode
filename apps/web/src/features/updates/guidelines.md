# apps/web/src/features/updates/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `UpdateAction.tsx`：账号菜单与设置页共用的检查 / 查看更新操作，以 RefreshIcon 表示检查更新，检查时旋转；文案与点击行为共用。调用方传入已有状态订阅和检查动作，按菜单项或普通按钮渲染。菜单项只在有新版本时于行尾写出版本号，没有更新不挂说明。已有可用版本、下载进度或正在检查时只打开弹窗；跳过版本仍允许手动检查，安装中禁用；安装包没有配置更新服务时不渲染入口。
- `UpdateBadge.tsx`：头像、更新操作和设置导航共用的红点及读屏版本说明，显示规则统一由 `updateIndicator` 决定。
- `indicator.ts`：可用、下载中、待安装和可重试下载显示提醒；没有版本或已跳过时隐藏，稍后提醒保留。
- `unavailable.ts`：更新不可用说明的文案 key，设置页与弹窗共用；鸿蒙没有侧载更新通道，unconfigured 改说只能从应用商店更新。
- `useUpdateStatus.ts`：将状态订阅接入 React，返回状态与检查动作；卸载时清理。
- `status.ts`：订阅宿主更新状态，提供手动刷新和清理；按修订号丢弃迟到响应，兼容旧宿主轮询。
- `dialog-store.ts`：独立更新弹窗的开关，以及更新、最近日志和历史日志模式。
- `UpdateDialog.tsx`：检查、下载进度、安装和发行日志弹窗；Logo 与产品名复用品牌实体，十语更新提示插值当前产品名，手动安装说明引用同一按钮名；淡描边与柔和阴影沿用公共弹窗主题；跳过与稍后提醒等待宿主写入成功，失败保留重试。宿主受理安装后，复检与调度期间禁止关闭和重复操作；发现新版后恢复下载入口。 进度与字节数跟随语言，失败原因在渲染时取词。
- `update-dialog.css`：更新日志的紧凑排版与原生下载进度条样式；版本分隔线上下各留 1em，覆盖 Markdown 长文的默认间距，仅作用于更新弹窗。
- `AutoDownloadOption.tsx`：自动下载选项等待宿主确认，提交期间禁用，失败交给调用方显示。

UpdateAction 与 UpdateDialog 共用宿主的 installPending，安装复检期间也显示安装状态并禁用操作。

回归：`test/sidebar-update.test.ts` 验证菜单和设置行为一致及头像提醒；`test/updates.test.ts` 验证真实更新弹窗与设置层叠。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
