/**
 * [INPUT]: 依赖会话与项目 store、会话分组规则、路由导航与搜索弹窗开关。
 * [OUTPUT]: 提供 SearchDialog：按名字和路径搜会话与项目，↑↓ 选、回车打开，Esc 关闭。
 * [POS]: 侧栏放大镜和 ⌘K 共用的搜索弹窗，挂在 AppShell；只负责找和打开，不动侧栏的展开与筛选状态。
 * 搜索比较统一为 NFC 小写，命中高亮使用原文的字素边界。
 * 无关键词时单独说明最近会话为空，输入关键词后说明项目与会话均未匹配。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate } from 'react-router'
import { HugeiconsIcon } from '@hugeicons/react'
import { AiBeautifyIcon, Alert02Icon, BubbleChatIcon, FolderOpenIcon, Search01Icon } from '@hugeicons/core-free-icons'
import type { Project } from '@monkeyai/protocol'
import { Dialog, DialogContent, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Kbd } from '@monkeyai/ui/components/kbd'
import { useProjects } from '@/features/projects/store'
import { byRecent, isArchived, sessionLabel, timeGroupOf, type TimeGroupKey } from '@/features/sessions/session-groups'
import { useSessions, type SessionSummary } from '@/features/sessions/store'
import { useSearchDialog } from './search-dialog'
import './search-dialog.css'

/** 一次最多列这么多会话：再多也看不过来，继续输入缩小范围更快 */
const LIMIT = 50
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
const searchText = (value: string) => value.normalize('NFC').toLowerCase()

type Option = { kind: 'project'; project: Project } | { kind: 'session'; session: SessionSummary }

export function SearchDialog() {
  const { t } = useTranslation()
  const open = useSearchDialog((s) => s.open)
  const setOpen = useSearchDialog((s) => s.setOpen)
  const input = useRef<HTMLInputElement>(null)
  // 关上之后弹窗内容整个卸载，下次打开就是空的搜索框
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent showCloseButton={false} initialFocus={input} className="search-dialog">
        <DialogTitle className="sr-only">{t('search.title')}</DialogTitle>
        <SearchPanel input={input} onClose={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  )
}

