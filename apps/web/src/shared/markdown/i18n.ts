/**
 * [INPUT]: 依赖界面语言与 markstream 的默认文案注册入口。
 * [OUTPUT]: 导出 applyMarkdownLocale，整体替换 Markdown 控件文案。
 * [POS]: Markdown 的语言适配器；切换语言时提交完整词表。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { setDefaultI18nMap } from 'markstream-react'
import type { Locale } from '@/shared/prefs/store'

// markstream-react 自带的 UI 文案（复制、折叠、图片加载）只有英文，按当前语言整体替换。
// setDefaultI18nMap 是 Object.assign 语义，切回英文时也要传完整的英文表。

const EN: Record<string, string> = {
  'common.copy': 'Copy',
  'common.copied': 'Copied',
  'common.decrease': 'Decrease',
  'common.reset': 'Reset',
  'common.increase': 'Increase',
  'common.expand': 'Expand',
  'common.collapse': 'Collapse',
  'common.preview': 'Preview',
  'common.source': 'Source',
  'common.export': 'Export',
  'common.open': 'Open',
  'common.close': 'Close',
  'common.zoomIn': 'Zoom in',
  'common.zoomOut': 'Zoom out',
  'common.resetZoom': 'Reset zoom',
  'image.loadError': 'Image failed to load',
  'image.loading': 'Loading image...',
}

const ZH: Record<string, string> = {
  'common.copy': '复制',
  'common.copied': '已复制',
  'common.decrease': '缩小',
  'common.reset': '重置',
  'common.increase': '放大',
  'common.expand': '展开',
  'common.collapse': '折叠',
  'common.preview': '预览',
  'common.source': '源码',
  'common.export': '导出',
  'common.open': '打开',
  'common.close': '关闭',
  'common.zoomIn': '放大',
  'common.zoomOut': '缩小',
  'common.resetZoom': '重置缩放',
  'image.loadError': '图片加载失败',
  'image.loading': '图片加载中...',
}

export function applyMarkdownLocale(locale: Locale): void {
  setDefaultI18nMap(locale === 'zh-CN' ? ZH : EN)
}
