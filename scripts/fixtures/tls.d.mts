/**
 * [INPUT]: 对应 tls.mjs 的公开测试证书。
 * [OUTPUT]: 声明 Node HTTPS 测试需要的 PEM 字符串。
 * [POS]: 跨工作区 TypeScript 测试的夹具类型边界。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export const tlsFixture: { key: string; cert: string }

export const caFixture: { ca: string; valid: typeof tlsFixture; wrongHost: typeof tlsFixture; expired: typeof tlsFixture; wrongUsage: typeof tlsFixture }
