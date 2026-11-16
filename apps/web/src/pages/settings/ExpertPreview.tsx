/**
 * [INPUT]: 角色正文与调用方提供的资源页签、共享 Markdown 和 Tabs；资源行按实际高度判断是否截断。
 * [OUTPUT]: 导出 ExpertPreview、ExpertPreviewGroup 与 ExpertResourceRow，提供单栏阅读、当前页签可见、阅读位置保留和长说明展开。
 * [POS]: 查看专家与 ZIP 导入共用的展示层；不读取仓库或提交数据，连接器映射由导入方注入。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon } from '@hugeicons/core-free-icons'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@monkeyai/ui/components/tabs'
import { Badge } from '@monkeyai/ui/components/badge'
import { Markdown } from '@/shared/markdown/Markdown'
import './expert-dialog.css'

export type ExpertPreviewGroup = { id: string; label: string; count: number; content: ReactNode }

export function ExpertPreview({ prompt, promptTruncated, groups, value, onValueChange }: {
  prompt?: string; promptTruncated?: boolean; groups: ExpertPreviewGroup[]; value?: string; onValueChange?: (value: string) => void
}) {
  const { t } = useTranslation()
  const visible = groups.filter(group => group.count > 0)
  const navRef = useRef<HTMLDivElement>(null)
  const hasResources = visible.length > 0
  useLayoutEffect(() => {
    const nav = navRef.current
    if (!nav) return
    const reveal = () => nav.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
    reveal()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(reveal)
    observer.observe(nav)
    if (nav.firstElementChild) observer.observe(nav.firstElementChild)
    return () => observer.disconnect()
  }, [value, hasResources])
  const instructions = <div data-expert-prompt className="expert-details-prompt">
    {prompt?.trim() ? <Markdown text={prompt} /> : <p className="text-sm text-muted-foreground">{t('settings.experts.noInstructions')}</p>}
    {promptTruncated && <p className="expert-import-note">{t('settings.experts.promptTruncated')}</p>}
  </div>
  if (!hasResources) return <div className="expert-details-solo" tabIndex={0} role="region" aria-label={t('settings.experts.systemPrompt')}>{instructions}</div>
  return <Tabs defaultValue="instructions" value={value} onValueChange={next => onValueChange?.(String(next))} className="expert-details-tabs">
    <div ref={navRef} className="expert-details-nav">
      <TabsList variant="line" aria-label={t('settings.resources.categoriesLabel')}>
        <TabsTrigger value="instructions">{t('settings.experts.systemPrompt')}</TabsTrigger>
        {visible.map(group => <TabsTrigger key={group.id} value={group.id}>
          {group.label}<span className="expert-dialog-tab-count">{group.count}</span>
        </TabsTrigger>)}
      </TabsList>
    </div>
    <div className="expert-details-panels">
      <TabsContent value="instructions" keepMounted>{instructions}</TabsContent>
      {visible.map(group => <TabsContent key={group.id} value={group.id} keepMounted>{group.content}</TabsContent>)}
    </div>
  </Tabs>
}

export function ExpertResourceRow({ name, description, required, icon, metadata }: { name: string; description?: string; required?: string; icon: ReactNode; metadata?: ReactNode }) {
  const descriptionId = useId()
  const ref = useRef<HTMLParagraphElement>(null)
  const [clipped, setClipped] = useState(false)
  const [expanded, setExpanded] = useState(false)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) return
    const measure = () => {
      // 隐藏页签不重置测量；展开态按两行高度判断，避免按钮消失。
      if (!element.clientWidth) return
      const lineHeight = parseFloat(getComputedStyle(element).lineHeight)
      setClipped(element.scrollHeight > lineHeight * 2 + 1)
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [description])
  const nameContent = <>{name}{required && <Badge variant="secondary">{required}</Badge>}</>
  return <li className="expert-details-resource-row">
    <span className="expert-details-resource-icon" aria-hidden="true">{icon}</span>
    <div className="expert-details-resource-text">
      <div className="expert-details-resource-heading">
        {description && (clipped || expanded) ? <button type="button" className="expert-details-resource-toggle" aria-expanded={expanded} aria-controls={descriptionId} onClick={() => setExpanded(value => !value)}>
          <span className="expert-details-resource-name">{nameContent}</span>
          <HugeiconsIcon icon={ArrowDown01Icon} className="size-3.5" aria-hidden="true" />
        </button> : <span className="expert-details-resource-name">{nameContent}</span>}
        {metadata && <span className="expert-details-resource-meta">{metadata}</span>}
      </div>
      {description && <p ref={ref} id={descriptionId} data-expanded={expanded || undefined}>{description}</p>}
    </div>
  </li>
}
