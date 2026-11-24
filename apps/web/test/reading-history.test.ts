import { test } from 'node:test'
import assert from 'node:assert/strict'
import { methods } from '@agentclientprotocol/sdk'
import { createSourceLoader } from './helpers/load-source.ts'

const tick = () => new Promise(resolve => setImmediate(resolve))
test('冷读预览不占权威快照，展开步骤只更新指定消息，缓存切回不清空正文', async () => {
  const requests: { params: any; resolve: (value: any) => void }[] = []
  const agent = { request: async (_method: string, params: unknown) => new Promise(resolve => requests.push({ params, resolve })) }
  const loader = createSourceLoader({ '@/services/host': { host: {} }, '@/services/acp': { methods, connect: async () => agent, disconnect() {}, setHandlers() {} } })
  const { useSessions: store } = loader.load(loader.source('features/sessions/store.ts')) as typeof import('../src/features/sessions/store')
  const state = () => store.getState(), view = () => state().views.s
  const msg = { id: 'm', role: 'assistant', endedAt: 1, at: 1, parts: [{ type: 'text', text: '完整答复' }] }
  const page = { session: {id:'s',cwd:'/w',mode:'auto',status:'idle'},messages:[{...msg,deferredSteps:1}],toolCalls:{},olderCursor:'older',newerCursor:null,eventSeq:2 }
  const open = state().open('s'); await tick(); assert.equal(requests[0].params._meta.reading, 'open'); requests[0].resolve({session:{id:'s'},readingPreview:[{role:'assistant',text:'完整'}]}); await tick()
  assert.equal(view().readingPreview?.[0].text, '完整'); assert.equal(view().messages.length,0); assert.equal(view().historySeq,undefined); assert.equal(requests[1].params._meta.reading,'tail'); requests[1].resolve(page); await open
  assert.equal(view().readingPreview,undefined); assert.equal(view().messages[0].deferredSteps,1); assert.equal(requests.length,2)
  const steps = state().readSteps('s','m'); await tick();assert.equal(requests[2].params.messageId,'m');assert.equal(requests[2].params._meta.reading,'steps');requests[2].resolve({...page,messages:[msg],toolCalls:{t:{id:'t',name:'Bash',deferredDetail:true}}});await steps;assert.equal(view().messages[0].deferredSteps,undefined);assert.equal(view().olderCursor,'older')
  const back=state().open('s');await tick();assert.ok(view().messages.length);state().reset();requests[3].resolve(page);await back;assert.deepEqual(state().views,{})
})
