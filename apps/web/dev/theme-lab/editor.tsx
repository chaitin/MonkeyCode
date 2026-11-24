import { useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { ClientTheme } from '../../../../packages/protocol/src/client-theme.ts'
import sample from '../../../../packages/contract/vectors/client-theme-v1.json'
import { ColorField } from '../../src/shared/ui/ColorField'
import { initI18n } from '../../src/shared/i18n'
import { keys, roles, themeError, type Role, type Snapshot } from './contract'
import '@monkeyai/ui/styles.css'
import './editor.css'

const example: ClientTheme = { ...sample, schema_version: 1 }
const hot = import.meta.hot
function Editor() {
  const [draft, edit] = useState(example), [mode, setMode] = useState<'light' | 'dark'>('light')
  const [search, filter] = useState(''), [message, notify] = useState('正在连接测试客户端的开发服务…')
  const [connected, connect] = useState(false), [active, setActive] = useState<ClientTheme | null>(null)
  const touched = useRef(false), file = useRef<HTMLInputElement>(null)
  function change(next: ClientTheme) { touched.current = true; edit(next) }
  useEffect(() => {
    if (!hot) { notify('此页仅在开发服务中可用。'); return }
    const state = ({ theme }: Snapshot) => {
      connect(true); setActive(theme)
      if (!touched.current) edit(theme ?? example)
      notify(theme ? '测试服务已载入配色。请切到连接此服务的客户端查看。' : '测试客户端正在使用原主题。')
    }
    const read = () => hot.send('skin-lab:read', {})
    const offline = () => { connect(false); notify('已断开连接，草稿仍可导出。') }
    hot.on('skin-lab:state', state); hot.on('skin-lab:error', notify)
    hot.on('vite:ws:connect', read); hot.on('vite:ws:disconnect', offline); read()
    return () => { hot.off('skin-lab:state', state); hot.off('skin-lab:error', notify); hot.off('vite:ws:connect', read); hot.off('vite:ws:disconnect', offline) }
  }, [])
  const error = themeError(draft), colors = draft[mode], dirty = JSON.stringify(draft) !== JSON.stringify(active)
  function setColor(k: Role, v: string) { change({ ...draft, [mode]: { ...colors, [k]: v } }) }
  async function load(f?: File) {
    if (!f) return
    try {
      if (f.size > 65536) throw new Error('文件不能超过 64 KiB。')
      const value = JSON.parse(await f.text()), issue = themeError(value)
      if (issue) throw new Error(issue)
      change(value); notify('已导入草稿，点击应用才会改变客户端。')
    } catch (e) { notify(e instanceof SyntaxError ? '文件不是有效的 JSON。' : (e as Error).message) }
  }
  function download() {
    if (error) return
    const url = URL.createObjectURL(new Blob([JSON.stringify(draft, null, 2) + '\n'], { type: 'application/json' }))
    const a = document.createElement('a'); a.href = url; a.download = draft.id + '.json'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  const visible = keys.filter(k => (roles[k].description + k).toLowerCase().includes(search.trim().toLowerCase()))
  const title = mode === 'light' ? '浅色' : '深色'
  return <main className="lab-shell"><header className="lab-head"><div><small>开发工具　/　外观</small><h1>客户端主题试色台</h1>
    <p>改好两套色板，再应用到当前开发服务。正式客户端和账号设置不会改变。</p></div><a href="/" target="_blank" rel="noreferrer">打开 Web 测试客户端 ↗</a></header>
    <section className="lab-layout"><aside><h2>当前草稿</h2><label>主题标识<input value={draft.id} onChange={e => change({ ...draft, id: e.target.value })}/></label>
    <label>修订号<input type="number" min="1" max="2147483647" value={draft.revision || ''} onChange={e => change({ ...draft, revision: Number(e.target.value) })}/></label>
    <div className="lab-actions"><button onClick={() => file.current?.click()}>导入 JSON</button><button disabled={!!error} onClick={download}>导出 JSON</button></div>
    <input ref={file} hidden type="file" accept=".json,application/json" onChange={e => { void load(e.target.files?.[0]); e.target.value = '' }}/>
    <hr/><h2>草稿配色示意</h2><div className="lab-sample" style={{ backgroundColor: colors.background, color: colors.foreground, borderColor: colors.border }}>
      <span style={{ color: colors.primary_text }}>链接文字</span><strong style={{ color: colors.chat_prose_color }}>对话正文</strong><span className="lab-bubble" style={{ backgroundColor: colors.user_bubble, color: colors.user_bubble_foreground }}>用户消息气泡</span>
      <span className="lab-palette" aria-label="状态色">{(['success','warning','destructive','info'] as const).map((k,i) => <span key={k} style={{ color: colors[k] }}>{['成功','警告','错误','信息'][i]}</span>)}</span>
      <span className="lab-fill" style={{ backgroundColor: colors.primary, color: colors.primary_foreground }}>主操作</span></div>
    <p>此处仅示意。真实界面请在测试客户端查看，明暗模式由客户端的外观设置决定。</p></aside>
    <article><div className="lab-tools"><div className="lab-tabs" aria-label="编辑哪套色板">{(['light','dark'] as const).map(m => <button key={m} aria-pressed={m === mode} onClick={() => setMode(m)}>{m === 'light' ? '浅色' : '深色'}</button>)}</div>
    <input type="search" aria-label="查找颜色" placeholder="查找用途或字段名" value={search} onChange={e => filter(e.target.value)}/></div>
    <div className="lab-list-title"><h2>{title}颜色角色</h2><small>{visible.length} / {keys.length}</small></div>
    {!visible.length && <p>没有匹配的角色。试试「侧栏」或「primary」。</p>}
    <div className="lab-roles">{visible.map(k => <div className="lab-role" key={k}><div><label htmlFor={'hex-' + k}>{roles[k].description}</label><code>{k}</code></div>
      <ColorField label={'选择' + roles[k].description} value={new RegExp(roles[k].pattern).test(colors[k]) ? colors[k] : example[mode][k]} alpha={new RegExp(roles[k].pattern).test('#00000080')} compact onChange={v => setColor(k,v)}/>
      <input id={'hex-' + k} spellCheck={false} value={colors[k]} maxLength={12} onChange={e => setColor(k,e.target.value)}/></div>)}</div></article></section>
    <footer><div role="status"><b>{connected ? active ? '已启用测试配色' : '未启用测试配色' : '未连接'}</b><p>{error ?? message}</p></div><div className="lab-actions"><button disabled={!connected || !active} onClick={() => hot?.send('skin-lab:set', null)}>恢复原主题</button><button className="lab-apply" disabled={!connected || !!error || !dirty} onClick={() => hot?.send('skin-lab:set', draft)}>应用到测试客户端</button></div></footer>
  </main>
}
void initI18n('zh-CN').then(() => createRoot(document.getElementById('lab')!).render(<Editor />))
