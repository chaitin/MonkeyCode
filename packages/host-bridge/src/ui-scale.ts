/**
 * [INPUT]: 用户选择或持久化的界面缩放百分比。
 * [OUTPUT]: 桌面宿主与设置页共用的六档缩放、默认值和校验。
 * [POS]: 设备级显示偏好的公共契约；内容自身的画布缩放独立管理。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export const UI_SCALES = [85, 90, 95, 100, 110, 120] as const
export type UiScale = (typeof UI_SCALES)[number]
export const DEFAULT_UI_SCALE: UiScale = 100

export function isUiScale(value: unknown): value is UiScale {
  return UI_SCALES.includes(value as UiScale)
}

export function uiScaleFactor(value: unknown): number {
  return (isUiScale(value) ? value : DEFAULT_UI_SCALE) / 100
}

export function stepUiScale(value: unknown, direction: -1 | 1): UiScale {
  const index = UI_SCALES.indexOf(isUiScale(value) ? value : DEFAULT_UI_SCALE)
  return UI_SCALES[Math.max(0, Math.min(UI_SCALES.length - 1, index + direction))]!
}
