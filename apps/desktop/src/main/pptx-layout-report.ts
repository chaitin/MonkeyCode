/**
 * [INPUT]: 读取桌面语言、逐页实测数据、可编辑 PPTX 的摘要与已保存的对照图页码。
 * [OUTPUT]: 将同一组发现投影为原始校对诊断及离线可读的十语 HTML 报告。
 * [POS]: 只呈现本轮检查结果。报告不执行脚本，切换语言不改变文件摘要或检查结论。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import type { SlideDeckValidation, SlideDeckValidationIssue } from '@monkeyai/host-bridge'
import { desktopLanguageDirection, type DesktopLocale } from '@monkeyai/protocol/desktop-locale'
import type { LayoutFinding } from './pptx-layout-check'
import { reportCopy } from './pptx-report-copy'

export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)

function findingText(finding: LayoutFinding, locale: DesktopLocale, number: (value: number) => string, percent: (value: number) => string): string {
  const copy = reportCopy[locale]
  if ('imageFailure' in finding) return copy.imageUnavailable
  switch (finding.code) {
    case 'text_missing':
    case 'text_layout_changed':
    case 'text_reflowed':
      return copy[finding.code](number(finding.value))
    case 'page_count_mismatch':
      return copy.page_count_mismatch(number(finding.expected), number(finding.actual))
    case 'visual_difference':
      return copy.visual_difference(percent(finding.value))
    default:
      return copy[finding.code]
  }
}

/** 报告 JSON 与既有修复请求使用同一原始诊断和精度，界面语言只影响 HTML。 */
export function validationIssue(finding: LayoutFinding): SlideDeckValidationIssue {
  return {
    slide: finding.slide, severity: finding.severity, code: finding.code,
    message: findingText(finding, 'zh-CN', String, ratio => (ratio * 100).toFixed(1) + '%'),
    ...('imageFailure' in finding ? { imageFailure: finding.imageFailure } : {}),
  }
}

const style = `
body{font:15px/1.6 system-ui,sans-serif;color:#172033;background:#f7f8fa;margin:0;padding:24px;overflow-wrap:anywhere}
main{max-width:1400px;margin:auto}section{margin:24px 0;padding:20px;background:white;border:1px solid #dce0e8;border-radius:12px}
.pair{display:grid;grid-template-columns:1fr 1fr;gap:16px}figure{margin:0;min-width:0}
img{display:block;width:100%;border:1px solid #dce0e8;box-sizing:border-box}figcaption{font-weight:600;margin-bottom:8px}
li{margin:8px 0}.error{color:#b42318}.warning{color:#8a5000}small{color:#596579}
@media(max-width:800px){.pair{grid-template-columns:1fr}body{padding:12px}}`

export function layoutReportHtml(locale: DesktopLocale, result: SlideDeckValidation, findings: LayoutFinding[], comparisonPages: number[]): string {
  const copy = reportCopy[locale]
  const number = new Intl.NumberFormat(locale).format
  const percent = new Intl.NumberFormat(locale, { style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 }).format
  const page = (n: number) => copy.page(number(n))
  const problemPages = [...new Set(findings.map(f => f.slide).filter(n => n > 0))].sort((a, b) => a - b)
  const summary = problemPages.length
    ? new Intl.ListFormat(locale).format(problemPages.map(page))
    : findings.length ? copy.whole : copy.noPages
  const items = findings.map(finding => {
    const severity = finding.severity === 'error' ? copy.errorLabel : copy.warningLabel
    const label = finding.slide ? page(finding.slide) + ' · ' + severity : severity
    return `<li class="${finding.severity}"><strong>${escapeHtml(label)}</strong> — ${escapeHtml(findingText(finding, locale, number, percent))}</li>`
  })
  const comparisons = comparisonPages.map(n => {
    const figure = (kind: 'source' | 'pptx', caption: string) => {
      const label = escapeHtml(caption)
      return `<figure><figcaption>${label}</figcaption><img src="${n}-${kind}.png" alt="${escapeHtml(page(n))} · ${label}"></figure>`
    }
    return `<section><h2>${escapeHtml(page(n))}</h2><div class="pair">${figure('source', copy.source)}${figure('pptx', copy.rendered)}</div></section>`
  })
  return `<!doctype html><html lang="${locale}" dir="${desktopLanguageDirection(locale)}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'">
<title>${escapeHtml(copy.title)}</title><style>${style}</style></head><body><main><h1>${escapeHtml(copy.title)}</h1>
<p><strong>${escapeHtml(copy[result.status])}</strong> · ${escapeHtml(copy.checked(number(result.checkedSlides), number(result.totalSlides)))}</p>
<p>${escapeHtml(copy.scope)}</p><small><bdi dir="ltr">SHA-256: ${escapeHtml(result.outputDigest)}</bdi></small>
<section><h2>${escapeHtml(copy.pages)}</h2><p>${escapeHtml(summary)}</p><p>${escapeHtml(copy.fixes)}</p></section>
<section><h2>${escapeHtml(copy.results)}</h2>${items.length ? '<ul>' + items.join('') + '</ul>' : '<p>' + escapeHtml(copy.clear) + '</p>'}</section>
${comparisons.join('')}</main></body></html>`
}
