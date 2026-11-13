/**
 * [INPUT]: 接收右键事件的视口坐标。
 * [OUTPUT]: 提供 pointAnchor，将坐标转换为零尺寸虚拟锚点。
 * [POS]: 共享菜单定位适配器，供 DropdownMenuContent 定位。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
/** 菜单弹出的位置：右键落点上的一个零尺寸锚点，交给 DropdownMenuContent 的 anchor */
export const pointAnchor = (x: number, y: number) => ({
  getBoundingClientRect: () => ({ x, y, top: y, left: x, right: x, bottom: y, width: 0, height: 0, toJSON: () => ({}) }) as DOMRect,
})
