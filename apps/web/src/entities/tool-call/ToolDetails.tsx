/**
 * [INPUT]: 依赖工具投影、展示转换、全文读取、搜索字段位置和浏览器工具详情。
 * [OUTPUT]: 会话、子代理和文件调用记录使用 recordOnly，只显示调用记录正文与按需补读提示，不显示“完整调用记录”标题，不附参数、格式化结果、原始返回或技术详情入口；其他独立详情和额外批次记录保留默认收起的“查看技术详情”入口，ExecuteCode 按真实工具名识别，纯目录查询不改变记录类型，不再单列结果或错误，原始打印与异常只保留在技术记录内，保留结构化结果、复制与全文读取；审批仍直接展示输入，内容更新保留展开选择；搜索选中时显示完整匹配记录并补读截断输出；切换搜索词保留已揭示的长记录，避免收缩触发自动翻页。
 * [POS]: 通用工具详情入口；全文按需读取，浏览器工具交给专用组件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useContext, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Button } from '@monkeyai/ui/components/button'
import { CodeSnippet } from '@/shared/ui/CodeSnippet'
import { CodeBlock, CodeBlockContent, CodeBlockLine } from '@monkeyai/ui/components/code-block'
import { fileType } from '@/shared/file-type'
import { ArrowRight01Icon, File01Icon } from '@hugeicons/core-free-icons'
import type { ToolCallView } from './types'
import { ToolRecordReadingContext, ToolSearchContext } from './ToolSearchContext'
import { toolRecordRange } from './tool-search'
import { BrowserToolDetails } from './BrowserToolDetails'
import { fetchToolDetail, fetchToolOutput } from './output'
import { useServerLabels } from './server-labels'
import { ToolName } from './ToolName'
import { ToolCopyButton as CopyButton } from '@/shared/ui/ToolCopyButton'
import { MotionBody, revealDetails } from './disclosure-motion'
import { agentResult, capabilityName, capabilityResults, capabilityTargets, codeModeResult, describeTool, toolIdentity, displayPath, editReplacements, globFiles, inputRecord, inputText, isStructuredJson, isWorkspacePath, loadedCapabilities, readFileLines, searchMatches } from './presentation'

const PREVIEW_LINES = 120
const PREVIEW_CHARS = 16_000

function MoreButton({ onClick }: { onClick: () => void }) {
  const { t } = useTranslation()
  return (
    <Button type="button" variant="link" size="xs" className="tool-show-more" onClick={onClick}>
      {t('tools.showAll')}
    </Button>
  )
}

function Section({ title, copy, children, className = '', collapsible = false }: { title?: ReactNode; copy?: string; children: ReactNode; className?: string; collapsible?: boolean }) {
  const floatingCopy = title == null && copy !== undefined
  const heading = title == null && copy === undefined ? null : (
    <div className="tool-section-heading">
      {title != null && <span>{title}</span>}
      {copy !== undefined && <CopyButton text={copy} />}
    </div>
  )
  if (!collapsible) return <section className={'tool-section ' + className + (floatingCopy ? ' tool-section-copy-only' : '')}>{heading}{children}</section>
  return (
    <details className={'tool-section ' + className + ' tool-result-details'} open onToggle={revealDetails}>
      <summary className="tool-section-heading">
        <span className="tool-result-title">
          {title}
          <HugeiconsIcon icon={ArrowRight01Icon} size={12} className="tool-result-chevron tool-disclosure-chevron" aria-hidden="true" />
        </span>
        {copy !== undefined && <CopyButton text={copy} />}
      </summary>
      <MotionBody open>{children}</MotionBody>
    </details>
  )
}

/** 未知工具的契约来自服务端，不能靠本机字段白名单删掉 false、数组或嵌套参数。 */
function ToolParameters({ input, title, commandLanguage, browserEvaluate }: { input: unknown; title?: ReactNode; commandLanguage?: string; browserEvaluate?: boolean }) {
  const { t } = useTranslation()
  if (input === undefined) return <p className="tool-empty">{t('tools.noParameters')}</p>
  const entries = Object.entries(inputRecord(input))
  return (
    <Section title={title ?? t('tools.parameters')} copy={JSON.stringify(input, null, 2)}>
      {entries.length ? <dl className="tool-input-fields select-text">
        {entries.map(([key, value]) => <div key={key}>
          <dt title={key}><code>{key}</code></dt>
          <dd><ToolText text={typeof value === 'string' && value ? value : JSON.stringify(value, null, 2) ?? String(value)} detectJson
            snippet={key === 'command' && commandLanguage ? { language: commandLanguage, title: t('tools.command') }
              : browserEvaluate && key === 'expression' && typeof value === 'string' && value.includes('\n') ? { language: 'javascript', title: 'JavaScript' } : undefined} /></dd>
        </div>)}
      </dl> : <ToolText text={JSON.stringify(input, null, 2) ?? String(input)} detectJson />}
    </Section>
  )
}

