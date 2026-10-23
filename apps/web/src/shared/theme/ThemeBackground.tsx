/**
 * [INPUT]: 设备级背景偏好及设置页的临时预览。
 * [OUTPUT]: 固定居中铺满的独立背景层、启用标记与标题栏/侧栏共享的图片效果；不使用历史位置参数。
 * [POS]: 主题外观层；不更改主题令牌或画布节点。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useLayoutEffect, type CSSProperties } from 'react'
import { usePrefs } from '@/shared/prefs/store'
import './background.css'

export function ThemeBackground() {
  const saved = usePrefs(s => s.customBackground)
  const preview = usePrefs(s => s.backgroundPreview)
  const background = preview === undefined ? saved : preview
  useLayoutEffect(() => {
    const root = document.documentElement
    const properties = ['--theme-background-image', '--theme-background-opacity', '--theme-background-blur'] as const
    root.toggleAttribute('data-custom-background', Boolean(background))
    if (background) {
      root.style.setProperty(properties[0], `url("${background.image}")`)
      root.style.setProperty(properties[1], String(background.opacity / 100))
      root.style.setProperty(properties[2], `${background.blur}px`)
    }
    return () => {
      root.removeAttribute('data-custom-background')
      for (const property of properties) root.style.removeProperty(property)
    }
  }, [background])
  if (!background) return null
  return <div className="theme-background" aria-hidden="true" style={{ '--theme-background-blur': `${background.blur}px` } as CSSProperties}>
    <img src={background.image} alt="" draggable={false} style={{ opacity: background.opacity / 100 }} />
  </div>
}
