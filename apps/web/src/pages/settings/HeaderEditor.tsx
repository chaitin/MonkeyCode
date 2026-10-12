/**
 * [INPUT]: 依赖共享表单控件、带眼睛按钮的密文输入框与国际化文案。
 * [OUTPUT]: 导出 HeaderEditor、请求头行类型、遮蔽值转换与校验函数。
 * [POS]: 凭证、新建连接器和本地 MCP 共用的请求头编辑器；密文不回填。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Delete02Icon, PlusSignIcon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Input } from '@monkeyai/ui/components/input'
import { Label } from '@monkeyai/ui/components/label'
import { SecretInput } from '@/shared/ui/SecretInput'

// 请求头的逐行编辑：凭证弹窗和本机 MCP 弹窗共用。值一律按密文输入，保存后只回传键名（不变量 5）。

export interface HeaderRow {
  key: string
  value: string
}

/** 从遮蔽视图恢复成行：磁盘上有值的键（masked）和保存成空值的键都列出来，值都空着 */
export function headerRows(values?: Record<string, string>, masked?: string[]): HeaderRow[] {
  const keys = [...new Set([...Object.keys(values ?? {}), ...(masked ?? [])])]
  return keys.map((key) => ({ key, value: values?.[key] ?? '' }))
}

/** 每行都要有名字，名字里没有空白和冒号、不重复（不分大小写）；值不能空，除非这个键已有保存值（留空表示保留） */
export function headersValid(rows: HeaderRow[], masked: string[] = []): boolean {
  const names = rows.map((row) => row.key.trim().toLowerCase())
  return new Set(names).size === names.length && rows.every((row) => {
    const key = row.key.trim()
    return Boolean(key) && !/[\s:]/.test(key) && (Boolean(row.value.trim()) || masked.includes(key))
  })
}

export function HeaderEditor({ idPrefix, rows, onChange, masked = [], hint, label }: {
  /** 输入框 id 前缀：`<prefix>-header-<n>` 与 `<prefix>-value-<n>` */
  idPrefix: string
  rows: HeaderRow[]
  onChange: (rows: HeaderRow[]) => void
  /** 磁盘上已有值的键：这些行空着表示保留原值 */
  masked?: string[]
  hint?: string
  label?: string
}) {
  const { t } = useTranslation()
  const update = (index: number, patch: Partial<HeaderRow>) => onChange(rows.map((row, i) => (i === index ? { ...row, ...patch } : row)))
  return (
    <section className="space-y-2.5" aria-label={label ?? t('settings.tools.headers')}>
      <div className="overflow-hidden rounded-lg border border-border/70">
        <div aria-hidden="true" className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_2rem] gap-2 border-b border-border/60 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          <span>{t('settings.tools.headerName')}</span><span>{t('settings.tools.headerValue')}</span>
        </div>
        <div className="space-y-2 p-3">
          {rows.map((row, index) => {
            const keep = !row.value && masked.includes(row.key.trim())
            return (
              <div key={index} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_2rem] items-center gap-2">
                <div className="min-w-0">
                  <Label className="sr-only" htmlFor={`${idPrefix}-header-${index}`}>{t('settings.tools.headerName')} {index + 1}</Label>
                  <Input id={`${idPrefix}-header-${index}`} className="bg-background shadow-none" value={row.key} spellCheck={false} autoCapitalize="none" autoComplete="off" placeholder="X-API-Key" onChange={(event) => update(index, { key: event.target.value })} />
                </div>
                <div className="min-w-0">
                  <Label className="sr-only" htmlFor={`${idPrefix}-value-${index}`}>{t('settings.tools.headerValue')} {index + 1}</Label>
                  <SecretInput id={`${idPrefix}-value-${index}`} className="shadow-none" placeholder={t(keep ? 'settings.tools.maskedValuePlaceholder' : 'settings.credentials.valuePlaceholder')} value={row.value} onChange={(event) => update(index, { value: event.target.value })} />
                </div>
                <Button type="button" size="icon-sm" variant="ghost" className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive" aria-label={t('settings.credentials.removeHeader', { index: index + 1 })} title={t('settings.common.remove')} onClick={() => onChange(rows.filter((_, i) => i !== index))}>
                  <HugeiconsIcon icon={Delete02Icon} size={15} />
                </Button>
              </div>
            )
          })}
          {!rows.length && <p className="py-2 text-center text-xs text-muted-foreground">{t('settings.credentials.emptyHeaders')}</p>}
        </div>
        <div className="border-t border-border/60 px-2 py-1.5">
          <Button type="button" size="sm" variant="ghost" className="gap-1.5 text-xs font-normal text-muted-foreground hover:text-foreground" onClick={() => onChange([...rows, { key: '', value: '' }])}>
            <HugeiconsIcon icon={PlusSignIcon} size={14} />{t('settings.tools.addHeader')}
          </Button>
        </div>
      </div>
      {hint && <p className="text-xs leading-relaxed text-muted-foreground">{hint}</p>}
    </section>
  )
}
