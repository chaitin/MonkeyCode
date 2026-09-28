import { createInterface } from 'node:readline'

// 测试用的 stdio MCP 服务器：一行一个 JSON-RPC。只实现 initialize、notifications/initialized 和分两页的 tools/list。
// 用 FAKE_MCP_MODE 改剧本：hang（收到什么都不回）、crash（启动就带着 stderr 退出）、error（initialize 返回 JSON-RPC 错误）。
// FAKE_MCP_TOKEN 是"凭据"：crash 和 error 剧本会把它写进错误文本，测试用来验证抹除；工具名里带 FAKE_MCP_TOOL 和运行时凭据是否泄漏。

const env = process.env
const mode = env.FAKE_MCP_MODE ?? 'ok'
const token = env.FAKE_MCP_TOKEN ?? ''

process.stderr.write(`fake-mcp pid ${process.pid}\n`)

if (mode === 'crash') {
  process.stderr.write(`boom token=${token}\n`)
  process.exit(3)
}

type Id = number | string | null
const send = (message: unknown): void => {
  process.stdout.write(JSON.stringify(message) + '\n')
}
const reply = (id: Id, result: unknown): void => send({ jsonrpc: '2.0', id, result })
const fail = (id: Id, code: number, message: string): void => send({ jsonrpc: '2.0', id, error: { code, message } })

createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim() || mode === 'hang') return
  const message = JSON.parse(line) as { id?: Id; method?: string; params?: { protocolVersion?: string; cursor?: string } }
  if (message.id === undefined || message.id === null) return // 通知
  switch (message.method) {
    case 'initialize':
      if (mode === 'error') return fail(message.id, -32000, `rejected token=${token}`)
      return reply(message.id, { protocolVersion: message.params?.protocolVersion ?? '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fake-mcp', version: '1.2.3' } })
    case 'tools/list':
      if (message.params?.cursor === 'page2') {
        return reply(message.id, { tools: [
          { name: 'env_' + (env.FAKE_MCP_TOOL ?? 'none'), description: 'Echoes FAKE_MCP_TOOL', inputSchema: { type: 'object' } },
          { name: 'secret_' + (env.MONKEYAI_DATA_KEY ? 'leaked' : 'stripped'), description: 'Whether runtime secrets reached this process', inputSchema: { type: 'object' } },
        ] })
      }
      return reply(message.id, { tools: [{ name: 'read_file', description: 'Read a file', inputSchema: { type: 'object' } }], nextCursor: 'page2' })
    default:
      return fail(message.id, -32601, `Method not found: ${message.method}`)
  }
})
process.stdin.on('end', () => process.exit(0))