type Snippet = { title: string; language?: string; startLine?: number }
function ToolText({ text, prose = false, search, recordId, snippet: explicit, detectJson = false }: { text: string; prose?: boolean; search?: { callId: string; range?: [number, number] }; recordId?: string; snippet?: Snippet; detectJson?: boolean }) {
  const { t } = useTranslation()
  const memory = useContext(ToolRecordReadingContext)
  const json = useMemo(() => detectJson && !explicit && isStructuredJson(text), [detectJson, explicit, text])
  const snippet = explicit ?? (json ? { language: 'json', title: 'JSON' } : undefined)
  const [expanded, setExpanded] = useState(Boolean(recordId && memory?.fullRecords?.has(recordId)))
  useEffect(() => { if (search && !expanded) setExpanded(true) }, [search, expanded])
  const preview = expanded || search ? text : text.slice(0, PREVIEW_CHARS).split('\n').slice(0, PREVIEW_LINES).join('\n')
  if (!text && !snippet) return <p className="tool-empty">{t('tools.emptyContent')}</p>
  return (
    <>
      {snippet ? <><CodeSnippet {...snippet} code={preview} value={text} compact maxHeight={320} />{!text && <p className="tool-empty">{t('tools.emptyContent')}</p>}</>
        : <pre className={'tool-text select-text' + (prose ? ' tool-prose' : '')} data-search-tool-call={search?.callId} data-search-start={search?.range?.[0]} data-search-end={search?.range?.[1]}>{preview}</pre>}
      {preview.length < text.length && <MoreButton onClick={() => {
        if (recordId && memory) (memory.fullRecords ??= new Set()).add(recordId)
        setExpanded(true)
      }} />}
    </>
  )
}

function FileContent({ output, path, startLine }: { output: string; path: string; startLine?: number }) {
  const { t } = useTranslation()
  const lines = useMemo(() => readFileLines(output), [output])
  return <Section title={t('tools.fileContent')} collapsible>
    <ToolText text={lines ? lines.map(line => line.text).join('\n') : output} snippet={{ title: path || t('tools.fileContent'), language: fileType(path).language, startLine: lines?.[0]?.number ?? startLine }} />
  </Section>
}

function SearchOutput({ output, files, cwd }: { output: string; files: boolean; cwd: string }) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const matches = files ? globFiles(output) : searchMatches(output)
  if (output.trim() === 'No files matched the pattern.' || output.trim() === 'No matches found.') return <p className="tool-empty">{t('tools.noMatches')}</p>
  if (!matches)
    return (
      <Section title={t('tools.results')} copy={output} collapsible>
        <ToolText text={output} detectJson />
      </Section>
    )
  const shown = expanded ? matches : matches.slice(0, PREVIEW_LINES)
  return (
    <Section title={t(files ? 'tools.fileCount' : 'tools.matchCount', { count: matches.length })} copy={output} collapsible>
      <ul className="tool-match-list select-text">
        {shown.map((match, index) => (
          <li key={index} className={'tool-match' + (files ? '' : ' tool-search-match')}>
            <div className="tool-match-location">
              <HugeiconsIcon icon={File01Icon} size={12} aria-hidden="true" />
              <span title={match.path}>{displayPath(match.path, cwd)}</span>
              {'bytes' in match && <span className="tool-match-meta">{t('tools.bytes', { count: match.bytes })}</span>}
            </div>
            {'text' in match && <CodeBlock className="source-block" data-compact="true" style={{ '--gutter-width': Math.max(2, String(match.line).length) + 'ch' } as CSSProperties}><CodeBlockContent wrap className="select-text" aria-label={match.path + ':' + match.line}>
              <CodeBlockLine number={match.line}>{match.text}</CodeBlockLine>
            </CodeBlockContent></CodeBlock>}
          </li>
        ))}
      </ul>
      {shown.length < matches.length && <MoreButton onClick={() => setExpanded(true)} />}
    </Section>
  )
}

