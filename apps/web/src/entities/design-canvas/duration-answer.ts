/**
 * [INPUT]: 读取用户填写的片长、输入时的语言与执行端片长规则；用 shared/i18n 归一化数字。
 * [OUTPUT]: 将完整的数字片长换算为执行端可读的秒数。其他回答保留原文。
 * [POS]: 桌面向设计执行端适配自定义回答。对话和预设选项仍使用原始回答。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { productionDurationAnswer } from '@monkeyai/protocol'
import { normalizeNumericInput } from '@/shared/i18n/numeric-input'

const quantity = String.raw`\d+(?:[.,٫٬ ]\d+)*`
const minuteUnit = String.raw`分钟|分鐘|分間?|분|minutes?|minutos?|minuten?|mins?\.?|m|мин(?:\.|ут(?:а|ы|у)?)?|دقيقة|دقائق|دق|د`
const secondUnit = String.raw`秒钟|秒鐘|秒間?|초|seconds?|secondes?|segundos?|sekunden?|secs?\.?|seg\.?|sek\.?|s|секунд(?:а|ы|у)?|сек\.?|с|ثانية|ثوانٍ?|ثواني|ث`
// 仅整句匹配分钟、秒或两者组合。修改意见和带条件的数字交给会话继续讨论。
const explicitDuration = new RegExp(
  `^(?:(?<minutes>${quantity})\\s*(?:${minuteUnit})(?:\\s*(?:and|et|und|y|и|و)?\\s*(?<seconds>${quantity})\\s*(?:${secondUnit})?)?|(?<secondsOnly>${quantity})(?:\\s*(?:${secondUnit}))?)$`,
  'iu',
)

function decimalQuantity(value: string, group: string, decimal: string): string | undefined {
  const separator = value.includes('٬') ? '٬' : group
  const pieces = separator ? value.split(separator) : [value]
  if (pieces.length > 1 && /^[1-9]\d{0,2}$/.test(pieces[0]!) &&
      pieces.slice(1, -1).every(piece => /^\d{3}$/.test(piece)) &&
      /^\d{3}(?:[.,٫]\d{1,3})?$/.test(pieces.at(-1)!)) {
    value = pieces.join('')
  }
  // 三位分组按输入时的语言解释。键盘输入的小数点和阿拉伯小数符也可使用。
  value = value.replace('٫', '.').replace(decimal, '.')
  if (decimal !== ',' && /^\d+,\d{1,2}$/.test(value)) value = value.replace(',', '.')
  return /^\d+(?:\.\d{1,3})?$/.test(value) ? value : undefined
}

export function durationForProvider(value: string, language: string | undefined): string {
  const text = normalizeNumericInput(value).trim()
  const parts = explicitDuration.exec(text)?.groups
  if (!parts) return value
  const format = new Intl.NumberFormat(language ?? 'zh-CN').formatToParts(12345.6)
  const group = format.find(part => part.type === 'group')?.value.normalize('NFKC') ?? ''
  const decimal = format.find(part => part.type === 'decimal')?.value ?? '.'
  const minutes = decimalQuantity(parts.minutes ?? '0', group, decimal)
  const seconds = decimalQuantity(parts.seconds ?? parts.secondsOnly ?? '0', group, decimal)
  if (minutes === undefined || seconds === undefined) return value
  const normalized = `${minutes} min ${seconds} s`
  const ms = productionDurationAnswer(normalized)
  if (ms === productionDurationAnswer(value)) return value
  // 超限的本地分组值也交给旧执行端按同一范围判定，避免将分组点误读为小数点。
  return ms === undefined ? normalized : `${ms / 1000} s`
}
