/**
 * [INPUT]: 依赖毫秒时长、界面文案函数和界面语言。
 * [OUTPUT]: 生成一轮用时的本地化文案，只取最粗的两档单位；中文单位间不加空格，其他语言保留空格。
 * [POS]: 会话活动计时、等待提示和结束用时共用的纯函数；不依赖 React 和 store。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

type Translate = (key: string, options?: { count: number }) => string

/** 按小时/分钟/秒取最粗的两档，为零的档位省略：2分钟51秒、1小时、51秒；不足一秒单独说，不显示 0 秒 */
export function formatDuration(ms: number, t: Translate, language: string): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 1) return t('session.duration.underSecond')
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  const rest = seconds % 60
  const units: [number, string][] = hours > 0 ? [[hours, 'hours'], [minutes, 'minutes']] : minutes > 0 ? [[minutes, 'minutes'], [rest, 'seconds']] : [[rest, 'seconds']]
  return units.filter(([count]) => count > 0).map(([count, unit]) => t(`session.duration.${unit}`, { count })).join(language.startsWith('zh') ? '' : ' ')
}
