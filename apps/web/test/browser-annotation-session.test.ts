/**
 * [INPUT]: 真实 Composer 的命令入口与批注协议。
 * [OUTPUT]: 验证显式发送门禁、失败草稿、范围删除及点击点校验。
 * [POS]: 持续批注的聊天边界回归，不调用模型。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './helpers/composer.ts'
import { getDraft } from '../src/features/sessions/drafts.ts'
import { isBrowserAnnotation, type BrowserAnnotation } from '../../../packages/protocol/src/browser-annotations.ts'
const annotation: BrowserAnnotation = { version: 1, id: 'capture-1', url: 'https://example.com/', title: '页面', capturedAt: 1, width: 100, height: 100, items: [{ id: 'note-1', number: 1, text: '修改点击位置', rect: { x: .1, y: .1, width: .8, height: .8 }, point: { x: .72, y: .63 } }] }
test('点击点有界且不影响已有无点击点的批注', () => {
  assert.equal(isBrowserAnnotation(annotation),true)
  for (const point of [{ x: NaN, y: .5 },{ x: -.1, y: .5 },{ x: .5, y: 1.1 }]) assert.equal(isBrowserAnnotation({ ...annotation, items: [{ ...annotation.items[0], point }] }),false)
})
test('保存和范围删除不调用发送，不删除其他草稿附件或正文', () => {
  const f=fixture(), app=f.mount('annotation-session',{ annotationsAvailable:true, onSubmit:async()=>{throw new Error('不得发送')} })
  app.input()
  const handle=()=>{app.input();return app.props.ref.current}
  handle().insertMessage('保留正文',[{name:'文档.txt',uri:'file:///document.txt'}])
  assert.equal(handle().insertAnnotation({name:'批注.png',uri:'file:///marked.png',browserAnnotation:annotation}),true)
  assert.equal(handle().removeAnnotations(['capture-1']),true)
  const draft=getDraft('annotation-session')
  assert.equal(draft.text,'保留正文')
  assert.deepEqual(draft.files.map(file=>file.name),['文档.txt'])
})
test('只允许显式发送当前草稿中的批注，发送失败保留固定版本并可重试', async() => {
  let fail=true, calls=0
  const f=fixture(), app=f.mount('annotation-send',{ annotationsAvailable:true,onSubmit:async()=>{calls++;if(fail)throw new Error('发送失败')} })
  const handle=()=>{app.input();return app.props.ref.current}
  assert.equal(handle().insertAnnotation({name:'批注.png',uri:'file:///marked.png',browserAnnotation:annotation}),true)
  assert.equal(calls,0)
  assert.equal(await handle().sendAnnotations(['other-capture']),false)
  assert.equal(calls,0)
  assert.equal(await handle().sendAnnotations(['capture-1']),false)
  assert.deepEqual(getDraft('annotation-send').files[0].browserAnnotation,annotation)
  fail=false
  assert.equal(await handle().sendAnnotations(['capture-1']),true)
  assert.equal(calls,2)
  assert.equal(getDraft('annotation-send').files.length,0)
})
