/**
 * [INPUT]: 依赖账号导入接口、当前目标文件夹、文件上限及旧版服务端的视觉模型列表。
 * [OUTPUT]: 单文件导入可指定知识库标题。上传按请求字节显示进度，转换按服务端回执轮询，重试沿用原键和标题。
 * [POS]: 目录内单文件导入。新版使用全局视觉模型。旧版返回缺少模型的回执后，用户选择模型并沿原上下文继续。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { KNOWLEDGE_DOCUMENT_MAX_BYTES, KNOWLEDGE_IMPORT_ACCEPT, KNOWLEDGE_ORIGINAL_MAX_BYTES, type KnowledgeImportResult } from '@monkeyai/protocol'
import { Button } from '@monkeyai/ui/components/button'
import { Input } from '@monkeyai/ui/components/input'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from '@monkeyai/ui/components/dialog'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, Folder01Icon, FolderOpenIcon } from '@hugeicons/core-free-icons'
import { formatBytes } from '@/shared/bytes'
import { KnowledgeFileMark } from './KnowledgeFileMark'
import './knowledge-files.css'
import { Field, FieldLabel } from '@monkeyai/ui/components/field'
import type { KnowledgeClient } from '@/services/knowledge-bases'
import { useKnowledgeQuery } from '@/features/settings/useKnowledgeQuery'
import { errorMessage, isMissingAccountMethod } from '@/shared/errors'

const importExtensions = KNOWLEDGE_IMPORT_ACCEPT.split(',')
const formatNames: Record<string, string> = { '.md': 'Markdown', '.markdown': 'Markdown', '.htm': 'HTML', '.jpg': 'JPEG' }
const supportedFormats = [...new Set(importExtensions.map(ext => formatNames[ext] ?? ext.slice(1).toUpperCase()))]

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new window.FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })
}

export function KnowledgeImportDialog({ client, kbId, parentId, destination, onClose, onSaved }: {
  client: KnowledgeClient; kbId: string; parentId: string | null; destination?: string; onClose(): void; onSaved(id: string): void
}) {
  const { t, i18n } = useTranslation()
  const fileInput = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File>()
  const [title, setTitle] = useState('')
  const [dragging, setDragging] = useState(false)
  const [model, setModel] = useState('')
  const [phase, setPhase] = useState<'ready' | 'reading' | 'uploading' | 'processing' | 'converting'>('ready')
  const [percent, setPercent] = useState<number>()
  const busy = phase !== 'ready'
  const [failure, setFailure] = useState<unknown>()
  const [terminal, setTerminal] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [needsModel, setNeedsModel] = useState(false)
  const textFile = /\.(txt|md|markdown|html?|svg|csv)$/i.test(file?.name ?? '')
  const limit = textFile ? KNOWLEDGE_DOCUMENT_MAX_BYTES : KNOWLEDGE_ORIGINAL_MAX_BYTES
  // 文本正文可带三字节 UTF-8 BOM，临界值由服务端去除 BOM 后确认。
  const fileLimit = textFile ? limit + 3 : limit
  const limitMiB = limit / (1024 * 1024)
  const valid = !!file && file.size > 0 && file.size <= fileLimit && importExtensions.some(ext => file.name.toLowerCase().endsWith(ext))
  const loadModels = useCallback(() => needsModel && valid ? client.importModels(kbId) : Promise.resolve({ items: [] }), [client, kbId, needsModel, valid])
  const models = useKnowledgeQuery(loadModels)
  const unavailable = isMissingAccountMethod(models.error) || isMissingAccountMethod(failure)
  const uploadKey = useRef(''), task = useRef(''), original = useRef('')
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const alive = useRef(false), running = useRef(false)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; clearTimeout(timer.current) }
  }, [])
  useEffect(() => {
    if (phase !== 'uploading') return
    const key = uploadKey.current
    let active = true
    let timeout: ReturnType<typeof setTimeout>
    async function poll() {
      try {
        const { sent, total } = await client.importProgress(kbId, key)
        if (active && total > 0 && sent >= 0 && sent <= total) setPercent(Math.floor(sent / total * 100))
        if (active) timeout = setTimeout(() => { void poll() }, total > 0 && sent === total ? 2000 : 400)
      } catch {
        // 进度查询不可用时继续等待上传回执。
        if (active) setPercent(undefined)
      }
    }
    void poll()
    return () => { active = false; clearTimeout(timeout) }
  }, [phase, client, kbId])
  function choose(next?: File, name = Array.from(next?.name ?? '').slice(0, 200).join('')) {
    uploadKey.current = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('')
    task.current = ''; original.current = ''
    setFile(next); setTitle(name); setModel(''); setNeedsModel(false); setPhase('ready'); setFailure(undefined); setTerminal(false); setAttempted(false)
  }
  function fail(error: unknown) {
    if (!alive.current) return
    running.current = false; setPhase('ready'); setFailure(error)
  }
  function receive(result: KnowledgeImportResult) {
    if (!alive.current) return
    if (result.import_context) original.current = result.import_context
    if (result.status === 'completed' && result.document_id) { onSaved(result.document_id); return }
    if (result.status === 'pending' && (result.task_context || task.current)) {
      task.current = result.task_context || task.current
      setPhase('converting')
      timer.current = setTimeout(() => {
        void client.importStatus(kbId, task.current).then(receive).catch(fail)
      }, Math.max(1, result.poll_after_seconds || 3) * 1000)
      return
    }
    // 旧版在识别开始前返回此回执，原件可继续使用。
    if (result.status === 'failed' && result.import_context && !model &&
      /\.(jpe?g|png)$/i.test(file?.name ?? '') && result.error === '图片解析需要 JPG/PNG 原件和 model_id') {
      running.current = false
      setNeedsModel(true); setPhase('ready')
      return
    }
    setTerminal(result.restart_required === true)
    fail(new Error(result.error || t('settings.knowledgeBases.importFailed')))
  }
  async function submit() {
    const name = title.trim()
    if (running.current || unavailable || !file || !valid || !name || (needsModel && !model)) return
    running.current = true
    setPhase(task.current ? 'converting' : original.current ? 'processing' : 'reading')
    setPercent(undefined); setFailure(undefined); setAttempted(true)
    try {
      if (original.current) {
        const result = await client.importResult(kbId, original.current)
        if (!alive.current) return
        if (typeof result.exists !== 'boolean' || (result.exists && !result.document_id)) throw new Error(t('settings.knowledgeBases.importFailed'))
        if (result.exists) { onSaved(result.document_id!); return }
      }
      if (task.current) {
        receive(await client.importStatus(kbId, task.current))
        return
      }
      const input = original.current ? { import_context: original.current } :
        { data_base64: await readBase64(file), file_name: file.name, upload_key: uploadKey.current }
      if (!alive.current) return
      if (!original.current) {
        setPercent(0)
        setPhase('uploading')
      }
      receive(await client.importFile(kbId, { ...input, ...(name !== file.name ? { title: name } : {}), ...(parentId ? { parent_id: parentId } : {}), ...(model ? { model_id: model } : {}) }))
    } catch (error) { fail(error) }
  }
  const format = file?.name.match(/\.([^.]+)$/)?.[1]?.toLowerCase()
  const status = phase === 'reading' ? 'readingOriginal' : phase === 'converting' ? 'converting'
    : phase === 'processing' || percent === 100 ? 'processingOriginal' : 'uploadingOriginal'
  const uploadPercent = phase === 'uploading' && percent !== 100 ? percent : undefined
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="knowledge-import-dialog" closeLabel={t('settings.common.close')}>
      <DialogHeader>
        <DialogTitle>{t('settings.knowledgeBases.importOriginal')}</DialogTitle>
        {destination && <div className="knowledge-import-destination"><HugeiconsIcon icon={Folder01Icon} size={14} aria-hidden="true" /><span dir="auto">{destination}</span></div>}
      </DialogHeader>
      <div className="knowledge-import-body">
        <input ref={fileInput} id="kb-import-file" type="file" hidden accept={KNOWLEDGE_IMPORT_ACCEPT} disabled={busy}
          onChange={event => { const next = event.target.files?.[0]; if (next) choose(next); event.target.value = '' }} />
        <div className="knowledge-file-picker" data-selected={file ? true : undefined} data-dragging={dragging || undefined}
          onDragOver={event => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); event.dataTransfer.dropEffect = busy ? 'none' : 'copy'; setDragging(!busy) } }}
          onDragLeave={event => { if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setDragging(false) }}
          onDrop={event => {
            event.preventDefault(); setDragging(false)
            if (busy || !event.dataTransfer.files.length) return
            if (event.dataTransfer.files.length > 1) { choose(); setFailure(new Error(t('settings.knowledgeBases.singleFile'))); return }
            choose(event.dataTransfer.files[0])
          }}>
          <button type="button" className="knowledge-file-trigger" disabled={busy}
            aria-label={t(file ? 'settings.knowledgeBases.changeFile' : 'settings.knowledgeBases.chooseFile')} aria-describedby={file ? 'kb-import-name kb-import-size' : 'kb-import-formats'}
            onClick={() => fileInput.current?.click()}>
            <KnowledgeFileMark format={format} />
            {file ? <>
              <span className="knowledge-file-description"><strong id="kb-import-name" dir="auto" title={file.name}>{file.name}</strong>
                <small id="kb-import-size">{formatBytes(file.size, i18n.language)}</small></span>
              <span className="knowledge-file-change" title={t('settings.knowledgeBases.changeFile')}><HugeiconsIcon icon={FolderOpenIcon} size={17} aria-hidden="true" /></span>
            </> : <span className="knowledge-file-prompt"><strong>{t('settings.knowledgeBases.chooseFile')}</strong><small>{t('settings.knowledgeBases.dropFile')}</small></span>}
          </button>
        </div>
        <details className="knowledge-formats"><summary><HugeiconsIcon icon={ArrowDown01Icon} size={14} aria-hidden="true" />
          {t('settings.knowledgeBases.formatDetails', { limit: limitMiB })}</summary>
          <p id="kb-import-formats" dir="ltr">{supportedFormats.join(' · ')}</p>
        </details>
        {file && !valid && <p role="alert">{t('settings.knowledgeBases.invalidOriginal', { limit: limitMiB })}</p>}
        {valid && <Field><FieldLabel htmlFor="kb-import-title">{t('settings.knowledgeBases.importTitle')}</FieldLabel>
          <Input id="kb-import-title" value={title} maxLength={200} disabled={busy || attempted} onChange={event => setTitle(event.target.value)} />
        </Field>}
        {needsModel && valid && <Field><FieldLabel htmlFor="kb-import-model">{t('settings.knowledgeBases.visionModel')}</FieldLabel>
          <select id="kb-import-model" value={model} disabled={busy || !models.data?.items.length || models.loading} onChange={event => setModel(event.target.value)}>
            <option value="">{t('settings.knowledgeBases.chooseVisionModel')}</option>
            {models.data?.items.map(item => <option key={item.id} value={item.id}>{item.display_name}</option>)}
          </select>
          {models.data?.items.length === 0 && <p role="status">{t('settings.knowledgeBases.noVisionModels')}</p>}
          {Boolean(models.error) && !unavailable && <button type="button" className="knowledge-import-retry" onClick={models.refresh}>{errorMessage(models.error)} · {t('settings.resources.retry')}</button>}
        </Field>}
        {busy && <div className="knowledge-import-progress">
          <div><span id="kb-import-status" role="status">{t(`settings.knowledgeBases.${status}`)}</span>
            {uploadPercent !== undefined && <span>{(uploadPercent / 100).toLocaleString(i18n.language, { style: 'percent' })}</span>}</div>
          <progress aria-labelledby="kb-import-status" max={100} value={uploadPercent} />
        </div>}
        {unavailable && <p role="alert">{t('settings.knowledgeBases.fileClientUnavailable')}</p>}
        {Boolean(failure) && !unavailable && <p role="alert">{errorMessage(failure)}</p>}
      </div>
      <DialogFooter><Button variant="ghost" onClick={onClose}>{t('settings.common.close')}</Button>
        {terminal ? <Button onClick={() => choose(file, title)}>{t('settings.knowledgeBases.restartImport')}</Button> :
          <Button disabled={!valid || !title.trim() || busy || unavailable || (needsModel && !model)} onClick={() => void submit()}>{t(attempted && !busy && !unavailable ? 'settings.resources.retry' : 'settings.knowledgeBases.importOriginal')}</Button>}
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
