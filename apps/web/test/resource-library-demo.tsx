/**
 * [INPUT]: 依赖共享 Tabs、菜单、开关、弹窗与设置导航目录；资源来自本文件的静态样例。
 * [OUTPUT]: 提供列表和卡片两种资源目录演示，支持分类、搜索、筛选、默认开关、详情与创建。
 * [POS]: 独立设计原型；所有操作只改变组件内存，不调用生产仓库或服务端。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, BookOpen01Icon, Cancel01Icon, FilterHorizontalIcon, GithubIcon, GridViewIcon, InformationCircleIcon, LibraryIcon, McpServerIcon, Menu01Icon, MoreHorizontalIcon, PlusSignIcon, Search01Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@monkeyai/ui/components/dropdown-menu'
import { Input } from '@monkeyai/ui/components/input'
import { InputGroup, InputGroupAddon, InputGroupInput } from '@monkeyai/ui/components/input-group'
import { Switch } from '@monkeyai/ui/components/switch'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@monkeyai/ui/components/tabs'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@monkeyai/ui/components/tooltip'
import { SETTINGS_SECTIONS } from '../src/features/settings/sections'
import '../src/app/styles.css'
import './resource-library-demo.css'

document.documentElement.classList.toggle('dark', new URLSearchParams(location.search).get('theme') === 'dark')

type Kind = 'tools' | 'skills' | 'knowledgeBases'
type Category = 'team' | 'mine' | 'shared'
type Resource = { id: string; kind: Kind; name: string; description: string; owner: string; category: Category; meta: string; tag: string; enabled: boolean; needsAuth?: boolean }
const kinds = { tools: { name: '连接器', icon: McpServerIcon, hint: '连接外部应用与服务，让助理调用它们完成任务。右侧开关决定新对话是否默认启用。' }, skills: { name: '技能', icon: BookOpen01Icon, hint: '为助理添加专门的工作方法。右侧开关决定新对话是否默认启用。' }, knowledgeBases: { name: '知识库', icon: LibraryIcon, hint: '集中保存参考资料，在对话中检索和引用。右侧开关决定新对话是否默认启用。' } }
const categories: Record<Category, string> = { team: '团队', mine: '我创建的', shared: '他人分享' }
const labels: Record<string, string> = { account: '账号', devices: '设备', billing: '积分', appearance: '外观', shortcuts: '快捷键', models: '模型', goals: '目标', experts: '专家', rules: '规则', skills: '技能', knowledgeBases: '知识库', tools: '连接器', browser: '浏览器', updates: '更新', diagnostics: '诊断' }
const initial: Resource[] = [
  { name: '百智 Agent 集合包', description: '联网搜索、智能抠图、图像分析与文档解析。', owner: '陈佳', meta: '89 个工具', tag: '效率', enabled: true },
  { name: '致用', description: '连接长亭内部系统，查询信息与发起协作。', owner: '陈佳', meta: '3 份凭证', tag: '协作', enabled: false },
  { name: 'AnySearch', description: '为助理提供实时、可追溯的网络搜索结果。', owner: '李昌志', meta: '4 个工具', tag: '搜索', enabled: true },
  { name: 'GitHub', description: '检索代码仓库，查看 Issue 与 Pull Request。', owner: '吴权轩', meta: '待授权', tag: '开发', enabled: false, needsAuth: true },
  { name: 'Info', description: '检索长亭内部知识与业务资料。', owner: '陈佳', meta: '1 个工具', tag: '搜索', enabled: false },
  { name: '浏览器工具', description: '打开网页、读取内容并完成浏览器操作。', owner: '吴权轩', meta: '12 个工具', tag: '效率', enabled: false },
].map((item, i) => ({ ...item, id: 'tool-' + i, kind: 'tools', category: 'team' }))
initial.push(...(['mine', 'shared'] as const).flatMap(category => [
  { name: category === 'mine' ? '我的工作区' : '产品研究助手', description: '查找项目资料，汇总团队正在进行的工作。', meta: '8 个工具', tag: '协作' },
  { name: category === 'mine' ? '本地文件' : '设计资料库', description: '让日常使用的文件和参考资料触手可及。', meta: '6 个工具', tag: '效率' },
].map((item, i): Resource => ({ ...item, id: category + i, kind: 'tools', category, owner: category === 'mine' ? '我' : '林夏', enabled: false }))))
initial.push(...(['skills', 'knowledgeBases'] as const).flatMap(kind => (kind === 'skills' ? [
  ['从数据生成出版级图表图片', '将原始数据转为清晰、可分享的图表。', '数据分析'],
  ['代码仓库文档生成与同步', '梳理项目结构，持续维护准确的开发文档。', '开发'],
  ['代码与基础设施安全审计', '检查安全风险，整理可以直接执行的修复建议。', '开发'],
  ['钉钉全产品 Skill', '在对话中完成日历、文档与团队协作。', '协作'],
] : [
  ['百智办公产品文档', '产品使用指南、能力介绍与版本更新。', '产品'],
  ['工程实践手册', '团队共同维护的开发规范与架构决策。', '开发'],
  ['产品研究笔记', '用户访谈、需求洞察与值得保留的发现。', '产品'],
]).map(([name, description, tag], i): Resource => ({ id: kind + i, kind, name, description, tag, owner: i === 2 ? '我' : '吴权轩', category: i === 2 ? 'mine' : 'team', meta: kind === 'skills' ? tag : `${[32, 18, 7][i]} 篇资料`, enabled: i === 0 }))))

function Icon({ icon, size = 18 }: { icon: ComponentProps<typeof HugeiconsIcon>['icon']; size?: number }) { return <HugeiconsIcon icon={icon} size={size} /> }
function Hint({ label, children }: { label: string; children: React.ReactElement }) {
  return <Tooltip><TooltipTrigger render={children} /><TooltipContent>{label}</TooltipContent></Tooltip>
}
function ResourceDemo() {
  const [items, setItems] = useState(initial)
  const [kind, setKind] = useState<Kind>('tools')
  const [category, setCategory] = useState<Category>('team')
  const [layout, setLayout] = useState<'list' | 'grid'>('grid')
  const [search, setSearch] = useState('')
  const [onlyEnabled, setOnlyEnabled] = useState(false)
  const [tag, setTag] = useState('')
  const [details, setDetails] = useState<string | null>(null)
  const [create, setCreate] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [opened, setOpened] = useState(true)
  const current = kinds[kind]
  const catalog = items.filter(item => item.kind === kind)
  const filtered = Boolean(search || onlyEnabled || tag)
  const visible = catalog.filter(item => item.category === category && (!onlyEnabled || item.enabled) && (!tag || item.tag === tag) && [item.name, item.description, item.owner, item.tag].join(' ').toLowerCase().includes(search.trim().toLowerCase()))
  const selected = items.find(item => item.id === details)
  const toggle = (id: string, enabled: boolean) => setItems(previous => previous.map(item => item.id === id ? { ...item, enabled } : item))
  const clear = () => { setSearch(''); setOnlyEnabled(false); setTag('') }
  const switchKind = (value: Kind) => { setKind(value); setCategory('team'); clear() }
  const add = () => {
    if (!name.trim()) return
    setItems(previous => [...previous, { id: 'new-' + Date.now(), kind, name: name.trim(), description: '', owner: '我', category: 'mine', meta: kind === 'knowledgeBases' ? '0 篇资料' : '刚刚创建', tag: '', enabled: false }])
    setCategory('mine'); clear(); setName(''); setCreate(null)
  }
  if (!opened) return <div className="rd-reopen"><Button onClick={() => setOpened(true)}>打开设置</Button></div>
  return <div className="resource-demo">
    <header className="rd-shell-header"><span>设置</span><Button variant="ghost" size="icon-sm" aria-label="关闭设置" onClick={() => setOpened(false)}><Icon icon={Cancel01Icon} /></Button></header>
    <div className="rd-shell-body">
      <nav className="rd-sidebar" aria-label="设置">
        {(['general', 'workspace', 'support'] as const).map(group => <div key={group} className={'rd-nav-group ' + group}>
          {group !== 'support' && <p>{group === 'general' ? '常规' : '助手配置'}</p>}
          {SETTINGS_SECTIONS.filter(section => section.group === group && section.id !== 'storage').map(section => section.id in kinds
            ? <button key={section.id} className="rd-nav-item" aria-current={section.id === kind ? 'page' : undefined} onClick={() => switchKind(section.id as Kind)}><Icon icon={section.icon} /><span>{labels[section.id]}</span></button>
            : <div key={section.id} className="rd-nav-item rd-nav-static"><Icon icon={section.icon} /><span>{labels[section.id]}</span></div>)}
        </div>)}
      </nav>
      <main className="rd-main">
        <header className="rd-heading">
          <div className="rd-title"><h1>{current.name}</h1><Hint label={current.hint}><Button variant="ghost" size="icon-sm" aria-label={current.name + '使用说明'}><Icon icon={InformationCircleIcon} size={16} /></Button></Hint></div>
          <div className="rd-heading-actions">
            <DropdownMenu><DropdownMenuTrigger render={<Button className="rd-create" />}><Icon icon={PlusSignIcon} size={16} />新建{current.name}<Icon icon={ArrowDown01Icon} size={14} /></DropdownMenuTrigger><DropdownMenuContent align="end">
              <DropdownMenuItem onClick={() => { setName(''); setCreate('新建' + current.name) }}>新建{current.name}</DropdownMenuItem>
              {kind === 'tools' && <DropdownMenuItem onClick={() => { setName(''); setCreate('新建本机连接器') }}>新建本机连接器</DropdownMenuItem>}
            </DropdownMenuContent></DropdownMenu>
          </div>
        </header>
        <Tabs value={category} onValueChange={value => { setCategory(value as Category); setTag('') }} className="rd-directory">
          <div className="rd-toolbar">
            <TabsList aria-label="资源分类" className="rd-categories">{(Object.keys(categories) as Category[]).map(value => <TabsTrigger key={value} value={value}>{categories[value]}<span>{catalog.filter(item => item.category === value).length}</span></TabsTrigger>)}</TabsList>
            <div className="rd-controls">
              <InputGroup className="rd-search"><InputGroupAddon><Icon icon={Search01Icon} size={16} /></InputGroupAddon><InputGroupInput aria-label="搜索资源" placeholder={'搜索' + current.name} value={search} onChange={event => setSearch(event.target.value)} />{search && <InputGroupAddon align="inline-end"><Button variant="ghost" size="icon-xs" aria-label="清空搜索" onClick={() => setSearch('')}><Icon icon={Cancel01Icon} size={13} /></Button></InputGroupAddon>}</InputGroup>
              <DropdownMenu><DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" className={onlyEnabled || tag ? 'rd-filter-active' : ''} aria-label="筛选资源" />}><Icon icon={FilterHorizontalIcon} />{(onlyEnabled || tag) && <span className="rd-filter-dot" />}</DropdownMenuTrigger><DropdownMenuContent align="end">
                <DropdownMenuCheckboxItem checked={onlyEnabled} onCheckedChange={setOnlyEnabled}>仅看默认启用</DropdownMenuCheckboxItem><DropdownMenuSeparator />
                <DropdownMenuCheckboxItem checked={!tag} onCheckedChange={() => setTag('')}>全部标签</DropdownMenuCheckboxItem>
                {[...new Set(catalog.filter(item => item.category === category).map(item => item.tag).filter(Boolean))].map(value => <DropdownMenuCheckboxItem key={value} checked={tag === value} onCheckedChange={checked => setTag(checked ? value : '')}>{value}</DropdownMenuCheckboxItem>)}
              </DropdownMenuContent></DropdownMenu>
              <div className="rd-view" role="group" aria-label="目录布局"><Hint label="紧凑列表"><Button variant="ghost" size="icon-sm" aria-label="紧凑列表" aria-pressed={layout === 'list'} onClick={() => setLayout('list')}><Icon icon={Menu01Icon} size={16} /></Button></Hint><Hint label="双列卡片"><Button variant="ghost" size="icon-sm" aria-label="双列卡片" aria-pressed={layout === 'grid'} onClick={() => setLayout('grid')}><Icon icon={GridViewIcon} size={16} /></Button></Hint></div>
            </div>
          </div>
          {(onlyEnabled || tag) && <div className="rd-active-filters">{onlyEnabled && <button onClick={() => setOnlyEnabled(false)}>默认启用<Icon icon={Cancel01Icon} size={12} /></button>}{tag && <button onClick={() => setTag('')}>{tag}<Icon icon={Cancel01Icon} size={12} /></button>}<Button variant="ghost" size="sm" onClick={clear}>清除筛选</Button></div>}
          {(Object.keys(categories) as Category[]).map(value => <TabsContent key={value} value={value} className="rd-panel">
            <div className={'rd-resources rd-' + layout}>
              {visible.map(item => <article key={item.id} className="rd-resource" data-enabled={item.enabled || undefined}>
                <div className={'rd-avatar ' + (item.name === 'GitHub' ? 'rd-github' : '')}><Icon icon={item.name === 'GitHub' ? GithubIcon : kinds[item.kind].icon} size={22} /></div>
                <div className="rd-item-content"><button className="rd-item-name" onClick={() => setDetails(item.id)}>{item.name}</button>{item.description && <p className="rd-description">{item.description}</p>}<div className="rd-meta"><span>{item.owner}</span><i /><span className={item.needsAuth ? 'rd-needs-auth' : ''}>{item.meta}</span>{item.tag && item.tag !== item.meta && <><i /><span>{item.tag}</span></>}</div></div>
                <div className="rd-item-actions"><DropdownMenu><DropdownMenuTrigger render={<Button variant="ghost" size="icon-sm" aria-label={'管理' + item.name} />}><Icon icon={MoreHorizontalIcon} size={17} /></DropdownMenuTrigger><DropdownMenuContent align="end"><DropdownMenuItem onClick={() => setDetails(item.id)}>查看详情</DropdownMenuItem><DropdownMenuItem onClick={() => toggle(item.id, !item.enabled)}>{item.enabled ? '取消默认启用' : '新对话默认启用'}</DropdownMenuItem></DropdownMenuContent></DropdownMenu><Hint label="新对话默认启用"><span className="rd-switch"><Switch aria-label={'新对话默认启用 ' + item.name} checked={item.enabled} onCheckedChange={enabled => toggle(item.id, enabled)} /></span></Hint></div>
              </article>)}
            </div>
            {!visible.length && <div className="rd-empty" role="status"><Icon icon={filtered ? Search01Icon : current.icon} size={28} /><p>{filtered ? '没有匹配的' + current.name : '这里还没有' + current.name}</p>{filtered && <Button variant="outline" size="sm" onClick={clear}>清除筛选</Button>}</div>}
          </TabsContent>)}
        </Tabs>
      </main>
    </div>
    <Dialog open={Boolean(selected)} onOpenChange={open => !open && setDetails(null)}><DialogContent className="rd-modal">{selected && <><DialogHeader><DialogTitle>{selected.name}</DialogTitle><DialogDescription>{selected.description || '暂无描述'}</DialogDescription></DialogHeader><div className="rd-detail-meta"><span>{selected.owner}</span><span>{selected.meta}</span><span>{selected.tag}</span></div><div className="rd-detail-default"><span>新对话默认启用</span><Switch aria-label="详情默认启用" checked={selected.enabled} onCheckedChange={enabled => toggle(selected.id, enabled)} /></div></>}</DialogContent></Dialog>
    <Dialog open={Boolean(create)} onOpenChange={open => !open && setCreate(null)}><DialogContent className="rd-modal"><form onSubmit={event => { event.preventDefault(); add() }}><DialogHeader><DialogTitle>{create}</DialogTitle></DialogHeader><label className="rd-create-field">名称<Input autoFocus placeholder={'为' + current.name + '命名'} value={name} onChange={event => setName(event.target.value)} /></label><DialogFooter><Button variant="ghost" type="button" onClick={() => setCreate(null)}>取消</Button><Button type="submit" disabled={!name.trim()}>创建</Button></DialogFooter></form></DialogContent></Dialog>
  </div>
}
createRoot(document.getElementById('root')!).render(<TooltipProvider delay={300}><ResourceDemo /></TooltipProvider>)
