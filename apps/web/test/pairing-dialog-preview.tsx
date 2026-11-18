/**
 * [INPUT]: 真实配对弹窗、配对面板与生产主题样式。
 * [OUTPUT]: 提供独立的配对弹窗夹具，用固定会话展示等扫码与已扫码两个阶段。
 * [POS]: 配对弹窗布局的浏览器回归入口；不连接账号或运行时。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Button } from '@monkeyai/ui/components/button'
import { PhonePairingDialog } from '@/features/pairing/PhonePairingDialog'
import type { PairingPhase, PairingSession } from '@/features/pairing/types'
import './../src/app/styles.css'
import './../src/app/emboss.css'

const session: PairingSession = {
  pairingId: 'preview',
  qrPayload: 'monkeyai-mobile://pair/scan?v=1&server=https%3A%2F%2Fwork.test&id=preview&secret=preview-secret-value-0123456789abcdef',
  expiresAt: Date.now() + 60_000,
  refreshAt: Date.now() + 30_000,
  ttl: 60_000,
  joined: false,
}

const PHASES: PairingPhase[] = ['creating', 'waiting', 'joined', 'approved', 'done', 'expired', 'error']

function Preview() {
  const [phase, setPhase] = useState<PairingPhase>('waiting')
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
          device="HUAWEI Mate X6 典藏版 (harmonyos)"
          onApprove={async () => {}}
          onClose={() => setOpen(false)}
        />
      )}
    </main>
  )
}

createRoot(document.getElementById('root')!).render(<StrictMode><Preview /></StrictMode>)
