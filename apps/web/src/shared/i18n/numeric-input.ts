/**
 * [INPUT]: 读取数字控件里的键盘或粘贴文本。
 * [OUTPUT]: 提供十进制数字归一与排版方向标记清理。自由格式数值另支持兼容字符。
 * [POS]: 时间与数值编辑器共用的解析前置步骤。分隔符、范围和单位由各字段校验。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export function normalizeDecimalDigits(text: string): string {
  return text.replace(/[０-９]/g, digit => digit.normalize('NFKC')).replace(/[\u061c\u200e\u200f]/g, '')
    .replace(/[٠-٩]/g, digit => String(digit.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, digit => String(digit.charCodeAt(0) - 0x6f0))
}

export function normalizeNumericInput(text: string): string {
  return normalizeDecimalDigits(text.normalize('NFKC'))
}
