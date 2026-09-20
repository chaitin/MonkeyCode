import type { BrowserArtifactContent, BrowserOperation, BrowserSessionState } from '@monkeyai/protocol/browser'
import { connect } from '@/services/acp'
export { onBrowserState } from '@/services/acp'

export async function browserState(sessionId: string): Promise<BrowserSessionState> { return (await connect()).request('_monkeyai/session/browser/state', { sessionId }) }
export async function browserOperation(sessionId: string, toolCallId: string): Promise<BrowserOperation | null> { return (await connect()).request('_monkeyai/session/browser/operation', { sessionId, toolCallId }) }
export async function browserArtifact(sessionId: string, artifactId: string): Promise<BrowserArtifactContent> { return (await connect()).request('_monkeyai/session/browser/artifact', { sessionId, artifactId }) }
export async function enableBrowser(sessionId: string, enabled: boolean): Promise<void> { await (await connect()).request('_monkeyai/session/resources/set', { sessionId, change: { kind: 'resource', id: 'mcp/monkeyai_browser', enabled } }) }
export async function reviewBrowserActions(sessionId: string): Promise<void> { await (await connect()).request('session/set_mode', { sessionId, modeId: 'default' }) }
