/**
 * [INPUT]: 依赖界面偏好里的 hideIdentity 与 Zustand。
 * [OUTPUT]: 导出 maskName / maskEmail 打码规则、临时打码的 holdIdentityMask 与 useIdentityMask 计数、合并两者的 useIdentityMasked。
 * [POS]: 账号身份信息的遮蔽开关：用户在侧栏账号菜单勾的偏好是长期的，反馈截图前的持有是临时的，任一生效就打码。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { create } from 'zustand'
import { usePrefs } from '@/shared/prefs/store'

/** 临时打码的持有计数：截图这类"抓一下就放开"的场景用，大于 0 时不看偏好一律打码 */
export const useIdentityMask = create<{ holds: number }>(() => ({ holds: 0 }))

/** 临时打码；返回的函数放开，重复调用只算一次 */
export function holdIdentityMask(): () => void {
  useIdentityMask.setState(s => ({ holds: s.holds + 1 }))
  let held = true
  return () => {
    if (!held) return
    held = false
    useIdentityMask.setState(s => ({ holds: Math.max(0, s.holds - 1) }))
  }
}

/** 现在该不该把名字和邮箱打码：偏好勾了，或者有人正临时持有 */
export function useIdentityMasked(): boolean {
  const preferred = usePrefs(s => s.hideIdentity)
  const held = useIdentityMask(s => s.holds > 0)
  return preferred || held
}

/** 名字留第一个字，后面三个星：李*** / y***；空名字就全是星 */
export function maskName(name: string): string {
  const first = Array.from(name.trim())[0]
  return first ? first + '***' : '***'
}

/** 邮箱留用户名第一个字和域名：y***@chaitin.com；不像邮箱的字符串按名字的规则打 */
export function maskEmail(email: string): string {
  const at = email.indexOf('@')
  if (at <= 0) return maskName(email)
  return maskName(email.slice(0, at)) + email.slice(at)
}
