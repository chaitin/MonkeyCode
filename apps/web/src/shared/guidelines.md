# apps/web/src/shared/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `ErrorBoundary.tsx`：React 渲染错误边界；通过 fallback 与 resetKeys 恢复局部界面。
- `errors.ts`：先解包 RPC、IPC 原因码再匹配本地化提示，覆盖配置冲突、大小限制、设备隔离及本机提交记录错误。
- `file-preview.ts`：浏览器降级 HTML 的 CSP 与项目预览入口判断。
- `model-brand.ts`：按模型信息匹配品牌标识和图标。
- `model-brand-icons.ts`：由脚本生成的品牌 SVG 数据，不手工改写。
- `notifications.css`：界面通知的展示样式。
- `notify-error.ts`：错误提示入口，复用错误文案解析与通知展示。
- `ui/activity.css`：运行指示样式——进行中节点 running-node、活动行的四点阵 activity-glyph（2×2 方块顺时针依次亮起）与文字扫光 activity-shine（色调可用变量换）；关闭动效时都退回静态。由 app/providers 全局引入。
- `session-ui-state.ts`：按会话保存本机布局；媒体模型等执行配置由 runtime 的会话投影提供，不再从布局缓存回显。
- `workspace-image-drag.ts`：工作区图片拖动到消息输入区的元数据约定。
- `workspace-path.ts`：跨平台工作区路径和 file URI 的显示与解析。

子模块：

- [theme/guidelines.md](theme/guidelines.md)：系统明暗与界面主题。

- [prefs/guidelines.md](prefs/guidelines.md)：宿主偏好持久化与工作台间的界面同步。

- [i18n/guidelines.md](i18n/guidelines.md)：语言切换与界面文案。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
