# packages/ui/src/hooks/

> L2 | 父级: [guidelines.md](../../guidelines.md)

成员清单：

- `use-menu-item-motion.ts`：按实际 DOM 顺序登记当前菜单条目渐显延迟，跨分组连续、排除嵌套浮层，长菜单延迟有上限；保留调用方 ref 清理，卸载断开局部观察。

- `use-dialog-presence.ts`：登记实际挂载的 Dialog 弹层，首层挂载和末层卸载时通知订阅者；支持嵌套和关闭动画，不观察 DOM。

- `use-hover-capable.ts`：只在真正有悬停的指针设备上打开跟随效果，避免触屏点按留下粘住的悬停。
- `use-mobile.ts`：按窗口与媒体查询同步窄屏状态。
- `use-slider.ts`：beUI 滑块的受控/非受控值、步进取整、边界、指针和键盘交互。
- `use-field-sizing.ts`：原生 field-sizing 不可用时按内容增高 textarea，保留滚动位置与 ref 生命周期。

[PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
