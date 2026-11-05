/**
 * [INPUT]: 依赖共享主题、状态圆点、按钮、菜单、现有品牌与助理头像，以及会话展示状态类型与本地示例数据。
 * [OUTPUT]: 行尾保留执行中的蓝色圆点，待确认、待回复及未读出错和完成显示文字 badge，悬停时原位换成操作菜单；支持调宽、深浅主题、查看后消除提醒、确认与回复后继续、重试和重置。
 * [POS]: 独立设计 demo；状态只存于 React，不读账号、工作区或真实会话，不替换生产侧栏。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState, type CSSProperties } from 'react'
import { createRoot } from 'react-dom/client'
import { HugeiconsIcon } from '@hugeicons/react'
import { AppleIcon, MoreHorizontalIcon, NoteEditIcon, RefreshIcon } from '@hugeicons/core-free-icons'
import { StatusIndicator } from '@monkeyai/ui/components/status'
import { Button } from '@monkeyai/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import type { DisplayStatus, SidebarStatus } from '../src/features/sessions/session-status'
import logo from '../../../packages/ui/src/assets/logo.png'
import assistant from '../src/features/settings/assets/general-assistant.png'
import '@monkeyai/ui/styles.css'
import './sidebar-status-preview.css'

type Task = { id: string; title: string; status: DisplayStatus | null; seen?: boolean; prompt: string; reply: string }
const isResult = (status: Task['status']): status is 'success' | 'error' => status === 'success' || status === 'error'
const reminderFor = (task: Task): SidebarStatus | null => {
  if (task.status === 'running' || task.status === 'awaitingApproval' || task.status === 'awaitingInput') return task.status
  return isResult(task.status) && !task.seen ? task.status : null
}
const labels: Record<DisplayStatus, string> = {
  running: '执行中', awaitingApproval: '待确认', awaitingInput: '待回复',
  success: '已完成', error: '出错', interrupted: '已中断',
}
const initial: Task[] = [
  { id: 'memory', title: '优化大文档读取的内存占用', status: 'running', prompt: '看看大文档读取为什么这么占内存，帮我优化一下。', reply: '正在检查文件读取与缓存策略，并对比大文档的内存占用。' },
  { id: 'approval', title: '安装数据分析需要的依赖', status: 'awaitingApproval', prompt: '帮我分析这份销售数据，整理成一份报告。', reply: '分析前需要安装项目依赖。是否允许执行这次安装？' },
  { id: 'question', title: '整理本周项目进展周报', status: 'awaitingInput', prompt: '把这周的工作整理成周报。', reply: '这份周报主要给谁看？我会据此调整内容的详略。' },
  { id: 'done', title: '对比 Workbuddy 的内存表现', status: 'success', prompt: '对比两种使用方式的内存表现，给我一份简明建议。', reply: '对比已完成。建议采用分段读取、限制缓存大小，并在空闲时释放临时资源。' },
  { id: 'error', title: '同步远程项目的最新文件', status: 'error', prompt: '同步远程项目的最新文件。', reply: '连接远程设备超时，文件尚未同步。请确认设备已联网，再重试。' },
  { id: 'stopped', title: '生成产品介绍演示文稿', status: 'interrupted', prompt: '为产品介绍准备一份演示文稿。', reply: '本轮执行已中断，已整理的提纲仍然保留。你可以继续完成剩余内容。' },
  { id: 'old', title: '讨论学士帽头像的设计细节', status: 'success', seen: true, prompt: '看看学士帽头像的尺寸是否合适。', reply: '头像尺寸已确认，帽子和耳朵都能完整显示。' },
]

function Preview() {
  const [tasks, setTasks] = useState(initial)
  const [active, setActive] = useState<string | null>('memory')
  const [width, setWidth] = useState(300)
  const [dark, setDark] = useState(new URLSearchParams(location.search).get('theme') === 'dark')
  const [announcement, setAnnouncement] = useState('')
  const current = tasks.find(task => task.id === active)
  useEffect(() => { document.documentElement.classList.toggle('dark', dark) }, [dark])

  const openTask = (task: Task) => {
    setActive(task.id)
    if (isResult(task.status) && !task.seen) {
      setTasks(items => items.map(item => item.id === task.id ? { ...item, seen: true } : item))
      setAnnouncement(`已查看「${task.title}」，侧栏提醒已移除。`)
    } else setAnnouncement('')
  }
  const update = (status: DisplayStatus, reply: string) => {
    setTasks(items => items.map(task => task.id === active ? { ...task, status, reply, seen: isResult(status) } : task))
    setAnnouncement(status === 'running' ? '任务继续执行，侧栏显示「执行中」。' : '状态已更新。当前会话已经打开，不再显示未读提醒。')
  }
  const reset = () => { setTasks(initial); setActive('memory'); setAnnouncement('已恢复全部示例状态。') }

  return <main className="ss-demo">
      <header className="ss-demo-heading">
        <div><p className="ss-eyebrow">MONKEYAI · 交互预览</p><h1>进展和待办，一眼看清。</h1><p>执行中、待确认、待回复，以及未读的完成与出错。</p></div>
        <div className="ss-demo-actions">
          <Button variant="ghost" size="sm" aria-pressed={dark} onClick={() => setDark(!dark)}>{dark ? '切换浅色' : '切换深色'}</Button>
          <Button variant="outline" size="sm" onClick={reset}><HugeiconsIcon icon={RefreshIcon} size={14} />重置演示</Button>
        </div>
      </header>
      <div className="ss-controls">
        <p className="ss-rule">执行中保留圆点，需要留意时显示文字。</p>
        <label className="ss-width-control">侧栏宽度<input aria-label="侧栏宽度" type="range" min="232" max="380" step="4" value={width} onChange={e => setWidth(Number(e.target.value))} /><output>{width}px</output></label>
      </div>
      <div className="ss-workbench" style={{ '--ss-width': `${width}px` } as CSSProperties}>
        <aside className="ss-sidebar" aria-label="示例会话">
          <div className="ss-brand"><img src={logo} alt="" /><div><strong>百智办公</strong><span>我的工作台</span></div></div>
          <button className="ss-new" onClick={() => { setActive(null); setAnnouncement('') }}><HugeiconsIcon icon={NoteEditIcon} size={18} />新建会话</button>
          <p className="ss-group-title">今天</p>
          <nav aria-label="会话列表">
            {tasks.map(task => {
              const status = reminderFor(task)
              return <div className="ss-row" key={task.id} data-task={task.id} data-active={active === task.id || undefined}>
                <button className="ss-open" onClick={() => openTask(task)} aria-current={active === task.id ? 'page' : undefined} aria-label={status ? `${task.title}，${labels[status]}` : task.title} title={task.title}>
                  <img className="ss-avatar" src={assistant} alt="" /><span className="ss-title">{task.title}</span>
                </button>
                {status && <span className={status === 'running' ? 'ss-status group/status maintenance' : 'ss-status'} data-status={status} aria-hidden="true">{status === 'running' ? <StatusIndicator pulse /> : labels[status]}</span>}
                <DropdownMenu modal={false}>
                  <DropdownMenuTrigger render={<button className="ss-more" aria-label={`${task.title}的更多操作`} />}><HugeiconsIcon icon={MoreHorizontalIcon} size={16} /></DropdownMenuTrigger>
                  <DropdownMenuContent side="right" align="start" className="w-44">
                    <DropdownMenuItem onClick={() => openTask(task)}>打开会话</DropdownMenuItem>
                    <DropdownMenuItem onClick={() => { setTasks(items => items.map(item => item.id === task.id ? initial.find(original => original.id === task.id)! : item)); setAnnouncement('已恢复这条示例的初始状态。') }}>恢复这条示例</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            })}
          </nav>
          <div className="ss-sidebar-note">移入会话行显示「⋯」，移开恢复提醒。</div>
          <div className="ss-account"><span>小</span><div><strong>小马</strong><p>个人空间</p></div></div>
        </aside>
        <section className="ss-conversation" aria-label="会话内容">
          <header className="ss-conversation-header"><span>{current?.title ?? '新建会话'}</span><span className="ss-device"><HugeiconsIcon icon={AppleIcon} size={14} />这台电脑</span></header>
          {current ? <div className="ss-message-area" key={current.id}>
            <div className="ss-user-message">{current.prompt}</div>
            <div className="ss-assistant-message"><img src={assistant} alt="通用助理" /><div>
              <p>{current.reply}</p>
              {current.status === 'success' && ['memory', 'done'].includes(current.id) && <ol className="ss-result"><li>分段读取大文档，避免一次性载入全部内容。</li><li>为缓存设置容量上限，优先释放不再使用的数据。</li><li>在相同输入规模下复测峰值与空闲内存。</li></ol>}
              {current.status && <div className="ss-content-status" data-status={current.status}>{labels[current.status]}</div>}
              <div className="ss-response-actions">
                {current.status === 'awaitingApproval' && <><Button size="sm" onClick={() => update('running', '已获得你的确认，正在安装依赖并继续分析。')}>允许一次</Button><Button size="sm" variant="outline" onClick={() => update('interrupted', '已取消这次安装，任务停在当前步骤。')}>拒绝</Button></>}
                {current.status === 'awaitingInput' && <><Button size="sm" variant="outline" onClick={() => update('running', '好的，正在整理一份适合团队同步的简明周报。')}>发给团队</Button><Button size="sm" variant="outline" onClick={() => update('running', '好的，正在按成果、风险和下一步整理管理者摘要。')}>发给负责人</Button></>}
                {current.status === 'error' && <Button size="sm" variant="outline" onClick={() => update('running', '正在重新连接远程设备，并同步最新文件。')}>重试</Button>}
                {current.status === 'interrupted' && <Button size="sm" variant="outline" onClick={() => update('running', '正在从上次保留的进度继续执行。')}>继续任务</Button>}
              </div>
            </div></div>
            {current.status === 'running' && <div className="ss-simulation"><span>预览操作</span><Button size="xs" variant="outline" onClick={() => update('success', '本轮任务已完成，结果已经整理好。')}>模拟执行完成</Button></div>}
          </div> : <div className="ss-empty"><img src={logo} alt="" /><h2>每种状态，都可以试一下。</h2><p>选择左侧会话，体验确认、回复和查看结果。</p></div>}
          <div className="ss-live" role="status" aria-live="polite">{announcement}</div>
          <div className="ss-try"><span>试试看</span><p>打开「已完成」或「出错」，提醒消失；「待确认」和「待回复」保留到你处理完。</p></div>
        </section>
      </div>
      <footer className="ss-demo-footer"><span>示例数据 · 操作仅在本页生效</span><span>执行中保留状态；中断和已读结果不显示提醒</span></footer>
    </main>
}

createRoot(document.getElementById('root')!).render(<Preview />)