function CapabilityOutput({ output, loading }: { output: string; loading: boolean }) {
  const { t } = useTranslation()
  const labels = useServerLabels()
  const loaded = loading ? loadedCapabilities(output, labels) : null
  const candidates = loading ? null : capabilityResults(output)
  return (
    <Section title={t(loading ? 'tools.result' : 'tools.results')} copy={output} collapsible>
      {loaded ? (
        <dl className="tool-fields [&_dd]:select-text">
          {loaded.loaded.length > 0 && <div><dt>{t('tools.loaded')}</dt><dd>{loaded.loaded.join(', ')}</dd></div>}
          {loaded.alreadyLoaded.length > 0 && <div><dt>{t('tools.alreadyLoaded')}</dt><dd>{loaded.alreadyLoaded.join(', ')}</dd></div>}
        </dl>
      ) : candidates ? candidates.length ? (
        <dl className="tool-fields [&_dd]:select-text">
          {candidates.map((item, index) => (
            <div key={item.id + '/' + index}>
              <dt title={item.id}>{item.name.startsWith('mcp__') ? capabilityName(item.id, labels) : item.name}{item.type && <span className="tool-match-meta"> · {t('tools.capabilityKinds.' + item.type)}</span>}</dt>
              <dd>{item.description}{item.status === 'deferred' || item.status === 'already_loaded' ? <span className="tool-match-meta"> {t(item.status === 'deferred' ? 'tools.availableToLoad' : 'tools.alreadyLoaded')}</span> : null}</dd>
            </div>
          ))}
        </dl>
      ) : <p className="tool-empty">{t('tools.noMatches')}</p> : <ToolText text={output} detectJson />}
    </Section>
  )
}

/** 截断的输出只在展开的卡片里按需补全，全文留在组件状态里，不写回 store */
function useFullOutput(call: ToolCallView | undefined, sessionId?: string) {
  const source = useMemo(() => ({}), [call?.id, sessionId, call?.output, call?.outputTruncated, call?.outputLength])
  const [loaded, setLoaded] = useState<{ source: object; output?: string; state: 'idle' | 'loading' | 'failed' }>({ source, state: 'idle' })
  const current = loaded.source === source ? loaded : undefined
  const state = current?.state ?? 'idle'
  const load = () => {
    if (!call || !sessionId || state === 'loading') return
    setLoaded({ source, state: 'loading' })
    fetchToolOutput(sessionId, call.id).then(
      output => setLoaded(previous => previous.source === source ? { source, output, state: 'idle' } : previous),
      () => setLoaded(previous => previous.source === source ? { source, state: 'failed' } : previous),
    )
  }
  return { output: current?.output ?? call?.output, truncated: Boolean(call?.outputTruncated) && current?.output === undefined, loadable: Boolean(sessionId), state, load }
}

function OutputNotice({ call, full }: { call: ToolCallView; full: ReturnType<typeof useFullOutput> }) {
  const { t } = useTranslation()
  return full.truncated ? <p className="tool-truncated" role="status">
    <span>{t('tools.outputTruncated', { count: call.outputLength ?? 0 })}</span>
    {full.loadable && <Button type="button" variant="link" size="xs" className="tool-show-more" disabled={full.state === 'loading'} onClick={full.load}>{t('tools.loadFullOutput')}</Button>}
    {full.state === 'failed' && <span className="text-destructive">{t('tools.loadFullOutputFailed')}</span>}
  </p> : null
}

function CallRecord({ call, full, recordCall, recordFull, titled = true }: { call: ToolCallView; full: ReturnType<typeof useFullOutput>; recordCall?: ToolCallView; recordFull: ReturnType<typeof useFullOutput>; titled?: boolean }) {
  const { t } = useTranslation()
  const snapshot = (source: ToolCallView, result: ReturnType<typeof useFullOutput>) => ({
    ...source, output: result.output,
    ...(source.outputTruncated !== undefined ? { outputTruncated: result.truncated } : {}),
  })
  const selection = useContext(ToolSearchContext)
  const operation = snapshot(call, full)
  const record = JSON.stringify(recordCall ? { call: snapshot(recordCall, recordFull), operation } : operation, null, 2)
  return <Section title={titled ? t('tools.fullCallRecord') : undefined} copy={record}>
    <ToolText text={record} recordId={titled ? undefined : call.id} search={selection?.target.toolCallId === call.id && selection.target.partKey !== 'label' && !recordCall ? { callId: call.id, range: toolRecordRange(operation, record, selection) } : undefined} />
    {recordCall && <OutputNotice call={recordCall} full={recordFull} />}
  </Section>
}

