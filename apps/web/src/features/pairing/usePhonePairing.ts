/**
 * [INPUT]: 依赖宿主配对接口、当前账号和二维码链接规范化。
 * [OUTPUT]: 提供 usePhonePairing、reusableSession 与 clearPairingCache。按当前会话接收回执，批准后只等待手机完成或服务端终止。
 * [POS]: 手机配对的前端状态层。打开配对弹窗时启动轮询，关闭时保留同账号未扫码的会话。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { host } from '@/services/host'
import { useAuth } from '@/entities/account/store'
import { presentationPayload } from './pairing-flow'
import type { PairingPhase, PairingSession } from './types'

export type { PairingPhase, PairingSession }

const POLL_MS = 1500

/**
 * 离开页面后保留的未扫码会话。设置页常在会话与设备之间来回切换，
 * 每次都重新取码会白白占用服务端，所以回来时先按同一 TTL 策略判断能否接着用。
 * 缓存记下所属账号：切换账号后旧码不能复用。
 */
let cached: PairingSession | null = null
let cachedOwner = ''

/** 复用判定：同一账号、还没被扫码、也还没到半程换新点。 */
export function reusableSession(owner: string): PairingSession | null {
  return cached && cachedOwner === owner && !cached.joined && Date.now() < cached.refreshAt ? cached : null
}

/** 测试用：清掉跨挂载的缓存，保证每条用例从干净状态开始。 */
export function clearPairingCache() {
  cached = null
  cachedOwner = ''
}

export function usePhonePairing() {
  const pairing = host.pairing
  const owner = useAuth(state => `${state.account?.id ?? ''}|${state.account?.server.url ?? ''}`)
  const [session, setSession] = useState<PairingSession | null>(() => reusableSession(owner))
  const [phase, setPhase] = useState<PairingPhase>(() => reusableSession(owner) ? 'waiting' : 'creating')
  const [device, setDevice] = useState('')
  const [deviceName, setDeviceName] = useState('')
  const activeSession = useRef<PairingSession | null>(null)
  const restart = useRef<() => void>(() => undefined)

  useEffect(() => {
    if (!pairing) {
      setPhase('error')
      return
    }
    let disposed = false
    let settled = false
    let reading = false
    let generation = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    let tick: ReturnType<typeof setInterval> | undefined

    const stop = () => {
      if (timer !== undefined) clearTimeout(timer)
      if (tick !== undefined) clearInterval(tick)
      timer = undefined
      tick = undefined
    }
    const fail = () => {
      if (disposed || settled) return
      settled = true
      stop()
      activeSession.current = null
      cached = null
      setSession(null)
      setDevice('')
      setPhase('error')
    }
    const finish = (live: PairingSession, next: PairingPhase) => {
      if (disposed || settled || activeSession.current !== live) return
      settled = true
      stop()
      cached = null
      setPhase(next)
    }
    const start = async () => {
      if (disposed) return
      setDeviceName('')
      const request = ++generation
      settled = false
      reading = false
      stop()
      const previous = activeSession.current
      activeSession.current = null
      cached = null
      if (previous) {
        // 旧码不再展示，但界面里的状态仍以新会话为准。
        void pairing.cancel(previous.pairingId).catch(() => {})
      }
      // 关窗、换码都先回到取码中，弹窗据此收起等新码。
      setPhase('creating')
      try {
        const next = await pairing.create()
        if (disposed || generation !== request) {
          void pairing.cancel(next.pairingId).catch(() => {})
          return
        }
        const ttl = next.expiresIn * 1000
        const live: PairingSession = {
          pairingId: next.pairingId,
          // 按 PAIRING_FLOW 归一前缀：向导形态用自定义 scheme（老 App 也能扫），
          // App Link 形态用 https。只改前缀，query 原样。
          qrPayload: presentationPayload(next.qrPayload),
          expiresAt: Date.now() + ttl,
          refreshAt: Date.now() + ttl / 2,
          ttl,
          joined: false,
        }
        activeSession.current = live
        cached = live
        cachedOwner = owner
        setSession(live)
        setPhase('waiting')
        tick = setInterval(() => countdown(live), 1000)
        timer = setTimeout(() => { void read(live) }, POLL_MS)
      } catch {
        if (generation !== request) return
        fail()
      }
    }
    const countdown = (live: PairingSession) => {
      if (disposed || settled || activeSession.current !== live) return
      if (Date.now() >= live.expiresAt) {
        // 已扫码的会话按服务端期限结束；没人扫码就静默换一张新码。
        if (live.joined) finish(live, 'expired')
        else void start()
        return
      }
      if (!live.joined && Date.now() >= live.refreshAt) void start()
    }
    const read = async (live: PairingSession) => {
      if (disposed || settled || activeSession.current !== live || reading) return
      reading = true
      try {
        const status = await pairing.status(live.pairingId)
        if (disposed || settled || activeSession.current !== live) return
        if (status.device?.displayName?.trim()) setDeviceName(status.device.displayName.trim())
        if (status.status === 'consumed') {
          finish(live, 'done')
          return
        }
        if (status.status === 'expired' || status.status === 'denied') {
          // 没人扫过的码失效不值得提示，直接换一张；已扫码的会话才按服务端期限结束。
          if (status.status === 'expired' && !live.joined) void start()
          else finish(live, status.status)
          return
        }
        if (status.status === 'joined' || status.status === 'approved') {
          live.joined = true
          if (status.device) setDevice([status.device.displayName, status.device.platform].filter(Boolean).join(' · '))
          const next = status.status
          setPhase(previous => previous === 'approved' ? previous : next)
        }
        const expiresAt = Date.parse(status.expiresAt)
        if (Number.isFinite(expiresAt)) {
          live.expiresAt = expiresAt
          live.refreshAt = Math.min(live.refreshAt, expiresAt - live.ttl / 2)
        }
        countdown(live)
      } catch {
        // 单次网络抖动保留当前界面；服务端期限仍会结束本次配对。
      } finally {
        reading = false
        if (!disposed && !settled && activeSession.current === live) timer = setTimeout(() => { void read(live) }, POLL_MS)
      }
    }
    const adopt = (live: PairingSession) => {
      activeSession.current = live
      settled = false
      reading = false
      cached = null
      setSession(live)
      setPhase('waiting')
      tick = setInterval(() => countdown(live), 1000)
      // 缓存期间手机可能已经扫码，回来先确认一次，免得等满一个轮询间隔；
      // 后续检查由 read 自己排在 finally 里，不再额外挂一个定时器。
      void read(live)
    }

    restart.current = () => {
      setDevice('')
      void start()
    }
    const kept = reusableSession(owner)
    if (kept) adopt(kept)
    else void start()
    return () => {
      disposed = true
      stop()
      restart.current = () => undefined
      const live = activeSession.current
      activeSession.current = null
      if (!live) return
      if (live.joined || settled) {
        // 已扫码或已到终态的会话不再复用；手机上可能还停在这张码上。
        cached = null
        void pairing.cancel(live.pairingId).catch(() => {})
      } else {
        cached = live
        cachedOwner = owner
      }
    }
  }, [pairing, owner])

  const approve = useCallback(async (code: string) => {
    if (!session || !pairing || activeSession.current !== session) return
    await pairing.approve(session.pairingId, code)
    if (activeSession.current === session) setPhase(previous => previous === 'joined' ? 'approved' : previous)
  }, [session, pairing])

  const restartPairing = useCallback(() => restart.current(), [])

  return { session, phase, device, deviceName, approve, restart: restartPairing }
}
