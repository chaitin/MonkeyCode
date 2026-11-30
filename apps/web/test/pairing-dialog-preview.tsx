/**
 * [INPUT]: 使用真实配对弹窗、随包十语词表与内存设备目录。
 * [OUTPUT]: 按 URL 查询参数 phase 展示各阶段，按锚点切换语言。测试码 WXYZ-6789 可进入等待手机确认的状态。
 * [POS]: 配对弹窗布局的浏览器回归入口；不连接账号或运行时。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button } from '@monkeyai/ui/components/button'
import { createBrowserHost, isDesktopLocale } from '@monkeyai/host-bridge'
import type { RemoteServiceStatus } from '@monkeyai/protocol'
import type { PairingPhase, PairingSession } from '@/features/pairing/types'
import '../src/app/legacy'
import './../src/app/styles.css'
import './../src/app/emboss.css'

const base = createBrowserHost()
const identity = { machineId: 'desktop', serverId: 'preview', userId: 'reader' }
const local = (enabled: boolean): RemoteServiceStatus => ({
  phase: enabled ? 'online' : 'disabled', supported: true,
  device: { identity, enabled, publicKey: 'preview', pendingRevoke: false, generation: 1, registrationVersion: 1, grantVersion: 1 },
})
let enabled = false
window.monkeyai = { ...base, kind: 'electron', remoteAccess: {
  status: async () => local(enabled),
  setEnabled: async value => { enabled = value; return local(value) },
  onChanged: () => () => {},
}, devices: { ...base.devices, list: async () => ({ supported: true, devices: [{
  target: { ...identity, machineId: 'other', transport: 'relay', name: 'Studio' }, platform: 'linux', arch: 'arm64',
  deploymentMode: 'desktop_managed', status: 'online', accessState: 'enabled', executionSupported: true, compatible: true,
}] }) } }
const { useAuth } = await import('@/entities/account/store')
useAuth.setState({ status: 'authenticated', account: { id: 'reader', lastUsedAt: '', user: { id: 'reader', name: 'Studio' }, server: { kind: 'private', url: 'https://preview.invalid' } } })
const { initI18n, setLocale } = await import('@/shared/i18n')
const language = () => { const value = location.hash.slice(1); return isDesktopLocale(value) ? value : 'zh-CN' }
await initI18n(language())
window.addEventListener('hashchange', () => { void setLocale(language()) })
const { PhonePairingDialog } = await import('@/features/pairing/PhonePairingDialog')

const session: PairingSession = {
  pairingId: 'preview',
  qrPayload: 'monkeyai-mobile://pair/scan?v=1&server=https%3A%2F%2Fwork.test&id=preview&secret=preview-secret-value-0123456789abcdef',
  expiresAt: Date.now() + 60_000,
  refreshAt: Date.now() + 30_000,
  ttl: 60_000,
  joined: false,
}

const PHASES: PairingPhase[] = ['creating', 'waiting', 'joined', 'approved', 'done', 'expired', 'denied', 'error']
const initial = PHASES.find(value => value === new URLSearchParams(location.search).get('phase')) ?? 'waiting'

function Preview() {
  const [phase, setPhase] = useState<PairingPhase>(initial)
  const [open, setOpen] = useState(true)
  return (
    <main className="flex min-h-svh flex-wrap items-start gap-2 bg-background p-6">
      {PHASES.map(value => (
        <Button key={value} variant="outline" size="sm" onClick={() => { setPhase(value); setOpen(true) }}>{value}</Button>
      ))}
      {open && (
        <PhonePairingDialog
          phase={phase}
          session={phase === 'creating' || phase === 'error' ? null : session}
          device="Studio 7 · مختبر · HarmonyOS"
          deviceName="Studio 7 · مختبر"
          onApprove={async code => {
            if (code !== 'WXYZ-6789') throw new Error('invalid_user_code')
            setPhase('approved')
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<StrictMode><Preview /></StrictMode>)
