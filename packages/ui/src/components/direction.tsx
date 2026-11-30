/**
 * [INPUT]: 接收应用的书写方向并复用 Base UI 的方向上下文。
 * [OUTPUT]: 提供 DirectionProvider 供整棵界面和门户中的弹层使用。
 * [POS]: 共享组件的方向入口；语言选择和偏好持久化由宿主承担。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export { DirectionProvider } from '@base-ui/react/direction-provider'
