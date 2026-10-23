# apps/web/src/pages/settings/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `BackgroundControl.tsx`：本机背景图片选择、更换、删除、完整缩略图与可缩放大图；新上传默认 25% 浓度/3px 模糊，客户端默认无图片，不内置示例图。图片固定居中等比铺满，仅保留浓度/模糊滑块，不提供取景或位置调整。删除清空背景偏好和查看器缓存，不删除原始照片，失败恢复原背景，关闭设置丢弃未提交预览。

- `ClampedText.tsx`：说明文字截断与全文气泡；测量实际高度后决定是否显示。
- `HeaderEditor.tsx`：请求头行编辑、校验与遮蔽值转换；凭证、新建连接器和本地 MCP 共用。
- `InterfaceSizeControl.tsx`：原生六档界面大小滑块，宽度至多 320px，当前档位和恢复默认紧邻；窄屏换行。档位显示文字、标准对应 100%；拖动时只更新档位描述，原生 change 在松开或键盘调整时提交全局偏好；支持读屏文字。
- `ResourceEditor.tsx`：常显的共享按钮、资源操作菜单与编辑、删除、预览弹窗；写入失败时保留输入，resetKey 只清除切换表单前的提交错误、不重建遮罩和弹窗，保存中的关闭保护不变；skill_package_rejected 原因码翻成 importRejected 提示。
- `ResourceGroup.tsx`：资源来源、检索、团队资源的标签筛选、默认启用筛选与分页控件。
- `ResourceItems.tsx`：只读专家详情；展示指令、规则、技能和连接器依赖，名称按界面语言显示。
- `ResourceList.tsx`：资源表格、列表行、创建者与创建按钮；行首可换成专家头像或连接器图标；分区注入具体操作。
- `SettingsDialog.tsx`：在应用页面组合设置导航与分区；更新项复用 UpdateBadge 显示红点与读屏版本提示，稍后提醒仍保留、跳过或无更新时隐藏；接收工作台跳转，关闭或后退返回原工作台；标题只展示设置名称，资源范围由分区标识。
- `SettingsSection.tsx`：按分区标识渲染设置内容，各分区共用内容宽度；外观按主题、主题色、自定义背景、界面大小和语言排列，同级标题统一18px，主题与语言按钮以 aria-pressed 表达选中态；主题色色块挂自己的 data-accent 取色，不重复定义色值；颜色名只在悬停或键盘聚焦时提示。桌面外观组合界面大小滑块，浏览器由自身页面缩放控制。
- `TagFilter.tsx`：标签筛选弹层与行内标签；技能、专家、连接器共用，打开时读取标签目录。
- `shared.tsx`：配置加载（按界面语言本地化）、刷新、重启提示与路径入口；等待运行时连接。

子模块：

- [sections/guidelines.md](sections/guidelines.md)：具体设置分区与资源配置弹窗。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
