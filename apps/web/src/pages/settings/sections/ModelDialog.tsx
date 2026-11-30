/**
 * [INPUT]: 个人模型详情、共享接入地址解析与对话容量默认值、媒体表单状态和设置接口。
 * [OUTPUT]: 对话/图片/视频共用稳定弹窗，切换只替换字段并保留各类型草稿、对话型号选择与测试结果；接入信息变化后丢弃旧测试与发现回包。对话容量预填可改，手填和批量添加均提示输出超限。
 * [POS]: 保存时显示字段错误并聚焦首错。设置模型编辑入口，统一承载保存、加载和类型选择；新建有成功项时通知列表。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon } from '@hugeicons/core-free-icons'
import { toast } from 'sonner'
import { MAX_MODELS_CREATE, UPSTREAM_REASONS, type CreateUserModelInput, type DiscoveredModel, type ModelCapabilities, type ModelTestResult } from '@monkeyai/protocol'
import { DEFAULT_CHAT_TOKEN_LIMITS, parseModelBaseUrl, THINKING_EFFORTS, type ThinkingEffort } from '@monkeyai/protocol/models'
import { thinkingCapabilities } from '@monkeyai/protocol/thinking'
import { Button } from '@monkeyai/ui/components/button'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { Field, FieldDescription, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Spinner } from '@monkeyai/ui/components/spinner'
import { Switch } from '@monkeyai/ui/components/switch'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@monkeyai/ui/components/table'
import { useSettings, type ModelType, type UserModel } from '@/features/settings/store'
import { errorMessage } from '@/shared/errors'
import { ModelFormField } from './ModelFormField'
import { ResourceDialog } from '../ResourceEditor'
import { MediaModelFields, ModelKindField, useMediaModelForm, type EditableModelKind } from './MediaModelDialog'

/** 对话模型的接口类型；图片和视频使用独立能力表单。 */
const CHAT_TYPES: Record<ModelType, string> = { openai_chat_completions: 'OpenAI Chat', openai_responses: 'OpenAI Responses', anthropic: 'Anthropic' }
/** 服务商列表里常见的非对话型号，默认折叠；只按型号名判断，用户可以展开 */
const NON_CHAT = /embed|whisper|\btts\b|speech|audio|transcri|dall-e|image|moderation|rerank|realtime|sora|babbage|davinci/i
/** 运行时给的失败分类，列型号与试调用共用；不认识的码退回原始文案 */
const REASONS = new Set<string>(UPSTREAM_REASONS)

type Discovery = { state: 'idle' } | { state: 'loading' } | { state: 'error'; error: unknown } | { state: 'ready'; models: DiscoveredModel[] }
const NO_MODELS: DiscoveredModel[] = []
/** 一条待添加的模型在表格里的可编辑值 */
interface Draft {
  name: string
  context: string
  output: string
  vision: boolean
  efforts?: ThinkingEffort[]
  error?: string
}

const positiveInt = (value: string) => Number.isSafeInteger(Number(value)) && Number(value) > 0
/** 发现结果缺少可用的输出上限时，最多预留四分之一窗口给输出。 */
function resolvedCapabilities(model: DiscoveredModel): ModelCapabilities {
  const context = model.context_window_tokens ?? DEFAULT_CHAT_TOKEN_LIMITS.context_window_tokens
  const output = model.max_output_tokens
  const fallback = Math.min(DEFAULT_CHAT_TOKEN_LIMITS.max_output_tokens, Math.max(1, Math.floor(context / 4)))
  return {
    context_window_tokens: context,
    max_output_tokens: output !== undefined && output > 0 && output < context ? output : fallback,
    supports_vision: model.supports_vision ?? false,
  }
}

function draftFor(model: DiscoveredModel): Draft {
  const capabilities = resolvedCapabilities(model)
  return {
    name: model.display_name ?? model.id,
    context: String(capabilities.context_window_tokens),
    output: String(capabilities.max_output_tokens),
    vision: capabilities.supports_vision,
  }
}

function reasonText(t: ReturnType<typeof useTranslation>['t'], reason: unknown, fallback: string, status?: unknown): string {
  return typeof reason === 'string' && REASONS.has(reason) ? t('settings.models.upstreamErrors.' + reason, { status: typeof status === 'number' ? status : '' }) : fallback
}

