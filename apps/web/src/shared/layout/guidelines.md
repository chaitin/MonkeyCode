# apps/web/src/shared/layout/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `PageHeader.tsx`：共享页面标题行，组合侧栏入口、标题、面包屑和操作插槽。窄屏始终提供抽屉入口，不受桌面侧栏偏好和入口开关影响。通过 data-slot 暴露样式边界，外框几何由所属容器定义。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
