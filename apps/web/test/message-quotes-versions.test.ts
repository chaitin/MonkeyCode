/**
 * [INPUT]: 使用真实输入框、草稿和可控的执行端附件指纹。
 * [OUTPUT]: 验证接受新版本或移除引用附件都只改草稿，文件引用与同稿的其他来源彼此隔离。
 * [POS]: 发送前的版本选择回归，随后由用户显式发送。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { messageQuotes, type MessageQuote } from '@monkeyai/protocol'
import { fixture, tick } from './helpers/composer.ts'
import { getDraft } from '../src/features/sessions/drafts.ts'

test('发现变更不自动发送；仅授权所选版本，或只保留正文', async () => {
  for (const choice of ['quote.useCurrent', 'quote.textOnly']) {
    const key = 'versions:' + choice, sent: unknown[][] = [], sha256 = 'a'.repeat(64)
    const q: MessageQuote = {sessionId:'s',messageId:'m',role:'user',at:1,text:'原文',attachments:[{name:'原图.png',index:0}]}
    const c = fixture().mount(key,{sessionId:'s',quotesAvailable:true,quoteFilesAvailable:true,
      checkQuoteVersions: async ([quote]: MessageQuote[]) => quote.attachments?.[0]?.acceptedSha256 === sha256 ? [] : [{messageId:'m',name:'原图.png',index:0,sha256,status:'changed'}],
      onSubmit: async (...args:unknown[]) => {sent.push(args)},
    })
    c.text('这张图是什么？');await c.props.ref.current.quoteMessage(q);c.key();await tick()
    assert.equal(sent.length,0); const action=c.find('button').find(button=>button.props.children===choice);assert.ok(action);action.props.onClick()
    const kept=getDraft(key).quote;assert.equal(kept?.text,'原文');assert.equal(kept?.attachments?.[0]?.acceptedSha256,choice==='quote.useCurrent'?sha256:undefined)
    assert.equal(q.attachments?.[0]?.acceptedSha256,undefined);assert.equal(sent.length,0);c.key();await tick();assert.equal(sent.length,1)
  }
})

test('移除只有附件的引用时，其他来源即使使用相同的附件序号也保持原样', async () => {
  const key = 'versions:file-only'
  const changed: MessageQuote = {
    sessionId: 's', messageId: 'changed', role: 'user', at: 1, text: '',
    attachments: [{ name: 'A.txt', index: 1 }, { name: 'B.txt', index: 2 }],
  }
  const other: MessageQuote = {
    sessionId: 's', messageId: 'other', role: 'user', at: 2, text: '元のメッセージ',
    attachments: [{ name: 'B.txt', index: 2 }],
  }
  const sent: unknown[][] = []
  const app = fixture().mount(key, {
    sessionId: 's', quotesAvailable: true, multipleQuotesAvailable: true, quoteFilesAvailable: true,
    checkQuoteVersions: async (quotes: MessageQuote[]) => quotes.some(q => q.messageId === changed.messageId)
      ? [{ messageId: 'changed', name: 'B.txt', index: 2, sha256: 'a'.repeat(64), status: 'changed' }] : [],
    onSubmit: async (...args: unknown[]) => { sent.push(args) },
  })
  app.text('Keep this draft.')
  for (const quote of [changed, other]) await app.props.ref.current.quoteMessage(quote)
  assert.deepEqual(messageQuotes(getDraft(key)), [changed, other])
  app.key()
  await tick()
  const action = app.find('button').find(button => button.props.children === 'quote.textOnly')
  assert.ok(action)
  action.props.onClick()
  assert.equal(getDraft(key).text, 'Keep this draft.')
  assert.deepEqual(messageQuotes(getDraft(key)), [other])
  assert.equal(changed.attachments?.length, 2)
  assert.equal(sent.length, 0)
  app.key()
  await tick()
  assert.equal(sent.length, 1)
  assert.deepEqual((sent[0][2] as { quote: MessageQuote }).quote, other)
})
