/**
 * [INPUT]: 依赖工具投影、展示转换、全文读取和浏览器工具详情。
 * [OUTPUT]: 结果优先的工具详情，正文、命令、名称与参数可复制；审批直接展示输入；内层调用保留完整参数，所属程序详情按需展开，代码模式只拆分程序、输出和错误，原始 JSON 收在可折叠区排错。
 * [POS]: 通用工具详情入口；全文按需读取，浏览器工具交给专用组件。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Button } from '@monkeyai/ui/components/button'
import { ArrowRight01Icon, File01Icon } from '@hugeicons/core-free-icons'
import type { ToolCallView } from './types'
import { BrowserToolDetails } from './BrowserToolDetails'
import { fetchToolOutput } from './output'
import { useServerLabels } from './server-labels'
import { ToolName } from './ToolName'
import { ToolCopyButton as CopyButton } from './ToolCopyButton'
import { agentResult, capabilityName, capabilityResults, capabilityTargets, codeModeResult, describeTool, toolIdentity, displayPath, editReplacements, globFiles, inputRecord, inputText, isWorkspacePath, loadedCapabilities, readFileLines, searchMatches } from './presentation'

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

function Section({ title, copy, children, className = '' }: { title: ReactNode; copy?: string; children: ReactNode; className?: string }) {
  return (
    <section className={'tool-section ' + className}>
      <div className="tool-section-heading">
        <span>{title}</span>
        {copy !== undefined && <CopyButton text={copy} />}
      </div>
      {children}
    </section>
  )
}

/** 未知工具的契约来自服务端，不能靠本机字段白名单删掉 false、数组或嵌套参数。 */
function ToolParameters({ input }: { input: unknown }) {
  const { t } = useTranslation()
  if (input === undefined) return <p className="tool-empty">{t('tools.noParameters')}</p>
  const entries = Object.entries(inputRecord(input))
  return (
    <Section title={t('tools.parameters')} copy={JSON.stringify(input, null, 2)}>
      {entries.length ? <dl className="tool-input-fields select-text">
        {entries.map(([key, value]) => <div key={key}>
          <dt title={key}><code>{key}</code></dt>
          <dd><ToolText text={typeof value === 'string' && value ? value : JSON.stringify(value, null, 2) ?? String(value)} /></dd>
        </div>)}
      </dl> : <ToolText text={JSON.stringify(input, null, 2) ?? String(input)} />}
    </Section>
  )
}

function ToolText({ text, prose = false }: { text: string; prose?: boolean }) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const preview = expanded ? text : text.slice(0, PREVIEW_CHARS).split('\n').slice(0, PREVIEW_LINES).join('\n')
  if (!text) return <p className="tool-empty">{t('tools.emptyContent')}</p>
  return (
    <>
      <pre className={'tool-text select-text' + (prose ? ' tool-prose' : '')}>{preview}</pre>
      {preview.length < text.length && <MoreButton onClick={() => setExpanded(true)} />}
    </>
  )
}

function FileContent({ output }: { output: string }) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const lines = readFileLines(output)
  if (!lines)
    return (
      <Section title={t('tools.fileContent')} copy={output}>
        <ToolText text={output} />
      </Section>
    )
  const shown = expanded ? lines : lines.slice(0, PREVIEW_LINES)
  return (
    <Section title={t('tools.fileContent')} copy={lines.map((line) => line.text).join('\n')}>
      <div className="tool-code-lines select-text" tabIndex={0} aria-label={t('tools.fileContent')}>
        {shown.map((line) => (
          <div className="tool-code-line" key={line.number}>
            <span className="tool-line-number" aria-hidden="true">
              {line.number}
            </span>
            <code>{line.text || '\n'}</code>
          </div>
        ))}
      </div>
      {shown.length < lines.length && <MoreButton onClick={() => setExpanded(true)} />}
    </Section>
  )
}

