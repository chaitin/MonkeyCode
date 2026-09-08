import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

// 本机敏感配置的加密：AES-256-GCM，密钥是主进程按 profile 下发的 32 字节数据密钥。
// 密文 = GCM 输出 + 16 字节 tag；nonce 单独存。

export interface Sealed {
  ciphertext: Buffer
  nonce: Buffer
}

export function seal(key: Buffer, plaintext: string): Sealed {
  if (key.length !== 32) throw new Error('data key must be 32 bytes')
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, nonce)
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return { ciphertext: Buffer.concat([body, cipher.getAuthTag()]), nonce }
}

export function open(key: Buffer, sealed: Sealed): string {
  const tag = sealed.ciphertext.subarray(sealed.ciphertext.length - 16)
  const body = sealed.ciphertext.subarray(0, sealed.ciphertext.length - 16)
  const decipher = createDecipheriv('aes-256-gcm', key, sealed.nonce)
  decipher.setAuthTag(tag)
  return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8')
}
