import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isMessageQuote, type MessageQuote } from '@monkeyai/protocol'
import { fixture, tick } from './helpers/composer.ts'
import { getDraft } from '../src/features/sessions/drafts.ts'

const files = [{ index: 0, name: '同名.png' }, { index: 1, name: '同名.png' }]
const quote: MessageQuote = { sessionId: 's', messageId: 'original', role: 'user', at: 100, text: '', attachments: files }

test('纯附件可引用，选段不能带附件，不接受路径或重复标识', () => {
  assert.ok(isMessageQuote(quote))
  for (const value of [{ ...quote, attachments: [] }, { ...quote, text: '字', selection: { start: 0, end: 1 } }, { ...quote, attachments: [files[0], files[0]] }, { ...quote, attachments: [{ ...files[0], path: '/tmp/other' }] }]) assert.equal(isMessageQuote(value), false)
})

test('同名文件可独立移除，旧端不丢引用，提交不创建上传附件', async () => {
  const f = fixture(), sent: unknown[][] = []
  let removeFile!: (index: number) => void
  const c = f.mount('quote:files', { sessionId: 's', quotesAvailable: true, quoteFilesAvailable: true,
    quoteControl: (_q: MessageQuote, _remove: () => void, fn: typeof removeFile) => { removeFile = fn; return null },
    onSubmit: async (...args: unknown[]) => { sent.push(args) },
  })
  c.text('读这张图'); await c.props.ref.current.quoteMessage(quote); c.input(); removeFile(0)
  c.props.quoteFilesAvailable = false; assert.equal(c.mainButtons()[0].props.disabled, true)
  assert.deepEqual(getDraft('quote:files').quote?.attachments, [files[1]])
  c.props.quoteFilesAvailable = true; c.key(); await tick()
  assert.deepEqual(sent, [['读这张图', [], { quote: { ...quote, attachments: [files[1]] } }]])
})