/** 列型号的失败经 ACP 错误信封回来，分类在 data.reason */
function discoveryErrorText(t: ReturnType<typeof useTranslation>['t'], error: unknown): string {
  const data = (error as { data?: { reason?: unknown; status?: unknown } } | null)?.data
  return reasonText(t, data?.reason, errorMessage(error), data?.status)
}

function EffortField({ value, defaults, onChange }: { value?: ThinkingEffort[]; defaults: ThinkingEffort[]; onChange: (efforts?: ThinkingEffort[]) => void }) {
  const { t } = useTranslation()
  const selected = value ?? defaults
  return <fieldset className="space-y-2">
    <legend className="text-sm font-medium">{t('settings.models.supportedEfforts')}</legend>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      {THINKING_EFFORTS.map(effort => <label key={effort} className="flex items-center gap-1 text-xs"><Checkbox checked={selected.includes(effort)} onCheckedChange={on => onChange(THINKING_EFFORTS.filter(e => e === effort ? on : selected.includes(e)))} />{effort}</label>)}
      {value !== undefined && <Button type="button" variant="ghost" size="xs" onClick={() => onChange(undefined)}>{t('settings.models.resetEfforts')}</Button>}
    </div>
    <FieldDescription>{t('settings.models.effortsHint')}</FieldDescription>
  </fieldset>
}

