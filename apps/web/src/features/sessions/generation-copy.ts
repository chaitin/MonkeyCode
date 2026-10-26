/**
 * [INPUT]: 当前界面语言和已加载的文案。
 * [OUTPUT]: 生图、生视频占位的可见文字；文案还没装进语言包时也不露出键名。
 * [POS]: 对话媒体卡片的文案边界，不负责渲染。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'

const ZH = {
  open: '查看图片',
  preview: '生成的图片',
  queued: '等待生成',
  generating: '正在生成图片',
  refining: '正在细化细节',
  loading: '正在读取图片…',
  complete: '图片已生成',
  ready: '生成的图片',
  error: '图片生成失败',
  unavailable: '图片暂时无法显示，可重试。',
  retry: '重试',
  save: '下载图片',
  saving: '正在下载…',
  saveFailed: '图片下载失败，请重试。',
  row: '生成的图片，滚轮可翻看',
  videoPreview: '视频预览',
  videoQueued: '等待生成视频',
  videoGenerating: '正在生成视频',
} as const

const EN: Record<keyof typeof ZH, string> = {
  open: 'View image',
  preview: 'Generated image',
  queued: 'Waiting to generate',
  generating: 'Generating image',
  refining: 'Refining details',
  loading: 'Loading image…',
  complete: 'Image ready',
  ready: 'Generated image',
  error: 'Image generation failed',
  unavailable: 'The image is unavailable. Try again.',
  retry: 'Try again',
  save: 'Download image',
  saving: 'Downloading…',
  saveFailed: 'Could not download the image. Try again.',
  row: 'Generated images. Scroll to see more.',
  videoPreview: 'Video preview',
  videoQueued: 'Waiting to generate video',
  videoGenerating: 'Generating video',
}

export type GenerationCopyKey = keyof typeof ZH

/** 语言包里有译文就用译文；没有时按当前语言给中文或英文，不把 imageGeneration.complete 这种键名画到界面上。 */
export function useGenerationCopy() {
  const { t, i18n } = useTranslation()
  const english = (i18n.resolvedLanguage || i18n.language || '').startsWith('en')
  return (key: GenerationCopyKey, i18nKey: string) => {
    const value = t(i18nKey)
    return value && value !== i18nKey ? value : english ? EN[key] : ZH[key]
  }
}
