/**
 * [INPUT]: 依赖专家稳定 ID、Hugeicons 的 GraduationCapIcon 和固定的 sRGB 对比度校正。
 * [OUTPUT]: 导出 ExpertAvatarFallback；按 ID 生成固定的明暗配色，调用方只指定尺寸；plain 变体不铺淡彩底，只留同色图形，供与文字同排的标识使用。
 * [POS]: 专家选择、输入框、侧栏和详情共用的无状态兜底，不依赖名称、排序、账号状态或配色记录。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { HugeiconsIcon } from '@hugeicons/react'
import { GraduationCapIcon } from '@hugeicons/core-free-icons'
import { cn } from '@monkeyai/ui/lib/utils'
import type { CSSProperties } from 'react'
import './expert-avatar-fallback.css'

// 无状态配色 v2：固定散列与生成参数，新增专家不改变已有专家的计算结果。
const ID_HASH_OFFSET = 0x811c9dc5
const ID_HASH_PRIME = 0x01000193
const ID_MIX_FIRST = 0x85ebca6b
const ID_MIX_SECOND = 0xc2b2ae35
const SEED_SATURATION_MIN = 0.44
const SEED_SATURATION_RANGE = 0.24
const SEED_LIGHTNESS_MIN = 0.4
const SEED_LIGHTNESS_RANGE = 0.18

function expertColor(id: string): string {
  let hash = ID_HASH_OFFSET
  for (let index = 0; index < id.length; index++) {
    hash = Math.imul(hash ^ id.charCodeAt(index), ID_HASH_PRIME)
  }
  // 打散相似 ID 的后缀，避免相邻编号落到相邻色相。
  hash = Math.imul(hash ^ (hash >>> 16), ID_MIX_FIRST)
  hash = Math.imul(hash ^ (hash >>> 13), ID_MIX_SECOND)
  hash = (hash ^ (hash >>> 16)) >>> 0
  const hue = (hash & 0xffff) / 0x10000 * 360
  const saturation = SEED_SATURATION_MIN + ((hash >>> 16) & 0xff) / 0xff * SEED_SATURATION_RANGE
  const lightness = SEED_LIGHTNESS_MIN + (hash >>> 24) / 0xff * SEED_LIGHTNESS_RANGE
  const amplitude = saturation * Math.min(lightness, 1 - lightness)
  // HSL 转为 sRGB 色号，再使用固定的明暗对比度校正。
  const channels = [0, 8, 4].map(phase => {
    const position = (phase + hue / 30) % 12
    const channel = lightness - amplitude * Math.max(-1, Math.min(position - 3, 9 - position, 1))
    return Math.round(channel * 255).toString(16).padStart(2, '0')
  })
  return '#' + channels.join('')
}

// 头像颜色是稳定身份的一部分，固定 v2 校正规则，不跟随主题的文字调色策略。
function expertTextColor(value: string, dark: boolean): string {
  const color = [1, 3, 5].map(start => parseInt(value.slice(start, start + 2), 16))
  const luminance = (channels: number[]) => {
    const linear = channels.map(channel => {
      const normalized = channel / 255
      return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4
    })
    return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722
  }
  const background = luminance(dark ? [64, 64, 68] : [232, 234, 238])
  const target = dark ? 255 : 0
  for (let step = 0; step <= 100; step++) {
    const amount = step / 100
    const candidate = color.map(channel => Math.round(channel + (target - channel) * amount))
    const light = luminance(candidate)
    if ((Math.max(light, background) + 0.05) / (Math.min(light, background) + 0.05) >= 4.5) {
      return '#' + candidate.map(channel => channel.toString(16).padStart(2, '0')).join('')
    }
  }
  return dark ? '#ffffff' : '#000000'
}

/** plain 用于和文字同排的标识（侧栏、输入框专家按钮）：不铺淡彩底，只留同色图形；列表与设置里的头像位保留底色。 */
export function ExpertAvatarFallback({ id, className, plain }: { id: string; className?: string; plain?: boolean }) {
  const color = expertColor(id)
  const style = {
    '--expert-avatar-light': expertTextColor(color, false),
    '--expert-avatar-dark': expertTextColor(color, true),
  } as CSSProperties
  return <span className={cn('expert-avatar-fallback size-6', className)} style={style} data-plain={plain || undefined} aria-hidden="true">
    <HugeiconsIcon icon={GraduationCapIcon} size={18} strokeWidth={1.5} aria-hidden="true" />
  </span>
}
