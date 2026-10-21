# apps/web/src/shared/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `delivery-preview.ts`：画布与工作区导航共用的交付预览操作类型。
- `ui/QuestionCard.tsx`：会话提问与视频设置共用的完整问答控件、输入投影与加载/重试状态；保留选项、自定义回答、异步保存和确认失效保护，不依赖业务 feature。
- `ErrorBoundary.tsx`：React 渲染错误边界；通过 fallback 与 resetKeys 恢复局部界面。
- `bytes.ts`：按 1024 进制格式化字节数；存储设置与上传进度共用。
- `errors.ts`：先解包 RPC、IPC 原因码再匹配本地化提示，覆盖配置冲突、大小限制、设备隔离及本机提交记录错误。
- `file-preview.ts`：浏览器降级 HTML 的 CSP 与项目预览入口判断。
- `links.ts`：产品官网与 GitHub 仓库地址，websiteUrl 给官网链接带 UTM 来源参数；官网给侧栏账号菜单与设置页「关于」，仓库地址只在「关于」，桌面 Help 菜单另有同值常量。
- `model-brand.ts`：按模型信息匹配品牌标识和图标。
- `model-brand-icons.ts`：由脚本生成的品牌 SVG 数据，不手工改写。
- `notifications.css`：界面通知的展示样式。
- `notify-error.ts`：错误提示入口，复用错误文案解析与通知展示。
- `ui/prompt-keys.ts`：画布里图片、视频生成输入框和图片处理提示框共用的回车规则：Enter 提交所在表单，Shift+Enter 换行，Windows（含浏览器）上 Ctrl+Enter 也换行，和对话输入框一致；输入法候选中的回车不算。
- `ui/activity.css`：运行指示样式——进行中节点 running-node、活动行的四点阵 activity-glyph（2×2 方块顺时针依次亮起）与文字扫光 activity-shine（色调可用变量换）；关闭动效时都退回静态。由 app/providers 全局引入。
- `session-ui-state.ts`：按会话保存本机布局；媒体模型等执行配置由 runtime 的会话投影提供，不再从布局缓存回显。
- `workspace-image-drag.ts`：工作区图片拖动到消息输入区的元数据约定。
- `workspace-path.ts`：跨平台工作区路径和 file URI 的显示与解析。

子模块：

- [theme/guidelines.md](theme/guidelines.md)：系统明暗与界面主题。

- [prefs/guidelines.md](prefs/guidelines.md)：宿主偏好持久化与工作台间的界面同步。

- [i18n/guidelines.md](i18n/guidelines.md)：语言切换与界面文案。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
