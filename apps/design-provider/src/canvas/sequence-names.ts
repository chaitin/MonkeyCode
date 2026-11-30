/**
 * [INPUT]: 读取桌面请求的语言标签及创建素材时的原始标题。
 * [OUTPUT]: 为新序列、动画帧与产物来源提供本地名称；旧调用沿用简中。
 * [POS]: 设计执行端在写入时生成名称。读取工程时使用保存的文本。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { DesktopLocale } from '@monkeyai/protocol/desktop-locale'

interface SequenceNames {
  image: string
  frame: string
  timeline: string
  extract: string
  sequence: string
  exportGif: string
}

const names = {
  'zh-CN': { image: "图片", frame: "帧", timeline: "时间轴", extract: "GIF 分帧", sequence: "图片序列", exportGif: "视频时间轴导出 GIF" },
  'en-US': { image: "Image", frame: "Frame", timeline: "Timeline", extract: "Extract GIF frames", sequence: "Image sequence", exportGif: "Export timeline as GIF" },
  'zh-TW': { image: "圖片", frame: "影格", timeline: "時間軸", extract: "擷取 GIF 影格", sequence: "影像序列", exportGif: "將時間軸匯出為 GIF" },
  'ja-JP': { image: "画像", frame: "フレーム", timeline: "タイムライン", extract: "GIF のフレームを抽出", sequence: "画像シーケンス", exportGif: "タイムラインを GIF として書き出し" },
  'ko-KR': { image: "이미지", frame: "프레임", timeline: "타임라인", extract: "GIF 프레임 추출", sequence: "이미지 시퀀스", exportGif: "타임라인을 GIF로 내보내기" },
  'es-419': { image: "Imagen", frame: "Fotograma", timeline: "Línea de tiempo", extract: "Extraer fotogramas del GIF", sequence: "Secuencia de imágenes", exportGif: "Exportar la línea de tiempo como GIF" },
  'fr-FR': { image: "Image", frame: "Image", timeline: "Timeline", extract: "Extraire les images du GIF", sequence: "Séquence d’images", exportGif: "Exporter la timeline au format GIF" },
  'de-DE': { image: "Bild", frame: "Einzelbild", timeline: "Zeitleiste", extract: "GIF-Einzelbilder extrahieren", sequence: "Bildsequenz", exportGif: "Zeitleiste als GIF exportieren" },
  'ru-RU': { image: "Изображение", frame: "Кадр", timeline: "Шкала времени", extract: "Извлечение кадров GIF", sequence: "Последовательность изображений", exportGif: "Экспорт шкалы времени в GIF" },
  'ar': { image: "صورة", frame: "إطار", timeline: "المخطط الزمني", extract: "استخراج إطارات GIF", sequence: "تسلسل الصور", exportGif: "تصدير المخطط الزمني بصيغة GIF" },
} satisfies Record<DesktopLocale, SequenceNames>

export function sequenceNames(locale: DesktopLocale = 'zh-CN') {
  return { ...names[locale], locale }
}

/** 序列中每帧的标题最多 255 个 UTF-16 单元。保留帧号，避免截断代理对。 */
export function sequenceClipTitle(title: string, suffix: string): string {
  const prefix = title.slice(0, 255 - suffix.length - 3).replace(/[\uD800-\uDBFF]$/, '')
  return `${prefix} · ${suffix}`
}
