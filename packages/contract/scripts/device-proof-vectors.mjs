/**
 * [INPUT]: 依赖设备证明样例的 hello/challenge 与 Node 标准 Ed25519。
 * [OUTPUT]: 重新生成或核对公开测试向量的公钥、规范输入与签名。
 * [POS]: 独立于 Go/TypeScript 生产编码器的契约生成器；测试种子固定为 0..31。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'

const file = new URL('../vectors/device-proof.json', import.meta.url)
const source = readFileSync(file, 'utf8')
const seed = Buffer.from(Array.from({ length: 32 }, (_, index) => index))
const key = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), type: 'pkcs8', format: 'der' })
const publicKey = createPublicKey(key).export({ type: 'spki', format: 'der' }).subarray(-32).toString('base64url')
const vectors = JSON.parse(source).map(vector => {
  const h = { ...vector.hello, execution_public_key: publicKey }, c = vector.challenge
  // 按文档独立构造固定数组；不调用被测的 deviceProofInput。
  const json = JSON.stringify(['monkeyai.endpoint.proof.v1',
    [h.tunnel_version, h.channel_kind, h.intent, h.machine_id, h.execution_public_key, h.boot_id, h.display_name, h.platform, h.arch, h.deployment_mode, h.lease_epoch ?? 0, h.restore_revoked ?? false, h.protocols.acp, h.protocols.runtime_api],
    [c.server_id, c.owner_user_id, c.challenge_id, c.nonce, c.ttl_ms, c.server_time, c.grant_id, c.registration_version],
  ]).replace(/[<>&\u2028\u2029]/g, character => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'))
  const input = Buffer.from(json, 'utf8')
  return { ...vector, hello: h, input: input.toString('base64url'), signature: sign(null, input, key).toString('base64url'), public_key: publicKey }
})
const output = JSON.stringify(vectors, null, 2) + '\n'
if (process.argv.includes('--check')) {
  if (source !== output) throw new Error('Device proof vectors are stale. Run pnpm --filter @monkeyai/contract vectors:device-proof.')
} else writeFileSync(file, output)
process.stdout.write(`Device proof vectors ${process.argv.includes('--check') ? 'verified' : 'updated'}: ${vectors.length}\n`)
