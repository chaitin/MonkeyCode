/** 菜单弹出的位置：右键落点上的一个零尺寸锚点，交给 DropdownMenuContent 的 anchor */
export const pointAnchor = (x: number, y: number) => ({
  getBoundingClientRect: () => ({ x, y, top: y, left: x, right: x, bottom: y, width: 0, height: 0, toJSON: () => ({}) }) as DOMRect,
})