type DetailProps = Parameters<typeof ToolDetails>[0]
function DeferredDetail(props: DetailProps & { sessionId: string }) {
  const { t } = useTranslation()
  const [attempt, retry] = useState(0)
  const [detail, setDetail] = useState<Awaited<ReturnType<typeof fetchToolDetail>> | 'failed'>()
  useEffect(() => {
    let active = true
    setDetail(undefined)
    void fetchToolDetail(props.sessionId, props.call.id).then(value => { if (active) setDetail(value) }, () => { if (active) setDetail('failed') })
    return () => { active = false }
  }, [props.sessionId, props.call.id, attempt])
  if (detail === 'failed') return <Button variant="link" size="xs" onClick={() => retry(n => n + 1)}>{t('session.retry')}</Button>
  if (!detail) return <span role="status">{t('session.loading')}</span>
  return <ToolDetails {...props} call={{ ...props.call, deferredDetail: undefined, input: detail.input, output: detail.hasOutput === false ? undefined : detail.output, outputTruncated: undefined }} />
}

export function ToolDetails({ call, cwd = '', running = false, approval = false, sessionId, actions, nestedCalls = [], recordCall, disclosure = true, recordOnly = false }: { call: ToolCallView; cwd?: string; running?: boolean; approval?: boolean; sessionId?: string; actions?: ReactNode; nestedCalls?: ToolCallView[]; recordCall?: ToolCallView; disclosure?: boolean; recordOnly?: boolean }) {
  const { t } = useTranslation()
  const selection = useContext(ToolSearchContext)
  const searching = selection?.target.toolCallId === call.id && selection.target.partKey !== 'label'
  const full = useFullOutput(call, sessionId)
  useEffect(() => { if (searching && full.truncated && full.state === 'idle') full.load() }, [searching, full.truncated, full.state, full.load])
  const recordFull = useFullOutput(recordCall, sessionId)
  const output = full.output
  const input = inputRecord(call.input)
  const labels = useServerLabels()
  if (call.deferredDetail && sessionId) return <DeferredDetail key={sessionId + '/' + call.id} {...{ call, sessionId, cwd, running, approval, actions, nestedCalls, recordCall, disclosure, recordOnly }} />
  const { action } = describeTool(call, cwd, labels)
  // 纯子步骤回显不另设批次入口；独有输出、异常和截断记录仍能在技术详情中查看。
  const program = call.name === 'ExecuteCode'
  const programResult = program && output !== undefined ? codeModeResult(output) : null
  const nestedOutputs = nestedCalls.filter(child => !child.outputTruncated && child.output !== undefined).map(child => child.output!.trim()).filter(Boolean)
  const repeatedOutput = (() => {
    const printed = programResult?.output.trim()
    if (!printed) return false
    if (nestedOutputs.includes(printed)) return true
    let combined = ''
    for (const childOutput of nestedOutputs) {
      combined += (combined ? '\n' : '') + childOutput
      if (combined === printed) return true
      if (combined.length >= printed.length) break
    }
    return false
  })()
  const programParameters = Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'code'))
  const batch = program && nestedCalls.length > 0
  const extraToolRecords = programResult?.tool_calls?.some(record => {
    const row = inputRecord(record)
    const child = nestedCalls.find(child => child.id === row.id)
    return !child || Object.entries(row).some(([key, value]) => !['id', 'name', 'status'].includes(key) || value !== child[key as 'id' | 'name' | 'status'])
  })
  const extraBatchRecord = extraToolRecords || typeof input.code === 'string' && Boolean(input.code.trim())
    || Object.keys(programParameters).length > 0 || full.truncated
    || Boolean(programResult?.error || programResult?.output && !repeatedOutput || output && !programResult)
    || Boolean(programResult && Object.keys(inputRecord(JSON.parse(output!))).some(key => !['output', 'error', 'tool_calls'].includes(key)))
  const identity = toolIdentity(call.name ?? '', labels)
  const generic = action === 'other'
  const isCommand = action === 'command' || action === 'commandBackground'
  const isAgent = action === 'agent' || action === 'agentBackground'
  const command = inputText(input, 'command')
  const path = inputText(input, 'file_path', 'notebook_path', 'path')
  const language = fileType(path).language
  const commandLanguage = call.name === 'PowerShell' ? 'powershell' : call.name === 'Cmd' ? 'bat' : 'bash'
  const changes = action === 'edit' ? editReplacements(input) : []
  const active = running && (call.status === 'pending' || call.status === 'in_progress')
  const status = call.status === 'completed' ? 'completed' : call.status === 'failed' ? 'failed' : active ? 'running' : 'unfinished'
  const fields: { key: string; value: string; copy?: string }[] = []
  const search = action === 'glob' || action === 'grep'
  const loadingCapability = action === 'toolLoad' || action === 'skillLoad'
  if (isCommand && cwd) fields.push({ key: 'cwd', value: cwd, copy: cwd })
  if (loadingCapability) {
    const targets = capabilityTargets(input, labels)
    if (targets.length) fields.push({ key: 'capabilities', value: targets.join(', ') })
  }
  if (path || (search && cwd)) {
    const rawPath = path || cwd
    fields.push({ key: search ? 'folder' : 'file', value: displayPath(rawPath, cwd), copy: isWorkspacePath(rawPath, cwd) ? rawPath : undefined })
  }
  const fieldNames = ['pattern', 'include', 'url', 'query', 'subagent_type', 'task_id', 'operation', 'to', 'name', 'skill']
  for (const key of fieldNames) if (typeof input[key] === 'string' && !(loadingCapability && key === 'skill')) fields.push({ key, value: input[key] as string })
  if (action === 'read' && typeof input.offset === 'number') fields.push({ key: 'startLine', value: String(input.offset + 1) })
  if (typeof input.limit === 'number') fields.push({ key: 'limit', value: String(input.limit) })
  if (typeof input.timeout === 'number') fields.push({ key: 'timeout', value: t('tools.milliseconds', { count: input.timeout }) })
  if (input.run_in_background === true) fields.push({ key: 'execution', value: t('tools.background') })

  const browser = !approval && sessionId && (call.name?.startsWith('mcp__monkeyai_browser__') || call.name?.startsWith('mcp__monkey_browser__'))

  const parameters = <>
    <div className="tool-call-identity">
      <code className="tool-full-name select-text" tabIndex={0} title={call.name}>{call.name || t('session.executionTool')}</code>
      {call.name && <CopyButton text={call.name} label={t('tools.copyName')} />}
    </div>
    {!generic && inputText(input, 'description') && <p className="tool-call-description select-text">{inputText(input, 'description')}</p>}
    {generic || isCommand && !approval ? <>
      {isCommand && cwd && <dl className="tool-fields"><div><dt>{t('tools.fields.cwd')}</dt><dd><span>{cwd}</span><CopyButton text={cwd} /></dd></div></dl>}
      <ToolParameters input={call.input} title={isCommand ? t('tools.commandParameters') : undefined} commandLanguage={isCommand ? commandLanguage : undefined}
        browserEvaluate={/^mcp__monkey(?:ai)?_browser__browser_evaluate$/.test(call.name ?? '')} />
    </> : <>
      {fields.length > 0 && <dl className="tool-fields [&_dd]:select-text">
        {fields.map(field => <div key={field.key}>
          <dt>{t('tools.fields.' + field.key)}</dt>
          <dd title={field.copy ?? field.value}>
            <span>{field.copy && field.value === '.' ? t('tools.currentFolder') : field.value}</span>
            {field.copy && <CopyButton text={field.copy} />}
          </dd>
        </div>)}
      </dl>}
      {typeof input.prompt === 'string' && <Section title={t(isAgent ? 'tools.assignment' : 'tools.instructions')} copy={input.prompt}><ToolText text={input.prompt} prose /></Section>}
    </>}
  </>

  const result = (
    <>
      {browser ? <BrowserToolDetails key={sessionId + '/' + call.id} call={call} sessionId={sessionId!} /> : <>
      {program && approval && typeof input.code === 'string' && (
        <ToolText text={input.code} snippet={{ title: t('tools.program'), language: 'javascript' }} />
      )}
      {isCommand && command && (
        <Section title={approval ? t('tools.command') : <code className="tool-full-name select-text" tabIndex={0} title={command} aria-label={t('tools.command')}>{'$ ' + command}</code>} copy={output ? command + '\n\n' + output : command} className={'tool-command-result' + (call.status === 'failed' ? ' tool-error' : '')} collapsible={!approval}>
          {approval && <ToolText text={command} snippet={{ title: call.name ?? commandLanguage, language: commandLanguage }} />}
          {output !== undefined ? output ? <ToolText text={output} /> : <p className="tool-empty">{t('session.executionNoOutput')}</p> : !approval && <p className="tool-empty">{t(active ? 'tools.waitingOutput' : 'tools.noResult')}</p>}
        </Section>
      )}
      {action === 'write' && typeof input.content === 'string' && (
        <ToolText text={input.content} snippet={{ title: t('tools.writeContent'), language }} />
      )}
      {changes.map((change, index) => (
        <section className="tool-change" key={index}>
          <div className="tool-change-heading">
            {t('tools.change', { count: index + 1 })}
            {change.all && <span>{t('tools.replaceAll')}</span>}
          </div>
          <div className="tool-diff">
            <div className="tool-diff-before min-w-0"><ToolText text={change.before} snippet={{ title: t('tools.before'), language }} /></div>
            <div className="tool-diff-after min-w-0"><ToolText text={change.after} snippet={{ title: t('tools.after'), language }} /></div>
          </div>
        </section>
      ))}
      {action === 'patch' && typeof input.patch === 'string' && (
        <ToolText text={input.patch} snippet={{ title: t('tools.patch'), language: 'diff' }} />
      )}
      {action === 'editNotebook' && typeof input.new_source === 'string' && (
        <ToolText text={input.new_source} snippet={{ title: t('tools.writeContent'), language: typeof input.language === 'string' ? input.language : undefined }} />
      )}
      {!program && !(isCommand && command) && (output !== undefined ? (
        !output ? (
          <p className="tool-empty">{t('session.executionNoOutput')}</p>
        ) : call.status === 'failed' ? (
          <Section title={t('tools.error')} copy={output} className="tool-error" collapsible={!approval}>
            <ToolText text={output} detectJson />
          </Section>
        ) : action === 'read' ? (
          <FileContent output={output} path={path} startLine={typeof input.offset === 'number' && Number.isSafeInteger(input.offset) && input.offset >= 0 ? input.offset + 1 : 1} />
        ) : search ? (
          <SearchOutput output={output} files={action === 'glob'} cwd={cwd} />
        ) : action === 'capabilitySearch' || action === 'toolSearch' || action === 'skillSearch' || action === 'toolLoad' ? (
          <CapabilityOutput output={output} loading={action === 'toolLoad'} />
        ) : (
          <Section title={t(isAgent ? 'tools.agentResult' : action === 'skillLoad' || action === 'skill' ? 'tools.instructions' : 'tools.result')} copy={isAgent ? agentResult(output) : output} collapsible={!approval}>
            <ToolText text={isAgent ? agentResult(output) : output} prose={isAgent || action === 'skillLoad' || action === 'skill'} detectJson={!isAgent && action !== 'skillLoad' && action !== 'skill'} />
          </Section>
        )
      ) : (
        !approval && <p className="tool-empty">{t(active ? 'tools.waitingOutput' : 'tools.noResult')}</p>
      ))}
      <OutputNotice call={call} full={full} />
      </>}
    </>
  )

  const details = (
    <div className="tool-call-body">
      {parameters}
      {program && Object.keys(programParameters).length > 0 && <ToolParameters input={programParameters} />}
      {result}
      <Section title={t('tools.rawResult')} copy={output}>
        {output !== undefined ? <ToolText text={output} detectJson /> : <p className="tool-empty">{t(active ? 'tools.waitingOutput' : 'tools.noResult')}</p>}
      </Section>
      <CallRecord call={call} full={full} recordCall={recordCall} recordFull={recordFull} />
    </div>
  )

  return (
    <div className="execution-tool-details tool-details-compact" data-status={status}>
      {(approval || actions) && <div className="tool-details-heading">
        <ToolName name={identity.name || t('session.executionTool')} />
        <span>{t(approval ? 'status.awaitingApproval' : 'session.executionStatus.' + status)}</span>
        {actions}
      </div>}
      {approval && <div className="tool-call-body">{parameters}</div>}
      {approval && result}
      {!approval && recordOnly && <div className="tool-call-body">
        <CallRecord call={call} full={full} recordFull={recordFull} titled={false} />
        <OutputNotice call={call} full={full} />
      </div>}
      {!approval && !recordOnly && (!batch || extraBatchRecord) && (disclosure ? <details className="tool-call-details" data-batch={batch || undefined} onToggle={revealDetails}>
        <summary>
          <span className="tool-call-label">{t('tools.callDetails')}</span>
          <HugeiconsIcon icon={ArrowRight01Icon} size={12} className="tool-disclosure-chevron" aria-hidden="true" />
          {identity.source && <span className="tool-call-source" title={identity.source}>{identity.source}</span>}
        </summary>
        <MotionBody>{details}</MotionBody>
      </details> : details)}
    </div>
  )
}
