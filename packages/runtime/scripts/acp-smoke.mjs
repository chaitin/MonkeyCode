#!/usr/bin/env node
// 冒烟：起运行时（stdio 模式），用 ACP client 建会话、发一条会让引擎写文件的 prompt，
// 自动批准审批，打印会话更新，最后核对文件和投影。
//   node scripts/acp-smoke.mjs [prompt]
import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable, Writable } from 'node:stream'
import * as acp from '@agentclientprotocol/sdk'

const cwd = mkdtempSync(join(tmpdir(), 'monkeyai-smoke-cwd-'))
const profile = mkdtempSync(join(tmpdir(), 'monkeyai-smoke-profile-'))
// 冒烟同样走配置中心和网关，不从本机引擎导入上游密钥。
for (const name of ['MONKEYAI_SERVER_URL', 'MONKEYAI_USER_ID', 'MONKEYAI_ACCESS_TOKEN']) {
  if (!process.env[name]) throw new Error(`smoke test requires ${name}`)
}
const promptText = process.argv[2] ?? '在当前目录创建 hello.txt，内容是 "hello monkeyai"，然后把它读出来确认。做完用一句话总结。'

const proc = spawn(process.execPath, ['src/index.ts', '--stdio', '--profile-dir', profile], { stdio: ['pipe', 'pipe', 'pipe'] })
proc.stderr.on('data', (d) => process.stderr.write(String(d).split('\n').filter(Boolean).map((l) => `  ${l}`).join('\n') + '\n'))
const stream = acp.ndJsonStream(Writable.toWeb(proc.stdin), Readable.toWeb(proc.stdout))

const t0 = Date.now()
const stamp = () => `+${((Date.now() - t0) / 1000).toFixed(1)}s`
let permissions = 0
const timeout = setTimeout(() => { console.error('TIMEOUT'); proc.kill(); process.exit(1) }, 180_000)

try {
  const result = await acp
    .client({ name: 'smoke' })
    .onRequest(acp.methods.client.session.requestPermission, ({ params }) => {
      permissions++
      console.log(`${stamp()} 🔐 审批: ${params.toolCall.title} → 允许一次`)
      return { outcome: { outcome: 'selected', optionId: 'allow' } }
    })
    .connectWith(stream, async (ctx) => {
      const init = await ctx.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} })
      console.log(`${stamp()} initialize → ${init.agentInfo?.name} ${init.agentInfo?.version}, caps=${JSON.stringify(init.agentCapabilities)}`)
      const config = await ctx.request('_monkeyai/config/sync', {})
      if (!config.models.all.some(m => m.ready)) throw new Error(config.models.status?.error ?? 'No callable server model')
      return ctx.buildSession(cwd).withSession(async (session) => {
        console.log(`${stamp()} session ${session.sessionId} modes=${session.modes?.currentModeId} meta=${JSON.stringify(session.meta)}`)
        console.log(`${stamp()} 💬 ${promptText}`)
        session.prompt(promptText)
        let text = ''
        for (;;) {
          const msg = await session.nextUpdate()
          if (msg.kind === 'stop') {
            console.log(`\n${stamp()} ⏹ stop=${msg.stopReason} usage=${JSON.stringify(msg.response.usage)}`)
            break
          }
          const u = msg.update
          switch (u.sessionUpdate) {
            case 'agent_message_chunk': if (u.content.type === 'text') { text += u.content.text; process.stdout.write(u.content.text) } break
            case 'agent_thought_chunk': break
            case 'tool_call': console.log(`\n${stamp()} 🔧 ${u.title} [${u.kind}] ${u.status}`); break
            case 'tool_call_update': console.log(`${stamp()} ✅ ${u.toolCallId} → ${u.status}${u.rawOutput ? ' | ' + String(u.rawOutput).slice(0, 80).replace(/\n/g, '⏎') : ''}`); break
            case 'usage_update': console.log(`${stamp()} 📊 context ${u.used}/${u.size}`); break
            case 'session_info_update': console.log(`${stamp()} 🏷 title: ${u.title}`); break
            case 'plan': console.log(`${stamp()} 📋 plan: ${u.entries.map((e) => `${e.status}:${e.content}`).join(' | ')}`); break
            default: console.log(`${stamp()} [${u.sessionUpdate}]`)
          }
        }
        // 扩展方法：投影分页
        const page = await ctx.request('_monkeyai/session/messages', { sessionId: session.sessionId, limit: 10 })
        console.log(`${stamp()} 投影: messages=${page.messages.length} toolCalls=${Object.keys(page.toolCalls).length} status=${page.session.status} title=${page.session.title}`)
        const list = await ctx.request(acp.methods.agent.session.list, {})
        console.log(`${stamp()} session/list: ${list.sessions.length} 条`)
        return { text }
      })
    })
  console.log(`\n=== 结果 ===`)
  console.log(`hello.txt 存在: ${existsSync(join(cwd, 'hello.txt'))}${existsSync(join(cwd, 'hello.txt')) ? ' 内容=' + JSON.stringify(readFileSync(join(cwd, 'hello.txt'), 'utf8')) : ''}`)
  console.log(`审批次数: ${permissions}`)
  console.log(`profile 目录: ${readdirSync(join(profile, 'runtime')).join(', ')} | 引擎会话目录: ${existsSync(join(profile, 'runtime/ohmyagent/sessions')) ? readdirSync(join(profile, 'runtime/ohmyagent/sessions')).length + ' 个' : '无'}`)
} catch (err) {
  console.error('ERROR', err)
  process.exitCode = 1
} finally {
  clearTimeout(timeout)
  proc.stdin.end()
  setTimeout(() => proc.kill(), 8000).unref()
}
