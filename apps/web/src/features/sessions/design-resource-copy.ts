/**
 * [INPUT]: 读取设计目录的原始条目、翻译映射和桌面窗口语言。
 * [OUTPUT]: 为选择器和发给设计专家的偏好生成同一语言的资源名称、说明。
 * 任务说明插入执行端的原始文件名，译者只调整语序。
 * [POS]: sessions 的目录展示层。保持资源引用、色值和能力标识原样。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { DesignCatalogItem } from '@monkeyai/protocol'
import { pickLocalized } from '../../shared/i18n/localized.ts'
import { DESIGN_TASK_FILENAME } from './initial-design-preferences.ts'
import { SYSTEM_NAME_ZH } from './design-system-zh.ts'

const STYLE_TITLE_ZH: Record<string, string> = {
  'deck-academic-research': '学术研究', 'deck-bento': '便当模块', 'deck-bold-storytelling': '大胆叙事', 'deck-cinematic-dark': '电影暗调', 'deck-clay-3d': '黏土立体', 'deck-data-briefing': '数据简报', 'deck-editorial-narrative': '编辑叙事', 'deck-education-lesson': '教学课件', 'deck-experimental-grid': '实验网格', 'deck-formal-corporate': '正式企业', 'deck-mono-terminal': '单色终端', 'deck-neon-cyber': '霓虹赛博', 'deck-organic-natural': '自然有机', 'deck-photojournal': '纪实摄影', 'deck-pixel-arcade': '像素街机', 'deck-premium-pitch': '高端提案', 'deck-product-keynote': '产品主题', 'deck-retro-pop': '复古波普', 'deck-sketchbook': '速写本', 'deck-skeuomorphic': '拟物', 'deck-soft-glass': '柔和玻璃', 'deck-soft-gradient': '柔和渐变', 'deck-swiss-minimal': '瑞士极简', 'deck-tech-futurist': '科技未来', 'deck-warm-workshop': '温暖工坊',
  'document-academic-paper': '学术论文', 'document-creator-eguide': '创作者手册', 'document-data-briefing': '数据简报', 'document-docs-reference': '文档参考', 'document-editorial-article': '编辑文章', 'document-formal-report': '正式报告', 'document-legal-policy': '法律政策', 'document-lesson-workbook': '课程练习', 'document-monochrome-manual': '单色手册', 'document-research-notebook': '研究笔记', 'document-swiss-minimal': '瑞士极简',
  'image-black-white-film': '黑白胶片', 'image-chrome-3d': '铬金属立体', 'image-illustration-soft': '柔和插画', 'image-image-cinematic': '电影图像', 'image-image-clay-3d': '黏土图像', 'image-image-neo-brutalist': '新野兽派', 'image-image-organic-natural': '自然图像', 'image-image-pixel-arcade': '像素街机', 'image-image-surreal-collage': '超现实拼贴', 'image-ink-line': '墨线', 'image-photo-editorial': '编辑摄影', 'image-poster-bold-typography': '粗体海报', 'image-poster-cinematic-dark': '电影暗调海报', 'image-poster-clay-3d': '黏土海报', 'image-poster-editorial-newsprint': '报纸印刷', 'image-poster-neon-cyber': '霓虹海报', 'image-poster-organic-natural': '自然海报', 'image-poster-retro-pop': '复古波普海报', 'image-poster-swiss-minimal': '瑞士极简海报', 'image-product-photography': '产品摄影', 'image-risograph-print': '孔版印刷', 'image-watercolor': '水彩',
  'prototype-aurora-dark': '极光暗色', 'prototype-brand-landing': '品牌落地页', 'prototype-cinematic-dark': '电影暗调', 'prototype-content-led-product': '内容型产品', 'prototype-dense-utility': '高密度工具', 'prototype-editorial-print': '编辑印刷', 'prototype-experimental-interface': '实验界面', 'prototype-expressive-consumer': '表现力消费', 'prototype-friendly-service': '友好服务', 'prototype-isometric': '等距', 'prototype-marketplace': '市集', 'prototype-mobile-native': '移动原生', 'prototype-monochrome-terminal': '单色终端', 'prototype-neo-brutalist': '新野兽派', 'prototype-organic-natural': '自然有机', 'prototype-paper-craft': '纸艺', 'prototype-photojournal': '纪实', 'prototype-premium-commerce': '高端商业', 'prototype-quiet-saas': '安静 SaaS', 'prototype-retro-pop': '复古波普', 'prototype-social-community': '社交社区', 'prototype-soft-glass': '柔和玻璃', 'prototype-spatial-3d': '空间立体', 'prototype-swiss-minimal': '瑞士极简', 'prototype-tech-futurist': '科技未来', 'prototype-y2k-chrome': 'Y2K 铬金属',
  'video-chrome-3d': '铬金属立体', 'video-data-drift': '数据漂移', 'video-deconstructed': '解构', 'video-folk-frequency': '民俗频率', 'video-kinetic-type': '动态字体', 'video-maximalist-type': '极繁字体', 'video-paper-stopmotion': '纸片定格', 'video-product-demo': '产品演示', 'video-shadow-cut': '阴影剪影', 'video-soft-signal': '柔和信号', 'video-swiss-pulse': '瑞士脉冲', 'video-velvet-standard': '天鹅绒',
}

export function designResourceCopy(item: DesignCatalogItem, language: string, fallbackDescription = item.description) {
  const chinese = language === 'zh-CN' || language === 'zh'
  const title = item.ref.kind === 'style' ? STYLE_TITLE_ZH[item.ref.id] : item.ref.kind === 'design-system' ? SYSTEM_NAME_ZH[item.ref.id] : undefined
  const original = chinese ? title ?? item.name : item.name
  return {
    name: pickLocalized(item.localizedTitle, language, pickLocalized(item.localizedLabel, language, original)),
    description: pickLocalized(item.localizedDescription, language, fallbackDescription),
  }
}

export function designPreferenceText(item: DesignCatalogItem | null, language: string, t: (key: string, values?: Record<string, unknown>) => string) {
  if (!item) return ''
  const copy = designResourceCopy(item, language)
  if (item.ref.kind === 'style') return t('design.preference.style', copy)
  const list = new Intl.ListFormat(language)
  return t('design.preference.system', {
    ...copy,
    taskFile: DESIGN_TASK_FILENAME,
    contextFile: 'design-context.json',
    colors: item.colors?.length ? list.format(item.colors) : t('design.notSelected'),
    capabilities: item.capabilities?.length ? list.format(item.capabilities) : t('design.notSelected'),
  })
}
