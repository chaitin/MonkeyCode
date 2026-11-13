/**
 * [INPUT]: 工作目录下的 .env 文本和当前环境变量。
 * [OUTPUT]: 解析后的键值对；mergeEnvFile 只补缺失的键，不覆盖已有变量。
 * [POS]: 发布脚本的本地配置入口；不读取 .env 以外的文件，不回显值。
 * [PROTOCOL]: .env 已由根 .gitignore 排除；错误信息不得包含值或文件内容。
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const KEY = /^[A-Za-z_][A-Za-z0-9_]*$/

/** 去掉成对引号；双引号内展开 \n \t \\ \"，单引号内原样保留。 */
function unquote(value) {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return value.slice(1, -1).replace(/\\([nrt"\\])/g, (_match, char) => ({ n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' })[char])
  }
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1)
  return value
}

/**
 * 解析 .env 文本，返回纯对象。
 * 支持 `KEY=value`、`export KEY=value`、`#` 注释与空行；不做变量插值。
 */
export function parseEnvFile(text) {
  const result = {}
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
    if (!match) throw new Error('.env 存在无法解析的行；只接受 KEY=value 或 export KEY=value')
    const [, key, rest] = match
    if (!KEY.test(key)) throw new Error(`.env 变量名不合法：${key}`)
    // 未加引号时允许行尾注释：KEY=value   # 说明
    const value = /^["']/.test(rest) ? unquote(rest) : rest.replace(/\s+#.*$/, '').trim()
    result[key] = value
  }
  return result
}

/**
 * 读取 `directory/.env` 并合并进环境变量副本。
 * 已存在的非空变量优先，便于命令行临时覆盖；文件缺失时原样返回。
 */
export function mergeEnvFile(environment = process.env, directory = process.cwd()) {
  const file = join(directory, '.env')
  if (!existsSync(file)) return { ...environment }
  const parsed = parseEnvFile(readFileSync(file, 'utf8'))
  const merged = { ...environment }
  for (const [key, value] of Object.entries(parsed)) {
    if (merged[key]?.trim()) continue
    merged[key] = value
  }
  return merged
}