function SearchPanel({ input, onClose }: { input: RefObject<HTMLInputElement | null>; onClose: () => void }) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const location = useLocation()
  const sessions = useSessions((s) => s.sessions)
  const projects = useProjects((s) => s.projects)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const listId = useId()
  const list = useRef<HTMLDivElement>(null)
  const q = searchText(query.trim())
  const results = useMemo(() => search(sessions, projects, q, t('nav.newSession')), [sessions, projects, q, t])
  const projectNames = useMemo(() => new Map(projects.map((project) => [project.id, project.name])), [projects])
  const groupLabel: Record<TimeGroupKey, string> = { today: t('nav.today'), yesterday: t('nav.yesterday'), week: t('nav.week'), older: t('nav.older') }
  // 先项目、再按时间段的会话；方向键在拍平的 options 里走，顺序只在这里定
  const sections: { key: string; label: string; options: Option[] }[] = [
    ...(results.projects.length ? [{ key: 'projects', label: t('search.projects'), options: results.projects.map((project): Option => ({ kind: 'project', project })) }] : []),
    ...results.groups.map((group) => ({ key: group.key, label: groupLabel[group.key], options: group.items.map((session): Option => ({ kind: 'session', session })) })),
  ]
  const options = sections.flatMap((section) => section.options)
  // 会话在弹窗开着时也会增删，选中的位置跟着收进范围里
  const current = Math.min(active, options.length - 1)
  const optionId = (index: number) => `${listId}-${index}`
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }) }, [current, q])

  const choose = (option: Option) => {
    const to = option.kind === 'project' ? `/projects/${option.project.id}` : `/sessions/${option.session.id}`
    onClose()
    void navigate(to, { flushSync: true, replace: location.pathname === to && !location.search && !location.hash, state: option.kind === 'session' ? { reopenTaskTab: option.session.id } : null })
  }
  const row = (option: Option) => {
    const at = options.indexOf(option)
    const common = {
      id: optionId(at),
      role: 'option',
      'aria-selected': at === current,
      tabIndex: -1,
      className: 'search-dialog-option',
      onMouseMove: () => { if (at !== current) setActive(at) },
      onClick: () => choose(option),
    } as const
    if (option.kind === 'project') {
      const { project } = option
      return (
        <button type="button" key={'p:' + project.id} {...common} title={project.cwd}>
          <HugeiconsIcon icon={project.missing ? Alert02Icon : FolderOpenIcon} size={15} strokeWidth={1.5} />
          <span className="search-dialog-title" dir="auto"><Highlight text={project.name} query={q} /></span>
          <span className="search-dialog-meta" dir="ltr"><Highlight text={project.cwd} query={q} /></span>
        </button>
      )
    }
    const { session } = option
    const label = sessionLabel(session, t('nav.newSession'))
    // 标题没命中、是路径命中的，把目录名摆出来，不然看不出为什么搜到它
    const meta = (session.projectId && projectNames.get(session.projectId)) || (q && !searchText(label).includes(q) ? folderName(session.cwd) : '')
    const archived = isArchived(session)
    return (
      <button type="button" key={'s:' + session.id} {...common} title={session.cwd} data-archived={archived || undefined}>
        <HugeiconsIcon icon={session.design ? AiBeautifyIcon : BubbleChatIcon} size={15} strokeWidth={1.6} />
        <span className="search-dialog-title" dir="auto"><Highlight text={label} query={q} /></span>
        {meta && <span className="search-dialog-meta" dir="auto"><Highlight text={meta} query={q} /></span>}
        {archived && <span className="search-dialog-tag">{t('search.archived')}</span>}
      </button>
    )
  }

  return (
    <>
      <div className="search-dialog-field">
        <HugeiconsIcon icon={Search01Icon} size={17} />
        <input
          ref={input}
          dir="auto"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={current >= 0 ? optionId(current) : undefined}
          aria-label={t('search.title')}
          placeholder={t('search.title')}
          value={query}
          onChange={(event) => { setQuery(event.target.value); setActive(0) }}
          onKeyDown={(event) => {
            // 输入法候选窗口开着时方向键和回车属于候选窗口
            if (event.nativeEvent.isComposing || event.keyCode === 229) return
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              if (options.length) setActive((current + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length)
            } else if (event.key === 'Enter' && options[current]) {
              event.preventDefault()
              choose(options[current])
            }
          }}
        />
      </div>
      {/* 按下选项时焦点留在输入框里，方向键和继续输入都不断 */}
      <div id={listId} ref={list} role="listbox" aria-label={t('search.title')} className="search-dialog-list" onMouseDown={(event) => event.preventDefault()}>
        {sections.map((section) => (
          <div key={section.key} role="group" aria-label={section.label}>
            <div className="search-dialog-heading" aria-hidden="true">{section.label}</div>
            {section.options.map(row)}
          </div>
        ))}
        {options.length === 0 && <p className="search-dialog-empty">{t(q ? 'search.noMatch' : 'search.noRecent')}</p>}
        {results.more > 0 && <p className="search-dialog-more">{t('search.more', { count: results.more })}</p>}
      </div>
      <div className="search-dialog-footer" aria-hidden="true">
        <span><Kbd>↑</Kbd><Kbd>↓</Kbd>{t('search.move')}</span>
        <span><Kbd>↵</Kbd>{t('search.open')}</span>
        <span><Kbd>esc</Kbd>{t('search.close')}</span>
      </div>
    </>
  )
}

/**
 * 没输入时列最近的会话（归档的不列）；输入后按名字和路径找会话和项目，归档的也找。会话按最近活动排、分成和侧栏
 * 一样的时间段；子代理的子会话不进侧栏，这里也不列。默认工作区的路径是应用自己建的目录，不拿来匹配。
 */
function search(sessions: SessionSummary[], projects: Project[], q: string, fallback: string, now = Date.now()) {
  const hit = (text: string) => searchText(text).includes(q)
  const found = sessions
    .filter((s) => !s.parent && (q ? hit(sessionLabel(s, fallback)) || (!s.isDefaultWorkspace && hit(s.cwd)) : !isArchived(s)))
    .sort(byRecent)
  const groups: { key: TimeGroupKey; items: SessionSummary[] }[] = []
  for (const session of found.slice(0, LIMIT)) {
    const key = timeGroupOf(session, now)
    const last = groups.at(-1)
    if (last?.key === key) last.items.push(session)
    else groups.push({ key, items: [session] })
  }
  return {
    projects: q ? projects.filter((project) => hit(project.name) || hit(project.cwd)) : [],
    groups,
    more: Math.max(0, found.length - LIMIT),
  }
}

const folderName = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? cwd

/** 规范化会改变长度。用字素边界把命中位置映回标题或路径，保留磁盘上的原始拼写。 */
function Highlight({ text, query }: { text: string; query: string }) {
  const at = query ? searchText(text).indexOf(query) : -1
  if (at < 0) return text
  let start = at
  let end = at + query.length
  if (/[^\p{ASCII}]/u.test(text)) {
    let offset = 0
    for (const { index, segment } of graphemes.segment(text)) {
      const next = offset + searchText(segment).length
      if (offset <= at && at < next) start = index
      if (next >= at + query.length) {
        end = index + segment.length
        break
      }
      offset = next
    }
  }
  return <>{text.slice(0, start)}<mark>{text.slice(start, end)}</mark>{text.slice(end)}</>
}
