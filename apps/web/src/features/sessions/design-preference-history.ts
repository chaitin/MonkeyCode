/**
 * [INPUT]: 读取随会话保存的用户文本，以及各桌面版本已经写入历史的设计偏好格式。
 * [OUTPUT]: 从消息中分离用户原文和提交时的风格、系统标签，供展示、复用与检索共用。
 * [POS]: sessions 的只读历史兼容层。词表无需加载，旧消息始终按写入时的格式解释。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */

// 已写入历史的前缀属于持久格式。修订译文时保留旧形式；十语测试从真实词表生成消息。
const formats = [
  { header: "设计偏好：", style: "视觉风格「", system: "设计系统「", selected: "已选择设计风格「" },
  { header: "Design preferences:", style: "Visual style “", system: "Design system “", selected: "Selected design style “" },
  { header: "設計偏好：", style: "視覺風格「", system: "設計系統「", selected: "已選擇設計風格「" },
  { header: "デザイン設定:", style: "ビジュアルスタイル「", system: "デザインシステム「", selected: "選択されたデザインスタイル「" },
  { header: "디자인 선호 설정:", style: "시각 스타일 “", system: "디자인 시스템 “", selected: "선택된 디자인 스타일 “" },
  { header: "Preferencias de diseño:", style: "Estilo visual «", system: "Sistema de diseño «", selected: "Estilo de diseño seleccionado: «" },
  { header: "Préférences de conception :", style: "Style visuel «", system: "Système de conception «", selected: "Style de conception sélectionné : «" },
  { header: "Design-Vorlieben:", style: "Visuelle Stil „", system: "Design-System „", selected: "Ausgewählter Design-Stil „" },
  { header: "Предпочтения по дизайну:", style: "Визуальный стиль «", system: "Система дизайна «", selected: "Выбран стилевой вариант «" },
  { header: "إعدادات التصميم:", style: "النمط البصري \"", system: "نظام التصميم \"", selected: "تم اختيار نمط التصميم \"" },
  { header: "デザイン設定：", style: "ビジュアルスタイル「", system: "デザインシステム「", selected: "選択したスタイル「" },
  { header: "디자인 설정:", style: "시각 스타일 “", system: "디자인 시스템 “", selected: "선택한 디자인 스타일 “" },
  { header: "Designauswahl:", style: "Visueller Stil „", system: "Design-System „", selected: "Gewählter Designstil „" },
  { header: "Параметры оформления:", style: "Визуальный стиль «", system: "Дизайн-система «", selected: "Выбран визуальный стиль «" },
  { header: "Préférences de design :", style: "Style visuel « ", system: "Système de design « ", selected: "Style visuel choisi : « " },
]

export function readDesignPreferences(text: string): { body: string; tags: string[] } {
  let end = text.length
  while (end > 0) {
    const boundary = text.lastIndexOf('\n\n', end - 1)
    if (boundary < 0) break
    end = boundary
    const tail = text.slice(boundary + 2)
    const legacy = tail.startsWith('本次设计偏好：')
    const format = legacy ? formats[0] : formats.find(item => tail.startsWith(item.header))
    if (!format) continue
    const contents = tail.slice(legacy ? '本次设计偏好：'.length : format.header.length)
    const value = contents.trim()
    if (!value || (!legacy && !value.startsWith(format.style) && !value.startsWith(format.system))) continue
    // 新消息按行分项，兼容旧客户端把两条完整说明直接相连的写法。
    let split = -1
    if (!value.startsWith(format.system)) {
      split = value.indexOf('\n' + format.system)
      if (split < 0 && !contents.startsWith('\n')) {
        let at = value.indexOf(format.system)
        while (at >= 0 && !/[。.!?！？]$/.test(value.slice(0, at).trimEnd())) at = value.indexOf(format.system, at + format.system.length)
        split = at
      }
    }
    const tags = split > 0 ? [value.slice(0, split).trimEnd(), value.slice(split).trimStart()] : [value]
    return { body: text.slice(0, boundary), tags }
  }
  const plain = text.trimStart()
  if (formats.some(format => plain.startsWith(format.selected)) || plain.startsWith('已选择设计风格：') || plain.startsWith('Selected design style "')) {
    return { body: '', tags: [plain.trimEnd()] }
  }

  return { body: text, tags: [] }
}
