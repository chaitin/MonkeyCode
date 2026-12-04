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
  const hue = ((hash & 0xffff) / 0x10000) * 360
  const saturation =
    SEED_SATURATION_MIN +
    (((hash >>> 16) & 0xff) / 0xff) * SEED_SATURATION_RANGE
  const lightness =
    SEED_LIGHTNESS_MIN + ((hash >>> 24) / 0xff) * SEED_LIGHTNESS_RANGE
  const amplitude = saturation * Math.min(lightness, 1 - lightness)
  // HSL 转为 sRGB 色号，再使用固定的明暗对比度校正。
  const channels = [0, 8, 4].map((phase) => {
    const position = (phase + hue / 30) % 12
    const channel =
      lightness -
      amplitude * Math.max(-1, Math.min(position - 3, 9 - position, 1))
    return Math.round(channel * 255)
      .toString(16)
      .padStart(2, "0")
  })
  return "#" + channels.join("")
}

// 头像颜色是稳定身份的一部分，固定 v2 校正规则，不跟随主题的文字调色策略。
function expertTextColor(value: string, dark: boolean): string {
  const color = [1, 3, 5].map((start) =>
    parseInt(value.slice(start, start + 2), 16)
  )
  const luminance = (channels: number[]) => {
    const linear = channels.map((channel) => {
      const normalized = channel / 255
      return normalized <= 0.04045
        ? normalized / 12.92
        : ((normalized + 0.055) / 1.055) ** 2.4
    })
    return linear[0]! * 0.2126 + linear[1]! * 0.7152 + linear[2]! * 0.0722
  }
  const background = luminance(dark ? [64, 64, 68] : [232, 234, 238])
  const target = dark ? 255 : 0
  for (let step = 0; step <= 100; step++) {
    const amount = step / 100
    const candidate = color.map((channel) =>
      Math.round(channel + (target - channel) * amount)
    )
    const light = luminance(candidate)
    if (
      (Math.max(light, background) + 0.05) /
        (Math.min(light, background) + 0.05) >=
      4.5
    ) {
      return (
        "#" +
        candidate
          .map((channel) => channel.toString(16).padStart(2, "0"))
          .join("")
      )
    }
  }
  return dark ? "#ffffff" : "#000000"
}

export function expertAvatarColors(id: string) {
  const color = expertColor(id)
  return {
    "--dw-avatar-light": expertTextColor(color, false),
    "--dw-avatar-dark": expertTextColor(color, true),
  }
}
