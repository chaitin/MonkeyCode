import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { MessageQuote } from '@monkeyai/protocol'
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
