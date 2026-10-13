# apps/web/src/pages/settings/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `ClampedText.tsx`：说明文字截断与全文气泡；测量实际高度后决定是否显示。
- `HeaderEditor.tsx`：请求头行编辑、校验与遮蔽值转换；凭证、新建连接器和本地 MCP 共用。
- `ResourceEditor.tsx`：常显的共享按钮、资源操作菜单与编辑、删除、预览弹窗；写入失败时保留输入。
- `ResourceGroup.tsx`：资源来源、检索、默认启用筛选与分页控件。
- `ResourceItems.tsx`：只读专家详情；展示指令、规则、技能和连接器依赖。
- `ResourceList.tsx`：资源表格、列表行、创建者与创建按钮；分区注入具体操作。
- `SettingsDialog.tsx`：组合设置导航和分区内容，覆盖当前工作台。
- `SettingsSection.tsx`：按分区标识渲染设置内容，组合外观选项；主题色色块挂自己的 data-accent 取色，不重复定义色值；颜色名只在悬停或键盘聚焦时提示。
- `shared.tsx`：配置加载、刷新、重启提示与路径入口；等待运行时连接。

子模块：

- [sections/guidelines.md](sections/guidelines.md)：具体设置分区与资源配置弹窗。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
