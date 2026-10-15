/**
 * [INPUT]: 依赖平台签名凭据环境变量、matrix 的强制未签名开关与 GITHUB_OUTPUT。
 * [OUTPUT]: 提供 resolveSigningMode 与命令入口：凭据缺失时把该平台降级为未签名并说明原因。
 * [POS]: desktop 发行工作流的签名模式判定；只决定是否跳过签名与公证，不改变版本、来源与更新地址门禁。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { appendFileSync } from 'node:fs'
import { isMain } from './is-main.mjs'

// 各平台完成发行签名所需的凭据；缺任意一项即降级，避免配置漏一半时出包到签名阶段才炸。
export const REQUIRED_CREDENTIALS = {
  mac: ['CSC_LINK'],
  win: ['WIN_SIGN_SERVER', 'WIN_SIGN_TOKEN'],
}

/** 返回本轮是否降级为未签名及原因；forced 为 matrix 上显式写的 unsigned */
export function resolveSigningMode({ platform, forced = false, environment = process.env }) {
  if (forced) return { unsigned: true, reason: 'matrix 显式指定未签名' }
  const missing = (REQUIRED_CREDENTIALS[platform] ?? []).filter(key => !environment[key]?.trim())
  if (missing.length) return { unsigned: true, reason: `未配置 ${missing.join(' 与 ')}` }
  return { unsigned: false, reason: '签名配置就绪' }
}

if (isMain(import.meta.url)) {
  const [platform, forced, artifact = platform] = process.argv.slice(2)
  const { unsigned, reason } = resolveSigningMode({ platform, forced: forced === 'true' })
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `unsigned=${unsigned}\n`)
  console.log(unsigned
    ? `::warning::${artifact}：${reason}，跳过签名与公证，产物标记 unsigned，不能对外分发`
    : `${artifact}：${reason}`)
}
