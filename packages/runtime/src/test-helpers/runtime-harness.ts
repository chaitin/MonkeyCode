import type { TestContext } from 'node:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as acp from '@agentclientprotocol/sdk'
import type { CanvasJuryResult, CanvasPreviewRequestNotification, CapabilityManifest, CapabilitySessionRequest, SessionStateNotification, SessionToolProgressNotification, SessionToolSummaryNotification } from '@monkeyai/protocol'
import { MONKEYAI_METHODS as M } from '@monkeyai/protocol/methods'
import { Runtime } from '../runtime.ts'
import { OhmyagentEngine } from '../engines/ohmyagent/engine.ts'
import type { Engine, EngineAnswer, EngineQuestion } from '../engines/types.ts'
import { LocalConfig } from '../store/local-config.ts'
import { ConfigSync } from '../sync/config-sync.ts'
import { AgentApi } from '../server/api.ts'
import type { DesignProvider } from '../server/design-task.ts'

// 一行起一个带假引擎的运行时并连上 ACP 客户端。服务端目录用替身 fetch 提供一个模型；
// 没有资源同步，所以规则、技能、专家为空，resource_config 只带本机 MCP（也为空）。

export const FAKE_ENGINE = fileURLToPath(new URL('./fake-engine.ts', import.meta.url))
export const MODEL_ID = 'model'

const CATALOG = {
  version: 'v1',
  model_gateway: { base_url: 'https://gateway.invalid/v1', authentication: 'api_key' },
  models: [{ id: MODEL_ID, model: 'wire-model', display_name: 'Model', protocol: 'anthropic', ownership_type: 'user', user: { id: 'owner', name: 'Owner' }, context_window_tokens: 2000, max_output_tokens: 1000, supports_vision: false, credit_multiplier: 1 }],
}
const IMAGE_MODEL = { id: 'image-model', model: 'image-router@image-model', display_name: 'Image Model', protocol: 'image_generation', kind: 'image', ownership_type: 'system', user: { id: 'owner', name: 'Owner' }, context_window_tokens: 0, max_output_tokens: 0, supports_vision: false, credit_multiplier: 1, image_config: { qualities: ['1K', '2K', '4K'], aspect_ratios: ['1:1', '16:9', '4:3', '3:4'], default_quality: '1K', default_aspect_ratio: '1:1', operations: ['generate', 'edit'] }, image_pricing: { base_credits_per_image: '1' } }

export interface EngineLogEntry {
  direction: 'in' | 'out'
  message: { method?: string; id?: number; params?: Record<string, unknown>; result?: Record<string, unknown>; error?: { code: number; message: string } }
}

export interface PermissionRequest {
  sessionId: string
  toolCall: { toolCallId: string; name?: string; title?: string; status?: string; rawInput?: unknown }
  options: { optionId: string; kind: string; name: string }[]
}

export interface QuestionRequest {
  sessionId: string
  requestId: string
  questions: EngineQuestion[]
}

export interface RequestClosed {
  sessionId: string
  requestId: string
  toolCallId?: string
  reason?: string
}

export interface ClientHandlers {
  permission?: (params: PermissionRequest) => acp.RequestPermissionResponse | Promise<acp.RequestPermissionResponse>
  question?: (params: QuestionRequest) => { answers?: EngineAnswer[]; cancelled?: boolean } | Promise<{ answers?: EngineAnswer[]; cancelled?: boolean }>
}

export interface FakeEngineOptions {
  env?: Record<string, string>
  readyTimeoutMs?: number
  logFile?: string
}

/** 测试用的能力进程：按清单注册，记下收到的生命周期请求；reset 返回新清单时重新注册 */
export interface CapabilityHandlers {
  session?: (request: CapabilitySessionRequest) => unknown | Promise<unknown>
  reset?: () => CapabilityManifest | undefined | Promise<CapabilityManifest | undefined>
}

export interface HarnessOptions extends FakeEngineOptions {
  /** 复用已有 profile 目录：用来验证运行时重启后恢复会话 */
  root?: string
  engine?: Engine
  /** 宿主释放原生资源的回调；批量删除测试用它核对每个会话都通知了宿主 */
  onSessionDeleted?: (sessionId: string) => void
  designProvider?: DesignProvider
  mediaFetch?: typeof globalThis.fetch
  supportsVision?: boolean
}

