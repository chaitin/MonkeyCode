# apps/web/src/features/projects/

> L2 | 父级: [guidelines.md](../../../guidelines.md)

成员清单：

- `CreateProjectDialog.tsx`：收集项目名称与文件夹，通过项目 store 创建记录。
- `DirectoryPickerDialog.tsx`：远程设备的目录入口、地址输入及分页选择；返回已加载的目标绝对路径。
- `useFolderPicker.tsx`：按窗口目标选择原生或远程目录入口，账号变化和卸载取消未完成选择。
- `ProjectFolderSelect.tsx`：首页项目选择入口；显示“选择项目”或当前名称，向页面返回项目或文件夹选择。
- `ProjectSortMenu.tsx`：选择项目内任务的排序字段与方向，保存动作由调用方注入。
- `RelocateProjectDialog.tsx`：重新选择项目目录，保留项目身份与会话关联。
- `store.ts`：通过 ACP 读取和修改项目，隔离账号切换后的迟到响应。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
