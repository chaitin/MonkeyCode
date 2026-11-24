# apps/web/src/features/projects/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `CreateProjectDialog.tsx`：提交时先校验目录，再校验名称。收集项目名称与文件夹，通过项目 store 创建记录。
- `DirectoryPickerDialog.tsx`：远程设备的目录浏览、分页选择与单层创建；创建成功后进入新目录，选择只返回已加载的目标绝对路径。读取失败后刷新重试当前导航目标，不沿用旧目录，也不重放创建。创建期间阻止重复提交及导航；失败保留名称，组合输入的 Escape 留给输入法，普通 Escape 仅取消新建表单；账号切换丢弃迟到结果。
- `useFolderPicker.tsx`：按窗口目标选择原生或远程目录入口，账号变化和卸载取消未完成选择。
- `ProjectFolderSelect.tsx`：首页输入框的项目选择入口。项目和目录选项在浮层内滚动，壁纸由外层裁切。项目列表与创建入口同组，空列表只保留创建入口，加载与错误仍明确显示；独立目录另组。复用创建弹窗，成功后沿选择回调选中新项目，保留输入草稿。
- `ProjectSortMenu.tsx`：选择项目内任务的排序字段与方向，保存动作由调用方注入；开关也可由调用方接管，以便鼠标移到别的对话上时收起。
- `RelocateProjectDialog.tsx`：重新选择项目目录，保留项目身份与会话关联。
- `store.ts`：通过 ACP 读取和修改项目，隔离账号切换后的迟到响应；开合先更新本地，等值保存回执不重复通知，快速开合的旧回执不覆盖最后一次操作。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
