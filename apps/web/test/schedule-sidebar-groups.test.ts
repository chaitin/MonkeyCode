import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createSourceLoader } from './helpers/load-source.ts'

test('定时任务单独列出最近可打开的会话，不重复进入时间或项目分组', () => {
  const loader = createSourceLoader({})
  const { useSidebarSessionGroups } = loader.load(loader.source('app/shell/useSidebarSessionGroups.ts'))
  const base = { title: '睡觉提醒', updatedAt: '2026-11-24', cwd: '', status: 'idle' }
  const sessions = [{id:'chat'}, {id:'run', scheduledSession:true}, {id:'project-run', scheduledSession:true, projectId:'p'},
    {id:'old', previousScheduleSession:true, updatedAt:'2026-11-30'}, {id:'old-project', previousScheduleSession:true, projectId:'p'},
    {id:'pin', previousScheduleSession:true, pinned:true}, {id:'archived', previousScheduleSession:true, archivedAt:'2026-11-24'}].map(s=>({...base,...s}))
  function Check() {
    const { groups, tasks } = useSidebarSessionGroups(sessions, [{id:'p',name:'项目',sort:'updated-desc'}])
    const ids = (items: {id:string}[]) => items.map(s=>s.id)
    assert.deepEqual(ids(groups.scheduled), ['run','project-run'])
    assert.deepEqual(ids(groups.time.flatMap((g:{items:typeof sessions})=>g.items)), ['chat'])
    assert.deepEqual(ids(tasks.get('p')), [])
    assert.deepEqual(ids(groups.pinned), ['pin'])
    assert.deepEqual(ids(groups.archived), ['archived'])
    return null
  }
  renderToStaticMarkup(createElement(Check))
})