function SearchOutput({ output, files, cwd }: { output: string; files: boolean; cwd: string }) {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const matches = files ? globFiles(output) : searchMatches(output)
  if (output.trim() === 'No files matched the pattern.' || output.trim() === 'No matches found.') return <p className="tool-empty">{t('tools.noMatches')}</p>
  if (!matches)
    return (
      <Section title={t('tools.results')} copy={output}>
        <ToolText text={output} />
      </Section>
    )
  const shown = expanded ? matches : matches.slice(0, PREVIEW_LINES)
  return (
    <Section title={t(files ? 'tools.fileCount' : 'tools.matchCount', { count: matches.length })} copy={output}>
      <ul className="tool-match-list select-text">
        {shown.map((match, index) => (
          <li key={index} className={'tool-match' + (files ? '' : ' tool-search-match')}>
            <div className="tool-match-location">
              <HugeiconsIcon icon={File01Icon} size={12} aria-hidden="true" />
              <span title={match.path}>{displayPath(match.path, cwd)}</span>
              {'line' in match ? <span className="tool-match-meta">:{match.line}</span> : <span className="tool-match-meta">{t('tools.bytes', { count: match.bytes })}</span>}
            </div>
            {'text' in match && <pre>{match.text}</pre>}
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
    <Section title={t(loading ? 'tools.result' : 'tools.results')} copy={output}>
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
      ) : <p className="tool-empty">{t('tools.noMatches')}</p> : <ToolText text={output} />}
    </Section>
  )
}

/** 截断的输出只在展开的卡片里按需补全，全文留在组件状态里，不写回 store */
function useFullOutput(call: ToolCallView, sessionId?: string) {
  const [full, setFull] = useState<string | null>(null)
  const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle')
  useEffect(() => {
    setFull(null)
    setState('idle')
  }, [call.id, sessionId])
  const load = () => {
    if (!sessionId || state === 'loading') return
    setState('loading')
    fetchToolOutput(sessionId, call.id).then(
      (text) => {
        setFull(text)
        setState('idle')
      },
      () => setState('failed'),
    )
  }
  return { output: full ?? call.output, truncated: Boolean(call.outputTruncated) && full === null, loadable: Boolean(sessionId), state, load }
}

function ParentProgramDetails({ call, cwd, running, sessionId }: { call: ToolCallView; cwd: string; running: boolean; sessionId?: string }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  return <details className="tool-call-details tool-program-details" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><HugeiconsIcon icon={ArrowRight01Icon} size={12} aria-hidden="true" /><span>{t('tools.programDetails')}</span></summary>
    {open && <ToolDetails call={call} cwd={cwd} running={running} sessionId={sessionId} />}
  </details>
}

export function ToolDetails({ call, parentProgram, cwd = '', running = false, approval = false, sessionId, actions }: { call: ToolCallView; parentProgram?: ToolCallView; cwd?: string; running?: boolean; approval?: boolean; sessionId?: string; actions?: ReactNode }) {
  const { t } = useTranslation()
  const full = useFullOutput(call, sessionId)
  const output = full.output
  const input = inputRecord(call.input)
  const labels = useServerLabels()
  const { action } = describeTool(call, cwd, labels)
  // 只拆分程序输出与错误；内层调用来自事件，原始 JSON 仅用于排错。
  const program = action === 'executeCode'
  const programResult = program && output !== undefined ? codeModeResult(output) : null
  const rawResult = program ? (() => {
    if (output === undefined) return ''
    try { return JSON.stringify(JSON.parse(output), null, 2) } catch { return output }
  })() : ''
  const identity = toolIdentity(call.name ?? '', labels)
  const generic = action === 'other'
  const isCommand = action === 'command' || action === 'commandBackground'
  const isAgent = action === 'agent' || action === 'agentBackground'
  const command = inputText(input, 'command')
  const path = inputText(input, 'file_path', 'notebook_path', 'path')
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

  const parentDetails = parentProgram ? <ParentProgramDetails call={parentProgram} cwd={cwd} running={running} sessionId={sessionId} /> : null
  if (!approval && sessionId && call.name?.startsWith('mcp__monkeyai_browser__')) return <><BrowserToolDetails key={sessionId + '/' + call.id} call={call} sessionId={sessionId} />{parentDetails}</>

  const parameters = <>
    <div className="tool-call-identity">
      <code className="tool-full-name select-text" tabIndex={0} title={call.name}>{call.name || t('session.executionTool')}</code>
      {call.name && <CopyButton text={call.name} label={t('tools.copyName')} />}
    </div>
    {!generic && inputText(input, 'description') && <p className="tool-call-description select-text">{inputText(input, 'description')}</p>}
    {generic || call.parentToolCallId ? <ToolParameters input={call.input} /> : <>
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

  return (
    <div className="execution-tool-details tool-details-compact" data-status={status}>
      {(approval || actions) && <div className="tool-details-heading">
        <ToolName name={identity.name || t('session.executionTool')} />
        <span>{t(approval ? 'status.awaitingApproval' : 'session.executionStatus.' + status)}</span>
        {actions}
      </div>}
      {approval && <div className="tool-call-body">{parameters}</div>}
      {program && typeof input.code === 'string' && (
        <Section title={t('tools.program')} copy={input.code}>
          <ToolText text={input.code} />
        </Section>
      )}
      {isCommand && command && (
        <Section title={approval ? t('tools.command') : <code className="tool-full-name select-text" tabIndex={0} title={command} aria-label={t('tools.command')}>{'$ ' + command}</code>} copy={output ? command + '\n\n' + output : command} className={'tool-command-result' + (call.status === 'failed' ? ' tool-error' : '')}>
          {approval && <ToolText text={command} />}
          {output !== undefined ? output ? <ToolText text={output} /> : <p className="tool-empty">{t('session.executionNoOutput')}</p> : !approval && <p className="tool-empty">{t(active ? 'tools.waitingOutput' : 'tools.noResult')}</p>}
        </Section>
      )}
      {action === 'write' && typeof input.content === 'string' && (
        <Section title={t('tools.writeContent')} copy={input.content}>
          <ToolText text={input.content} />
        </Section>
      )}
      {changes.map((change, index) => (
        <section className="tool-change" key={index}>
          <div className="tool-change-heading">
            {t('tools.change', { count: index + 1 })}
            {change.all && <span>{t('tools.replaceAll')}</span>}
          </div>
          <div className="tool-diff">
            <Section title={t('tools.before')} copy={change.before} className="tool-diff-before">
              <ToolText text={change.before} />
            </Section>
            <Section title={t('tools.after')} copy={change.after} className="tool-diff-after">
              <ToolText text={change.after} />
            </Section>
          </div>
        </section>
      ))}
      {action === 'patch' && typeof input.patch === 'string' && (
        <Section title={t('tools.patch')} copy={input.patch}>
          <ToolText text={input.patch} />
        </Section>
      )}
      {action === 'editNotebook' && typeof input.new_source === 'string' && (
        <Section title={t('tools.writeContent')} copy={input.new_source}>
          <ToolText text={input.new_source} />
        </Section>
      )}
      {!(isCommand && command) && (program ? (
        programResult ? (
          <>
            {programResult.output && <Section title={t('tools.result')} copy={programResult.output}><ToolText text={programResult.output} /></Section>}
            {programResult.error && <Section title={t('tools.error')} copy={programResult.error} className="tool-error"><ToolText text={programResult.error} /></Section>}
            {!programResult.output && !programResult.error && <p className="tool-empty">{t('session.executionNoOutput')}</p>}
          </>
        ) : output !== undefined ? (
          !output ? <p className="tool-empty">{t('session.executionNoOutput')}</p> : (
            <Section title={t('tools.rawResult')} copy={output} className={call.status === 'failed' ? 'tool-error' : ''}>
              <ToolText text={output} />
            </Section>
          )
        ) : (
          !approval && <p className="tool-empty">{t(active ? 'tools.waitingOutput' : 'tools.noResult')}</p>
        )
      ) : output !== undefined ? (
        !output ? (
          <p className="tool-empty">{t('session.executionNoOutput')}</p>
        ) : call.status === 'failed' ? (
          <Section title={t('tools.error')} copy={output} className="tool-error">
            <ToolText text={output} />
          </Section>
        ) : action === 'read' ? (
          <FileContent output={output} />
        ) : search ? (
          <SearchOutput output={output} files={action === 'glob'} cwd={cwd} />
        ) : action === 'capabilitySearch' || action === 'toolSearch' || action === 'skillSearch' || action === 'toolLoad' ? (
          <CapabilityOutput output={output} loading={action === 'toolLoad'} />
        ) : (
          <Section title={t(isAgent ? 'tools.agentResult' : action === 'skillLoad' || action === 'skill' ? 'tools.instructions' : 'tools.result')} copy={isAgent ? agentResult(output) : output}>
            <ToolText text={isAgent ? agentResult(output) : output} prose={isAgent || action === 'skillLoad' || action === 'skill'} />
          </Section>
        )
      ) : (
        !approval && <p className="tool-empty">{t(active ? 'tools.waitingOutput' : 'tools.noResult')}</p>
      ))}
      {full.truncated && (
        <p className="tool-truncated" role="status">
          <span>{t('tools.outputTruncated', { count: call.outputLength ?? 0 })}</span>
          {full.loadable && (
            <Button type="button" variant="link" size="xs" className="tool-show-more" disabled={full.state === 'loading'} onClick={full.load}>
              {t('tools.loadFullOutput')}
            </Button>
          )}
          {full.state === 'failed' && <span className="text-destructive">{t('tools.loadFullOutputFailed')}</span>}
        </p>
      )}
      {program && rawResult && (
        <details className="tool-call-details">
          <summary>
            <HugeiconsIcon icon={ArrowRight01Icon} size={12} aria-hidden="true" />
            <span>{t('tools.rawResult')}</span>
          </summary>
          <div className="tool-call-body"><pre className="tool-text select-text">{rawResult}</pre></div>
        </details>
      )}
      {!approval && <details className="tool-call-details">
        <summary>
          <HugeiconsIcon icon={ArrowRight01Icon} size={12} aria-hidden="true" />
          <span>{t('tools.callDetails')}</span>
          {identity.source && <span className="tool-call-source" title={identity.source}>{identity.source}</span>}
        </summary>
        <div className="tool-call-body">{parameters}{program && <ToolParameters input={call.input} />}</div>
      </details>}
      {parentDetails}
    </div>
  )
}