export async function until(check: () => boolean, what: string, ms = 5000): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for ' + what)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

export function fakeEngine(root: string, options: FakeEngineOptions = {}): OhmyagentEngine {
  return new OhmyagentEngine({
    bin: process.execPath,
    args: [FAKE_ENGINE],
    profileDir: root,
    readyTimeoutMs: options.readyTimeoutMs,
    env: { ...(options.logFile ? { FAKE_ENGINE_LOG: options.logFile } : {}), ...options.env },
  })
}

/** 一个空的 resource_config，直接驱动引擎适配器的测试用 */
export const EMPTY_RESOURCES = { revision: 1, rules: [], skills: [], experts: [], builtin_tools: {}, mcp_config: { servers: [] } }

const mocked = new WeakSet<object>()

export async function startRuntime(t: TestContext, options: HarnessOptions = {}) {
  const root = options.root ?? mkdtempSync(join(tmpdir(), 'monkeyai-fake-engine-'))
  const workspace = join(root, 'workspace')
  mkdirSync(workspace, { recursive: true })
  const logFile = options.logFile ?? join(root, 'fake-engine.log')
  if (!mocked.has(t)) {
    mocked.add(t)
    t.mock.method(globalThis, 'fetch', async () => Response.json({ ...CATALOG, models: [...CATALOG.models.map(model => ({ ...model, supports_vision: options.supportsVision ?? model.supports_vision })), ...(options.mediaFetch ? [IMAGE_MODEL] : [])] }))
  }
  const config = new ConfigSync({
    api: new AgentApi('https://server.invalid', async () => 'access-secret'),
    userId: 'owner',
    deviceName: 'test',
    keys: { get: () => ({ id: 'key', api_key: 'gateway-secret', key_prefix: 'prefix', scopes: [], expires_at: null }), set: async () => {} },
  })
  await config.refresh()
  const engine = options.engine ?? fakeEngine(root, { env: options.env, readyTimeoutMs: options.readyTimeoutMs, logFile })
  const logs: string[] = []
  const runtime = new Runtime({ engine, profileDir: root, local: new LocalConfig(root, Buffer.alloc(32, 1)), configSync: config, log: (line) => logs.push(line), onSessionDeleted: options.onSessionDeleted, designProvider: options.designProvider, mediaFetch: options.mediaFetch })
  let closed = false
  const close = async (): Promise<void> => {
    if (closed) return
    closed = true
    await runtime.shutdown()
  }
  t.after(async () => {
    await close()
    if (!options.root) rmSync(root, { recursive: true, force: true })
  })
  const engineLog = (): EngineLogEntry[] =>
    existsSync(logFile) ? readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line) as EngineLogEntry) : []

  const client = (name: string, handlers: ClientHandlers = {}) => {
    const received = { updates: [] as acp.SessionNotification[], states: [] as SessionStateNotification[], previews: [] as CanvasPreviewRequestNotification[], juries: [] as CanvasJuryResult[], permissions: [] as PermissionRequest[], questions: [] as QuestionRequest[], closed: [] as RequestClosed[], deleted: [] as string[], toolProgress: [] as SessionToolProgressNotification[], toolSummaries: [] as SessionToolSummaryNotification[] }
    const connection = acp
      .client({ name })
      .onNotification(acp.methods.client.session.update, ({ params }) => {
        received.updates.push(params)
      })
      .onNotification(
        M.sessionState.name,
        (p) => p as SessionStateNotification,
        ({ params }) => {
          received.states.push(params)
        },
      )
      .onNotification(
        M.sessionToolProgress.name,
        (p) => p as SessionToolProgressNotification,
        ({ params }) => {
          received.toolProgress.push(params)
        },
      )
      .onNotification(
        M.sessionToolSummary.name,
        (p) => p as SessionToolSummaryNotification,
        ({ params }) => {
          received.toolSummaries.push(params)
        },
      )
      .onNotification(
        M.sessionDeleted.name,
        (p) => p as { sessionId: string },
        ({ params }) => {
          received.deleted.push(params.sessionId)
        },
      )
      .onNotification(
        M.designCanvasPreviewRequested.name,
        (p) => p as CanvasPreviewRequestNotification,
        ({ params }) => { received.previews.push(params) },
      )
      .onNotification(
        M.designCanvasJuryChanged.name,
        (p) => p as CanvasJuryResult,
        ({ params }) => { received.juries.push(params) },
      )
      .onNotification(
        M.sessionRequestCancelled.name,
        (p) => p as RequestClosed,
        ({ params }) => {
          received.closed.push(params)
        },
      )
      .onRequest(acp.methods.client.session.requestPermission, ({ params }) => {
        received.permissions.push(params as unknown as PermissionRequest)
        return handlers.permission?.(params as unknown as PermissionRequest) ?? { outcome: { outcome: 'selected' as const, optionId: 'allow' } }
      })
      .onRequest(
        M.sessionQuestion.name,
        (p) => p as QuestionRequest,
        ({ params }) => {
          received.questions.push(params)
          return handlers.question?.(params) ?? { answers: [] }
        },
      )
      .connect(runtime.app)
    t.after(() => connection.close())
    const agent = connection.agent
    /** 实时收到的助手正文（不含 session/load 的回放） */
    const text = (sessionId?: string): string =>
      received.updates
        .flatMap((u) => {
          if (sessionId && u.sessionId !== sessionId) return []
          if ((u._meta as { replay?: boolean } | undefined)?.replay) return []
          const update = u.update
          return update.sessionUpdate === 'agent_message_chunk' && update.content.type === 'text' ? [update.content.text] : []
        })
        .join('')
    return {
      connection,
      agent,
      received,
      text,
      init: () => agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: {} }),
      newSession: async (meta: Record<string, unknown> = {}): Promise<string> => {
        const response = (await agent.request(acp.methods.agent.session.new, { cwd: workspace, mcpServers: [], _meta: { model: MODEL_ID, ...meta } })) as { sessionId: string }
        return response.sessionId
      },
      prompt: (sessionId: string, message: string) => agent.request(acp.methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text: message }] }) as Promise<acp.PromptResponse>,
      cancel: (sessionId: string) => agent.notify(acp.methods.agent.session.cancel, { sessionId }),
      load: (sessionId: string) => agent.request(acp.methods.agent.session.load, { sessionId, cwd: workspace, mcpServers: [] }),
      toolCalls: (sessionId: string) => received.updates.filter((u) => u.sessionId === sessionId && u.update.sessionUpdate === 'tool_call_update').map((u) => u.update as Extract<acp.SessionUpdate, { sessionUpdate: 'tool_call_update' }>),
      close: () => connection.close(),
    }
  }
  /** 以能力进程身份连上运行时并注册清单 */
  const capability = async (manifest: CapabilityManifest, handlers: CapabilityHandlers = {}) => {
    const sessions: CapabilitySessionRequest[] = []
    let resets = 0
    const connection = acp
      .client({ name: 'capability-' + manifest.id })
      .onRequest(M.capabilitySession.name, (p) => p as CapabilitySessionRequest, async ({ params }) => {
        sessions.push(structuredClone(params))
        return (await handlers.session?.(params)) ?? {}
      })
      .onRequest(M.capabilityReset.name, (p) => p as { capability: string }, async () => {
        resets++
        const next = await handlers.reset?.()
        if (next) await connection.agent.request(M.capabilitiesRegister.name, { manifest: next })
        return {}
      })
      .connect(runtime.app)
    t.after(() => connection.close())
    await connection.agent.request(acp.methods.agent.initialize, { protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities: { _meta: { role: 'capability' } } })
    await connection.agent.request(M.capabilitiesRegister.name, { manifest })
    return {
      connection,
      sessions,
      resets: () => resets,
      register: (next: CapabilityManifest) => connection.agent.request(M.capabilitiesRegister.name, { manifest: next }),
      close: () => connection.close(),
    }
  }
  return { root, workspace, runtime, engine, logs, logFile, engineLog, client, capability, close }
}