export function ModelDialog({ id, onCreated, onClose }: { id: string | null; onCreated?: () => void; onClose: () => void }) {
  const { t } = useTranslation()
  const get = useSettings((s) => s.getModel),
    save = useSettings((s) => s.saveModel),
    discover = useSettings((s) => s.discoverModels),
    createMany = useSettings((s) => s.createModels),
    testModel = useSettings((s) => s.testModel)
  const [model, setModel] = useState<UserModel | null>(null)
  const [kind, setKind] = useState<EditableModelKind>('text')
  const media = useMediaModelForm({ id, kind, model })
  const [loading, setLoading] = useState(Boolean(id)),
    [error, setError] = useState<unknown>(null),
    [retry, setRetry] = useState(0)
  const [name, setName] = useState(''),
    [upstream, setUpstream] = useState(''),
    [url, setUrl] = useState(''),
    [key, setKey] = useState('')
  const [protocol, setProtocol] = useState<ModelType>('openai_chat_completions')
  const catalog = useSettings(s => s.config?.models)
  const overrides = catalog?.model_effort_overrides
  const gateway = catalog?.status?.gatewayBaseUrl ?? undefined
  const [effortEdit, setEffortEdit] = useState<ThinkingEffort[] | null>()
  const efforts = effortEdit === undefined ? (id ? overrides?.[id] : undefined) : effortEdit ?? undefined
  const savedOverride = id ? overrides?.[id] : undefined
  const declared = model && model.model_id === upstream.trim() && model.protocol === protocol
    ? model.advanced_config?.thinking_efforts ?? model.thinking_efforts ?? (savedOverride === undefined ? catalog?.all.find(entry => entry.id === id)?.thinking_efforts : undefined)
    : undefined
  const [context, setContext] = useState(String(DEFAULT_CHAT_TOKEN_LIMITS.context_window_tokens)),
    [output, setOutput] = useState(String(DEFAULT_CHAT_TOKEN_LIMITS.max_output_tokens)),
    [vision, setVision] = useState(false)
  // 从服务商拉到的列表、勾选的型号及其可编辑值；接入信息变化后列表作废
  const [discovery, setDiscovery] = useState<Discovery>({ state: 'idle' })
  const [drafts, setDrafts] = useState(new Map<string, Draft>())
  const [filter, setFilter] = useState('')
  const [showAll, setShowAll] = useState(false)
  // 每个型号最近一次试调用的结果，按上游型号存；改动接入信息后作废
  const [tests, setTests] = useState(new Map<string, ModelTestResult | 'running'>())
  const connectionRevision = useRef(0)
  const pendingDiscovery = useRef<number | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  useEffect(() => {
    let active = true
    if (id) {
      setLoading(true)
      setError(null)
      void get(id)
        .then((value) => {
          if (!active) return
          setModel(value)
          setName(value.display_name)
          setUpstream(value.model_id)
          setKind(value.kind ?? 'text')
          if (value.protocol === 'openai_chat_completions' || value.protocol === 'openai_responses' || value.protocol === 'anthropic') setProtocol(value.protocol)
          setUrl(value.base_url)
          setKey('')
          setContext(String(value.advanced_config?.context_window_tokens ?? ''))
          setOutput(String(value.advanced_config?.max_output_tokens ?? ''))
          setVision(value.advanced_config?.supports_vision ?? false)
        })
        .catch((err) => {
          if (active) setError(err)
        })
        .finally(() => {
          if (active) setLoading(false)
        })
    }
    return () => {
      active = false
    }
  }, [id, get, retry])

  const { url: baseUrl } = parseModelBaseUrl(url)
  const connection = { protocol, base_url: baseUrl ?? '', api_key: key.trim() }
  const discovered = discovery.state === 'ready' ? discovery.models : NO_MODELS
  // 勾选的按列表顺序排，不随勾选先后变
  const selected = discovered.filter((item) => drafts.has(item.id))
  const batch = selected.length > 0
  const matching = useMemo(() => {
    const text = filter.trim().toLowerCase()
    return discovered.filter((item) => !text || item.id.toLowerCase().includes(text) || item.display_name?.toLowerCase().includes(text))
  }, [discovered, filter])
  const foldable = matching.filter((item) => NON_CHAT.test(item.id) && !drafts.has(item.id))
  const visible = showAll ? matching : matching.filter((item) => !foldable.includes(item))
  const canFetch = !id && Boolean(baseUrl) && Boolean(key.trim()) && discovery.state !== 'loading'
  // 填了密钥就按屏幕上的配置直连服务商测；没填密钥时只能测已保存的那份，所以要求接入信息没被改过
  const canTest = Boolean(baseUrl) && Boolean(key.trim())
  const canTestSaved = Boolean(id && model && !key.trim() && baseUrl && protocol === model.protocol &&
    upstream.trim() === model.model_id && baseUrl === parseModelBaseUrl(model.base_url).url)
  const invalidateConnection = () => {
    connectionRevision.current++
    setTests(new Map())
    setDiscovery({ state: 'idle' })
    setDrafts(new Map())
    setFilter('')
    setShowAll(false)
  }
  const changeProtocol = (value: ModelType) => {
    if (value !== protocol) invalidateConnection()
    setProtocol(value)
  }
  const changeUrl = (value: string) => {
    if (value.trim() !== url.trim()) invalidateConnection()
    setUrl(value)
  }
  const changeKey = (value: string) => {
    if (value.trim() !== key.trim()) invalidateConnection()
    setKey(value)
  }
  const toggle = (item: DiscoveredModel, checked: boolean) =>
    setDrafts((previous) => {
      const next = new Map(previous)
      if (!checked) next.delete(item.id)
      else if (!next.has(item.id) && next.size < MAX_MODELS_CREATE) next.set(item.id, draftFor(item))
      return next
    })
  const toggleVisible = (checked: boolean) =>
    setDrafts((previous) => {
      const next = new Map(previous)
      for (const item of visible) {
        if (!checked) next.delete(item.id)
        else if (!next.has(item.id) && next.size < MAX_MODELS_CREATE) next.set(item.id, draftFor(item))
      }
      return next
    })
  // 改过的行清掉上次的失败原因，重试时再报
  const editDraft = (modelId: string, patch: Partial<Draft>) =>
    setDrafts((previous) => {
      const current = previous.get(modelId)
      if (!current) return previous
      const next = new Map(previous)
      next.set(modelId, { ...current, ...patch, error: undefined })
      return next
    })

  /** 用当前填写的接入信息试调一个型号；调不通也是正常结果，原地显示不打断填写 */
  async function runTest(modelId: string, saved = false) {
    const target = modelId.trim()
    if (!target || tests.get(target) === 'running' || (saved ? !canTestSaved || !id : !canTest)) return
    const revision = connectionRevision.current
    setTests((previous) => new Map(previous).set(target, 'running'))
    try {
      const result = await testModel(saved ? { id: id! } : { ...connection, model_id: target })
      if (alive.current && revision === connectionRevision.current) setTests((previous) => new Map(previous).set(target, result))
    } catch (err) {
      if (alive.current && revision === connectionRevision.current) setTests((previous) => new Map(previous).set(target, { ok: false, message: errorMessage(err) }))
    }
  }

  function testStatus(modelId: string) {
    const state = tests.get(modelId.trim())
    if (!state) return null
    if (state === 'running') {
      return (
        <p role="status" className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Spinner />
          {t('settings.models.testing')}
        </p>
      )
    }
    if (state.ok) return <p role="status" className="text-xs text-primary-text">{t('settings.models.testPassed', { model: state.model ?? modelId.trim() })}</p>
    return (
      <div role="status" className="space-y-0.5 text-xs text-destructive select-text">
        <p>{reasonText(t, state.reason, t('settings.models.testFailed'))}</p>
        {state.message && <p className="break-words opacity-80">{state.message}</p>}
      </div>
    )
  }

  async function fetchModels() {
    const revision = connectionRevision.current
    if (!canFetch || pendingDiscovery.current === revision) return
    pendingDiscovery.current = revision
    setDiscovery({ state: 'loading' })
    setDrafts(new Map())
    try {
      const models = await discover(connection)
      if (alive.current && revision === connectionRevision.current) setDiscovery({ state: 'ready', models })
    } catch (err) {
      if (alive.current && revision === connectionRevision.current) setDiscovery({ state: 'error', error: err })
    } finally {
      if (pendingDiscovery.current === revision) pendingDiscovery.current = null
    }
  }

  const submitSingle = () =>
    save(
      {
        display_name: name.trim(),
        model_id: upstream.trim(),
        protocol,
        base_url: connection.base_url,
        ...(key.trim() ? { api_key: key.trim() } : {}),
        advanced_config: { context_window_tokens: Number(context), max_output_tokens: Number(output), supports_vision: vision },
        ...(overrides && effortEdit !== undefined && { thinking_efforts: effortEdit }),
      },
      id ?? undefined,
    )
  /** 成功的行离开列表，失败的留下并显示原因；有失败就让对话框留着重试 */
  async function submitBatch() {
    const inputs: CreateUserModelInput[] = selected.map((item) => {
      const draft = drafts.get(item.id)!
      return {
        display_name: draft.name.trim(),
        model_id: item.id,
        ...connection,
        advanced_config: { context_window_tokens: Number(draft.context), max_output_tokens: Number(draft.output), supports_vision: draft.vision },
        ...(overrides && draft.efforts && { thinking_efforts: draft.efforts }),
      }
    })
    const results = await createMany(inputs)
    if (!alive.current) return
    const failed = results.filter((result) => result.error).length
    setDrafts((previous) => {
      const next = new Map(previous)
      for (const result of results) {
        const modelId = inputs[result.index]?.model_id
        const current = modelId ? next.get(modelId) : undefined
        if (!modelId || !current) continue
        if (result.error) next.set(modelId, { ...current, error: result.error })
        else next.delete(modelId)
      }
      return next
    })
    if (failed) {
      if (failed < results.length) {
        onCreated?.()
        toast.success(t('settings.models.addedMany', { count: results.length - failed }))
      }
      throw new Error(t('settings.models.partialFailure', { succeeded: results.length - failed, failed }))
    }
  }

  return (
    <ResourceDialog
      title={t(id ? 'settings.models.editTitle' : 'settings.models.addTitle')}
      onClose={onClose}
      onSaved={id ? undefined : onCreated}
      valid={(!id || Boolean(model)) && (kind === 'text' ? selected.length <= MAX_MODELS_CREATE : media.canSubmit)}
      validateFields
      resetKey={kind}
      loading={loading}
      error={error}
      reload={id ? () => setRetry((value) => value + 1) : undefined}
      wide={kind === 'text' && discovery.state === 'ready'}
      submitLabel={kind === 'text' && batch ? t('settings.models.addMany', { count: selected.length }) : undefined}
      successText={kind === 'text' && batch ? t('settings.models.addedMany', { count: selected.length }) : undefined}
      onSave={kind === 'text' ? () => (batch ? submitBatch() : submitSingle()) : media.submit}
    >
      <ModelKindField kind={kind} disabled={Boolean(id)} onChange={setKind} />
      {kind !== 'text' ? <MediaModelFields form={media} /> : <>
      <Field>
        <FieldLabel htmlFor="model-protocol">{t('settings.models.type')}</FieldLabel>
        <Select
          items={CHAT_TYPES}
          value={protocol}
          onValueChange={(v) => {
            if (v) changeProtocol(v as ModelType)
          }}
        >
          <SelectTrigger id="model-protocol">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(CHAT_TYPES).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <ModelFormField field="url" value={url} onChange={changeUrl} placeholder="https://api.example.com/v1" />
      <ModelFormField field="key" value={key} onChange={changeKey} required={!id}
        placeholder={t(model?.api_key_configured ? 'settings.models.apiKeyKeep' : 'settings.models.apiKeyNew')}
        action={!id && (
          <Button type="button" variant="outline" className="shrink-0" disabled={!canFetch} onClick={() => void fetchModels()}>
            {discovery.state === 'loading' && <Spinner />}
            {t(discovery.state === 'loading' ? 'settings.models.fetching' : 'settings.models.fetchModels')}
          </Button>
        )}>
        {!id && <FieldDescription>{t('settings.models.fetchHint')}</FieldDescription>}
      </ModelFormField>
      {discovery.state === 'error' && (
        <p role="alert" data-discovery-error className="text-sm text-destructive">
          {discoveryErrorText(t, discovery.error)}
        </p>
      )}
      {discovery.state === 'ready' && (
        <div className="overflow-hidden rounded-md border">
          <div className="flex flex-wrap items-center gap-3 border-b bg-muted/30 px-3 py-2">
            <Checkbox
              aria-label={t('settings.models.selectVisible')}
              checked={visible.length > 0 && visible.every((item) => drafts.has(item.id))}
              indeterminate={visible.some((item) => drafts.has(item.id)) && !visible.every((item) => drafts.has(item.id))}
              disabled={!visible.length || visible.length > MAX_MODELS_CREATE}
              onCheckedChange={(checked) => toggleVisible(Boolean(checked))}
            />
            <Input data-search-field aria-label={t('settings.models.listSearch')} placeholder={t('settings.models.listSearch')} value={filter} className="h-8 min-w-40 flex-1" onChange={(e) => setFilter(e.target.value)} />
            <span className="text-xs text-muted-foreground">
              {t('settings.models.selectedCount', { count: drafts.size })} · {t('settings.models.discoveredCount', { count: discovered.length })}
            </span>
          </div>
          <ul aria-label={t('settings.models.discovered')} className="max-h-56 divide-y overflow-y-auto overscroll-contain">
            {visible.map((item) => {
              const checked = drafts.has(item.id)
              return (
                <li key={item.id}>
                  <label className="flex cursor-pointer items-center gap-3 px-3 py-2 hover:bg-accent/50">
                    <Checkbox aria-label={t('settings.models.selectModel', { name: item.id })} checked={checked} disabled={!checked && drafts.size >= MAX_MODELS_CREATE} onCheckedChange={(value) => toggle(item, Boolean(value))} />
                    <span className="block min-w-0 flex-1 truncate font-mono text-xs" title={item.id}>
                      {item.id}
                      {item.display_name && <span className="ml-2 font-sans text-muted-foreground">{item.display_name}</span>}
                    </span>
                  </label>
                </li>
              )
            })}
            {!visible.length && <li className="px-3 py-6 text-center text-sm text-muted-foreground">{t(discovered.length ? 'settings.resources.noMatches' : 'settings.models.discoveredEmpty')}</li>}
          </ul>
          {foldable.length > 0 && (
            <div className="border-t px-3 py-1.5">
              <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => setShowAll((value) => !value)}>
                {t(showAll ? 'settings.models.hideNonChat' : 'settings.models.showNonChat', { count: foldable.length })}
              </Button>
            </div>
          )}
          {(drafts.size >= MAX_MODELS_CREATE || visible.length > MAX_MODELS_CREATE) && (
            <p className="border-t px-3 py-1.5 text-xs text-muted-foreground">{t('settings.models.selectionLimit', { count: MAX_MODELS_CREATE })}</p>
          )}
        </div>
      )}
      {batch ? (
        <div className="space-y-2">
          <p className="text-sm font-medium">{t('settings.models.selectedModels')}</p>
          <div className="rounded-md border">
            <Table className="text-xs" aria-label={t('settings.models.selectedModels')}>
              <TableHeader className="bg-muted/50">
                <TableRow className="hover:bg-transparent">
                  <TableHead scope="col" className="px-3 text-xs text-muted-foreground">{t('settings.models.model')}</TableHead>
                  <TableHead scope="col" className="px-2 text-xs text-muted-foreground">{t('settings.models.displayName')}</TableHead>
                  <TableHead scope="col" className="w-28 px-2 text-xs whitespace-normal text-muted-foreground">{t('settings.models.contextWindow')}</TableHead>
                  <TableHead scope="col" className="w-28 px-2 text-xs whitespace-normal text-muted-foreground">{t('settings.models.maxOutput')}</TableHead>
                  <TableHead scope="col" className="w-20 px-2 text-xs whitespace-normal text-muted-foreground">{t('settings.models.supportsImages')}</TableHead>
                  <TableHead scope="col" className="w-24 px-2" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {selected.map((item) => {
                  const draft = drafts.get(item.id)!
                  return (
                    <TableRow key={item.id} className="hover:bg-transparent" data-model-row={item.id}>
                      <TableCell className="max-w-48 px-3 py-2 align-middle whitespace-normal">
                        <div className="truncate font-mono" title={item.id}>{item.id}</div>
                        <div className="mt-1 space-y-1">
                          {testStatus(item.id)}
                          {overrides && <details><summary className="cursor-pointer">{t('settings.models.supportedEfforts')}</summary><EffortField value={draft.efforts} defaults={thinkingCapabilities(protocol, item.id, gateway).efforts} onChange={efforts => editDraft(item.id, { efforts })} /></details>}
                          {draft.error && <p className="break-words text-destructive select-text">{draft.error}</p>}
                        </div>
                      </TableCell>
                      <TableCell className="px-2 py-2 align-middle">
                        <ModelFormField compact field="name" id={'model-row-name-' + item.id} value={draft.name} onChange={value => editDraft(item.id, { name: value })} />
                      </TableCell>
                      <TableCell className="px-2 py-2 align-middle">
                        <ModelFormField compact field="context" id={'model-row-context-' + item.id} value={draft.context} onChange={value => editDraft(item.id, { context: value })} />
                      </TableCell>
                      <TableCell className="px-2 py-2 align-middle">
                        <ModelFormField compact field="output" id={'model-row-output-' + item.id} value={draft.output} max={positiveInt(draft.context) ? Number(draft.context) - 1 : undefined} onChange={value => editDraft(item.id, { output: value })} />
                      </TableCell>
                      <TableCell className="px-2 py-2 align-middle">
                        <Switch id={'model-row-vision-' + item.id} aria-label={t('settings.models.supportsImages')} checked={draft.vision} onCheckedChange={(value) => editDraft(item.id, { vision: value })} />
                      </TableCell>
                      <TableCell className="px-2 py-2 align-middle">
                        <div className="flex items-center justify-end gap-1">
                          <Button type="button" variant="ghost" size="xs" disabled={!canTest || tests.get(item.id) === 'running'} aria-label={t('settings.models.testSelected', { name: item.id })} onClick={() => void runTest(item.id)}>
                            {t('settings.models.testModel')}
                          </Button>
                          <Button type="button" variant="ghost" size="icon-sm" aria-label={t('settings.models.removeSelected', { name: item.id })} onClick={() => toggle(item, false)}>
                            <HugeiconsIcon icon={Cancel01Icon} size={14} />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        </div>
      ) : (
        <>
          <ModelFormField field="name" value={name} onChange={setName} placeholder={t('settings.models.namePlaceholder')} />
          <ModelFormField field="upstream" value={upstream} onChange={setUpstream} placeholder={t('settings.models.modelPlaceholder')}
            action={<Button
              type="button"
              variant="outline"
              className="shrink-0"
              disabled={!upstream.trim() || tests.get(upstream.trim()) === 'running' || (!canTest && !canTestSaved)}
              onClick={() => void runTest(upstream, !key.trim())}
            >
              {t('settings.models.testModel')}
            </Button>}>
            {testStatus(upstream)}
            {!canTest && !canTestSaved && <FieldDescription>{t('settings.models.testNeedsKey')}</FieldDescription>}
          </ModelFormField>
          <div className="grid grid-cols-2 gap-4">
            <ModelFormField field="context" value={context} onChange={setContext} />
            <ModelFormField field="output" value={output} onChange={setOutput} max={positiveInt(context) ? Number(context) - 1 : undefined} />
          </div>
          <Field orientation="horizontal">
            <FieldLabel htmlFor="model-vision">{t('settings.models.supportsImages')}</FieldLabel>
            <Switch id="model-vision" checked={vision} onCheckedChange={setVision} />
          </Field>
          {overrides && upstream.trim() && <EffortField value={efforts} defaults={thinkingCapabilities(protocol, upstream.trim(), gateway, declared ?? undefined).efforts} onChange={levels => setEffortEdit(levels ?? (savedOverride !== undefined ? null : undefined))} />}
        </>
      )}
      </>}
    </ResourceDialog>
  )
}
