/**
 * [INPUT]: 依赖配对弹窗开关、usePhonePairing 与共享配对弹窗。
 * [OUTPUT]: 挂在 AppShell 的配对弹窗宿主；打开时取码并轮询，关闭即卸载并保留未扫码的缓存。
 * [POS]: features/pairing 的常驻宿主；菜单、侧栏按钮都只调 show()，宿主不受这些入口卸载影响。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { usePairingDialog } from './pairing-dialog'
import { PhonePairingDialog } from './PhonePairingDialog'
import { usePhonePairing } from './usePhonePairing'
import { useAuth } from '@/entities/account/store'

export function PhonePairingHost() {
  const open = usePairingDialog(state => state.open)
  const close = usePairingDialog(state => state.close)
  const owner = useAuth(s => JSON.stringify([s.account?.server.url, s.account?.id]))
  return open ? <PhonePairingSession key={owner} onClose={close} /> : null
}

/**
 * 会话只在弹窗打开期间存在：关掉弹窗就卸载、停止轮询，
 * 未扫码的码交给 usePhonePairing 的缓存在下次打开时复用。
 */
function PhonePairingSession({ onClose }: { onClose(): void }) {
  const { session, phase, device, deviceName, approve } = usePhonePairing()
  return <PhonePairingDialog phase={phase} session={session} device={device} deviceName={deviceName} onApprove={approve} onClose={onClose} />
}
