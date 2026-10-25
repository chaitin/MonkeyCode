# packages/ui/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `package.json`：共享 UI、样式、hooks 与素材的工作区导出。
- `tsconfig.json`：React 与浏览器代码类型检查。
- `components.json`：shadcn 组件生成配置。

子模块：

- [src/styles/guidelines.md](src/styles/guidelines.md)：主题、字体与兼容样式。
- [src/hooks/guidelines.md](src/hooks/guidelines.md)：响应式与内容尺寸 hooks。
- [src/components/guidelines.md](src/components/guidelines.md)：Base UI 与原生元素的共享组件；textarea 在旧浏览器补齐内容增高。
- `src/lib/`：共享组件工具；presence-gate 隔离退出动画中的交互，color-picker-touch 提供触摸手势和指针捕获清理。
- `src/assets/`：图标与字体素材。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
