/**
 * [INPUT]: 依赖 ACP 目录分页、当前执行设备名称与选择回调。
 * [OUTPUT]: 展示目标设备目录，返回服务端确认的绝对路径。
 * [POS]: 项目和新会话共用的远程目录选择器；只保留当前页，不转换目标路径。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { DirectoryPage, DirectoryRequest } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Input } from '@monkeyai/ui/components/input'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { connect } from '@/services/acp'
import { clientDirectories } from '@/services/acp/directories'
import { friendlyError } from '@/shared/errors'

interface Props { deviceName: string; initialPath?: string; onSelect(path: string | null): void }

export function DirectoryPickerDialog({ deviceName, initialPath, onSelect }: Props) {
  const { t } = useTranslation()
  const [query, setQuery] = useState<DirectoryRequest & { attempt: number }>({ path: initialPath || undefined, attempt: 0 })
  const [input, setInput] = useState(initialPath ?? '')
  const [page, setPage] = useState<DirectoryPage | null>(null)
  const [offsets, setOffsets] = useState([0])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<unknown>(null)

  const browse = (path?: string) => {
    setOffsets([0])
    setInput(path ?? '')
    setLoading(true)
    setQuery(previous => ({ path, attempt: previous.attempt + 1 }))
  }
  const paginate = (next: number[]) => {
    if (!page) return
    setOffsets(next)
    setLoading(true)
    setQuery(previous => ({ path: page.path, offset: next.at(-1), revision: page.revision, attempt: previous.attempt + 1 }))
  }
  useEffect(() => {
    let current = true
    setError(null)
    setLoading(true)
    const { attempt: _, ...request } = query
    void connect().then(agent => clientDirectories.list(agent, request)).then(result => {
      if (current) { setPage(result); setInput(result.path) }
    }).catch((error: unknown) => { if (current) setError(error) })
      .finally(() => { if (current) setLoading(false) })
    return () => { current = false }
  }, [query])

  return <Dialog open onOpenChange={open => { if (!open) onSelect(null) }}>
    <DialogContent className="sm:max-w-xl" closeLabel={t('common.cancel')}>
      <DialogHeader>
        <DialogTitle>{t('projects.directoryPicker.title')}</DialogTitle>
        <DialogDescription>{t('projects.directoryPicker.device', { name: deviceName })}</DialogDescription>
      </DialogHeader>
      <form className="flex gap-2" onSubmit={event => { event.preventDefault(); if (!loading) browse(input) }}>
        <Input aria-label={t('projects.folderPlaceholder')} value={input} onChange={event => setInput(event.target.value)} placeholder={t('projects.folderPlaceholder')} autoComplete="off" spellCheck={false} disabled={loading} />
        <Button type="submit" variant="outline" disabled={loading || !input}>{t('projects.directoryPicker.go')}</Button>
      </form>
      <nav className="flex flex-wrap gap-2" aria-label={t('projects.directoryPicker.locations')}>
        <Button variant="outline" size="sm" disabled={loading} onClick={() => browse()}>{t('projects.directoryPicker.home')}</Button>
        {page?.roots.filter(root => !root.home).map(root => <Button key={root.path} variant="outline" size="sm" disabled={loading} onClick={() => browse(root.path)}>{root.name}</Button>)}
        <Button variant="outline" size="sm" disabled={loading || !page?.parent} onClick={() => { if (page?.parent) browse(page.parent) }}>{t('projects.directoryPicker.parent')}</Button>
        <Button variant="outline" size="sm" disabled={loading} onClick={() => browse(page?.path ?? query.path)}>{t('projects.directoryPicker.refresh')}</Button>
      </nav>
      {error != null && <p role="alert" className="text-sm text-destructive">{friendlyError(error, t)}</p>}
      <div className="h-64 overflow-y-auto rounded-md border" aria-busy={loading}>
        {loading ? <div className="flex justify-center p-8" role="status"><Spinner /></div>
          : !error && page && <ul aria-label={t('projects.directoryPicker.folders')}>
            {page.entries.map(entry => <li key={entry.path}><button type="button" className="w-full truncate px-3 py-2 text-left text-sm hover:bg-accent" title={entry.path} onClick={() => browse(entry.path)}>{entry.name}</button></li>)}
            {page.entries.length === 0 && <li className="p-4 text-sm text-muted-foreground">{t('projects.directoryPicker.empty')}</li>}
          </ul>}
      </div>
      <div className="flex items-center justify-between gap-2">
        <Button variant="outline" size="sm" disabled={loading || offsets.length < 2} onClick={() => paginate(offsets.slice(0, -1))}>{t('projects.directoryPicker.previous')}</Button>
        <span className="text-sm text-muted-foreground">{t('projects.directoryPicker.page', { number: offsets.length })}</span>
        <Button variant="outline" size="sm" disabled={loading || Boolean(error) || page?.nextOffset == null} onClick={() => { if (page?.nextOffset != null) paginate([...offsets, page.nextOffset]) }}>{t('projects.directoryPicker.next')}</Button>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={() => onSelect(null)}>{t('common.cancel')}</Button>
        <Button disabled={loading || Boolean(error) || !page || input !== page.path} onClick={() => { if (page) onSelect(page.path) }}>{t('projects.directoryPicker.select')}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
