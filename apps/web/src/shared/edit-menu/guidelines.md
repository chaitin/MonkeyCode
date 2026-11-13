# apps/web/src/shared/edit-menu/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `EditContextMenu.tsx`：桌面全局右键入口；保存目标与选区，菜单关闭后还原焦点并调用宿主编辑命令，普通浏览器不挂载。
- `edit-menu.ts`：解析输入、选区、链接与图片目标，生成可用操作及平台快捷键；密码框禁止复制与剪切，不执行编辑命令。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
