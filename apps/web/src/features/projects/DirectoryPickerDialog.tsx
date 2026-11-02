/**
 * [INPUT]: 依赖 ACP 目录分页及创建能力、执行设备名称与选择回调。
 * [OUTPUT]: 浏览或新建目标设备文件夹，返回服务端确认的绝对路径。
 * [POS]: 项目和新会话共用的远程目录选择器；读取失败仍重试当前目标，创建失败保留名称，组合输入不触发取消。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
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
  const canCreate = useSyncExternalStore(clientDirectories.subscribe, clientDirectories.getCreateSnapshot)
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<unknown>(null)
  const mounted = useRef(true)
  const pendingCreate = useRef(false)
  const createButton = useRef<HTMLButtonElement>(null)
  const busy = loading || creating
  const currentDirectory = Boolean(page && !error && input === page.path)

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useEffect(() => {
    if (!adding) createButton.current?.focus()
  }, [adding])

  const browse = (path?: string) => {
    setAdding(false)
    setName('')
    setCreateError(null)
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

  const cancelCreate = () => {
    if (pendingCreate.current) return
    setAdding(false)
    setName('')
    setCreateError(null)
  }
  const create = async () => {
    if (busy || pendingCreate.current || !canCreate || !currentDirectory || !page || !name.trim()) return
    pendingCreate.current = true
    setCreating(true)
    setCreateError(null)
    try {
      const agent = await connect()
      if (!mounted.current) return
      const result = await clientDirectories.create(agent, { path: page.path, name })
      if (mounted.current) browse(result.path)
    } catch (error) {
      if (mounted.current) setCreateError(error)
    } finally {
      pendingCreate.current = false
      if (mounted.current) setCreating(false)
    }
  }

  return <Dialog open onOpenChange={open => { if (!open && !pendingCreate.current) onSelect(null) }}>
    <DialogContent className="sm:max-w-xl" closeLabel={t('common.cancel')}>
      <DialogHeader>
        <DialogTitle>{t('projects.directoryPicker.title')}</DialogTitle>
        <DialogDescription>{t('projects.directoryPicker.device', { name: deviceName })}</DialogDescription>
      </DialogHeader>
      <form className="flex gap-2" onSubmit={event => { event.preventDefault(); if (!busy && input) browse(input) }}>
        <Input aria-label={t('projects.folderPlaceholder')} value={input} onChange={event => setInput(event.target.value)} placeholder={t('projects.folderPlaceholder')} autoComplete="off" spellCheck={false} disabled={busy || adding} />
        <Button type="submit" variant="outline" disabled={busy || adding || !input}>{t('projects.directoryPicker.go')}</Button>
      </form>
      <nav className="flex flex-wrap gap-2" aria-label={t('projects.directoryPicker.locations')}>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => browse()}>{t('projects.directoryPicker.home')}</Button>
        {page?.roots.filter(root => !root.home).map(root => <Button key={root.path} variant="outline" size="sm" disabled={busy} onClick={() => browse(root.path)}>{root.name}</Button>)}
        <Button variant="outline" size="sm" disabled={busy || !page?.parent} onClick={() => { if (page?.parent) browse(page.parent) }}>{t('projects.directoryPicker.parent')}</Button>
        <Button variant="outline" size="sm" disabled={busy} onClick={() => browse(query.path)}>{t('projects.directoryPicker.refresh')}</Button>
        {canCreate && <Button ref={createButton} variant="outline" size="sm" disabled={busy || adding || !currentDirectory} onClick={() => setAdding(true)}>{t('projects.directoryPicker.newFolder')}</Button>}
      </nav>
      {adding && <form className="flex flex-col gap-2" aria-busy={creating} onSubmit={event => { event.preventDefault(); void create() }} onKeyDown={event => {
        if (event.key !== 'Escape') return
        event.stopPropagation()
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        event.preventDefault()
        cancelCreate()
      }}>
        <div className="flex flex-wrap gap-2">
          <Input className="min-w-0 flex-1" aria-label={t('projects.directoryPicker.folderName')} placeholder={t('projects.directoryPicker.folderName')} value={name} onChange={event => { setName(event.target.value); setCreateError(null) }} autoFocus autoComplete="off" spellCheck={false} disabled={creating} />
          <Button type="button" variant="outline" disabled={creating} onClick={cancelCreate}>{t('common.cancel')}</Button>
          <Button type="submit" disabled={busy || !canCreate || !currentDirectory || !name.trim()}>{t(creating ? 'projects.directoryPicker.creating' : 'projects.directoryPicker.create')}</Button>
        </div>
        {createError != null && <p role="alert" className="text-sm text-destructive">{friendlyError(createError, t)}</p>}
      </form>}
      {error != null && <p role="alert" className="text-sm text-destructive">{friendlyError(error, t)}</p>}
      <div className="h-64 overflow-y-auto rounded-md border" aria-busy={busy}>
        {loading ? <div className="flex justify-center p-8" role="status"><Spinner /></div>
          : !error && page && <ul aria-label={t('projects.directoryPicker.folders')}>
            {page.entries.map(entry => <li key={entry.path}><button type="button" className="w-full truncate px-3 py-2 text-left text-sm hover:bg-accent disabled:opacity-50" title={entry.path} disabled={creating} onClick={() => browse(entry.path)}>{entry.name}</button></li>)}
            {page.entries.length === 0 && <li className="p-4 text-sm text-muted-foreground">{t('projects.directoryPicker.empty')}</li>}
          </ul>}
      </div>
      <div className="flex items-center justify-between gap-2">
        <Button variant="outline" size="sm" disabled={busy || adding || offsets.length < 2} onClick={() => paginate(offsets.slice(0, -1))}>{t('projects.directoryPicker.previous')}</Button>
        <span className="text-sm text-muted-foreground">{t('projects.directoryPicker.page', { number: offsets.length })}</span>
        <Button variant="outline" size="sm" disabled={busy || adding || Boolean(error) || page?.nextOffset == null} onClick={() => { if (page?.nextOffset != null) paginate([...offsets, page.nextOffset]) }}>{t('projects.directoryPicker.next')}</Button>
      </div>
      <DialogFooter>
        <Button variant="outline" disabled={creating} onClick={() => onSelect(null)}>{t('common.cancel')}</Button>
        <Button disabled={busy || adding || !currentDirectory} onClick={() => { if (page) onSelect(page.path) }}>{t('projects.directoryPicker.select')}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
