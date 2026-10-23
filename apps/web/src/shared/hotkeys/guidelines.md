# apps/web/src/shared/hotkeys/

> L2 | 父级: [guidelines.md](../guidelines.md)

成员清单：

- `registry.ts`：全局动作、默认键、覆盖项解析与冲突校验；设置页和监听共用目录，保留网页按键的动作不转发给宿主。
- `useHotkey.ts`：读取当前绑定并接入页面和宿主事件；菜单、弹窗、输入法及已消费事件保护由此统一执行。
- `Shortcut.tsx`：按平台显示组合键，HotkeyHint 订阅用户绑定；展示组件不执行动作。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
