/**
 * [INPUT]: 依赖 Node 的 http/https、文件系统、子进程和系统 openssl（Windows 主机改用 PowerShell）；不依赖第三方包。
 * [OUTPUT]: 提供签名平台配置、上传签名并原子替换文件、PE 签名表与内嵌时间戳解析、签名者识别与发布者核对；附 inspect/sign 命令行。
 * [POS]: Windows Authenticode 签名的唯一实现；electron-builder 的 sign 钩子用它签文件，打包脚本用同一份代码核对产物。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { isMain } from './is-main.mjs'

/** 签名平台的环境变量前缀；令牌只交给 electron-builder，go、cargo、vite 这些构建子进程拿不到 */
export const SIGNING_PLATFORM_PREFIX = 'WIN_SIGN_'

const text = value => (typeof value === 'string' ? value.trim() : '')

/**
 * 公司签名平台：持 EV 证书的 SafeNet 令牌接在它那台机器上，打包机只通过 HTTP 把文件交给它、取回签好的文件。
 * 接口与各产品共用的 code_sign.py 一致：POST {server}/upload（multipart：file、desc、blob；Authorization: <token>）
 * 返回 {id}；GET {server}/download?id=<id> 取回签好的文件。两个必填变量都没设就是"不签"，只设一个是配置错误。
 */
export function signingPlatform(env = process.env) {
  const server = text(env.WIN_SIGN_SERVER)
  const token = text(env.WIN_SIGN_TOKEN)
  if (!server && !token) return null
  if (!server || !token) throw new Error('签名平台要同时配置 WIN_SIGN_SERVER 和 WIN_SIGN_TOKEN。')
  let url
  try { url = new URL(server) } catch { throw new Error(`WIN_SIGN_SERVER 不是合法地址（要带 http:// 或 https://）：${server}`) }
  if (!['http:', 'https:'].includes(url.protocol) || url.search || url.hash || url.username || url.password) {
    throw new Error('WIN_SIGN_SERVER 应为不含凭据和查询参数的 http(s) 地址，例如 https://sign.example.com')
  }
  const ca = text(env.WIN_SIGN_CA)
  if (ca && !existsSync(ca)) throw new Error(`WIN_SIGN_CA 指向的证书文件不存在：${ca}`)
  return {
    server: url.href.replace(/\/+$/, ''),
    token,
    desc: text(env.WIN_SIGN_DESC),
    blob: text(env.WIN_SIGN_BLOB) || 'false',
    ca: ca || undefined,
    insecure: ['1', 'true', 'yes'].includes(text(env.WIN_SIGN_INSECURE).toLowerCase()),
  }
}

export function multipartBody(fields, file) {
  const boundary = `----MonkeyAISign${randomBytes(12).toString('hex')}`
  const parts = []
  for (const [name, value] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`))
  }
  const filename = file.name.replace(/["\\\r\n]/g, '_')
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`), file.content, Buffer.from(`\r\n--${boundary}--\r\n`))
  return { body: Buffer.concat(parts), contentType: `multipart/form-data; boundary=${boundary}` }
}

const TLS_TRUST_ERRORS = new Set(['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'CERT_HAS_EXPIRED', 'ERR_TLS_CERT_ALTNAME_INVALID', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_GET_ISSUER_CERT'])

/** 最小的 HTTP 客户端：安装包有两百多 MB，整段读进内存再校验，比流式写盘再回读简单。默认校验 TLS，令牌不能在不受信的连接上发出去 */
export function request(url, { method = 'GET', headers = {}, body, ca, insecure = false, timeout = 180_000 } = {}) {
  const target = new URL(url)
  const secure = target.protocol === 'https:'
  const options = {
    method,
    headers: { ...headers, ...(body ? { 'content-length': body.length } : {}) },
    ...(secure ? { ca: ca ? readFileSync(ca) : undefined, rejectUnauthorized: !insecure } : {}),
  }
  return new Promise((resolve, reject) => {
    const req = (secure ? https : http).request(target, options, response => {
      const chunks = []
      response.on('data', chunk => chunks.push(chunk))
      response.on('end', () => resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks) }))
      response.on('error', reject)
    })
    req.setTimeout(timeout, () => req.destroy(new Error(`签名平台 ${timeout / 1000}s 内没有响应：${method} ${target.pathname}`)))
    req.on('error', error => {
      if (TLS_TRUST_ERRORS.has(error.code)) {
        reject(new Error(`签名平台的 TLS 证书不受信任（${error.code}）。把它的 CA 文件路径放到 WIN_SIGN_CA；确认是内网自签证书又拿不到 CA 时，设 WIN_SIGN_INSECURE=1。`))
      } else reject(error)
    })
    req.end(body)
  })
}

const excerpt = body => body.toString('utf8', 0, 200).replace(/\s+/g, ' ').trim()
const mib = bytes => `${(bytes / 1024 ** 2).toFixed(1)} MiB`
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
/** 平台还没签完时下载接口可能给的状态；其它 4xx/5xx 是真错误，立刻停 */
const PENDING_STATUSES = new Set([202, 204, 404, 409, 423, 425, 429, 503])

/** 把文件交给签名平台，拿回带签名的同名文件并原地替换；任何一步失败都抛错，原文件保持不动 */
export async function signFileWithPlatform(file, platform, { desc, fetch = request, sleep = wait, attempts = 20, uploadAttempts = 3, log = () => {} } = {}) {
  const original = readFileSync(file)
  authenticodeTable(original) // 不是 PE 就别送去签
  const name = basename(file)
  const { body, contentType } = multipartBody({ desc: desc || platform.desc || name, blob: platform.blob }, { name, content: original })
  const headers = { authorization: platform.token }
  const transport = { ca: platform.ca, insecure: platform.insecure }
  log(`[win-sign] 上传 ${name}（${mib(original.length)}）到签名平台`)
  // 平台在上传时就同步签名，HSM/令牌偶发失败会以 5xx 回来；重试几次再放弃，省得重跑十分钟的构建。4xx 是配置或策略问题，不重试
  let upload
  for (let attempt = 1; ; attempt++) {
    let failure
    try {
      upload = await fetch(`${platform.server}/upload`, { method: 'POST', headers: { ...headers, 'content-type': contentType }, body, ...transport })
      if (upload.status === 200) break
      failure = `HTTP ${upload.status} ${excerpt(upload.body)}`
      if (upload.status < 500) throw new Error(`签名平台拒绝上传 ${name}：${failure}`)
    } catch (error) {
      if (!failure) failure = error.message
      if (upload?.status && upload.status < 500) throw error
    }
    if (attempt >= uploadAttempts) throw new Error(`签名平台拒绝上传 ${name}：${failure}（已重试 ${attempt - 1} 次）`)
    const delay = 5000 * attempt
    log(`[win-sign] 上传 ${name} 失败：${failure}；${delay / 1000}s 后重试（第 ${attempt + 1}/${uploadAttempts} 次）`)
    await sleep(delay)
    upload = undefined
  }
  let id
  try { id = JSON.parse(upload.body.toString('utf8')).id } catch { throw new Error(`签名平台返回的不是 JSON：${excerpt(upload.body)}`) }
  if (id === undefined || id === null || id === '') throw new Error(`签名平台没有返回任务 id：${excerpt(upload.body)}`)
  log(`[win-sign] 已受理 ${name}，id=${id}`)
  for (let attempt = 1; attempt <= attempts; attempt++) {
    await sleep(Math.min(2000 * attempt, 15_000))
    const download = await fetch(`${platform.server}/download?id=${encodeURIComponent(id)}`, { headers, ...transport })
    if (download.status !== 200 || !download.body.length) {
      if (PENDING_STATUSES.has(download.status) || (download.status === 200 && !download.body.length)) {
        log(`[win-sign] ${name} 平台尚未签完（HTTP ${download.status}，第 ${attempt}/${attempts} 次等待）`)
        continue
      }
      throw new Error(`签名平台下载失败（${name}，id=${id}）：HTTP ${download.status} ${excerpt(download.body)}`)
    }
    let table
    try { table = authenticodeTable(download.body) } catch (error) {
      throw new Error(`签名平台返回的不是 PE 文件（${name}，id=${id}）：${error.message}；响应开头：${excerpt(download.body)}`)
    }
    if (!table || download.body.length < original.length) continue // 还是没签名的原文件：平台没签完，继续等
    replaceFile(file, download.body)
    log(`[win-sign] ${name} 已签名（${mib(download.body.length)}，第 ${attempt} 次取回）`)
    return { id, size: download.body.length, attempts: attempt }
  }
  throw new Error(`等了 ${attempts} 轮仍未拿到 ${name} 的签名结果（id=${id}）；到签名平台确认这个任务的状态后重试。`)
}

/** 先写到同目录的临时文件再改名：签到一半出错不会留下半个文件 */
function replaceFile(file, content) {
  const temporary = join(dirname(file), `.${basename(file)}.signing-${process.pid}`)
  writeFileSync(temporary, content)
  chmodSync(temporary, statSync(file).mode)
  renameSync(temporary, file)
}

/** 文件已经带 Authenticode 签名：钩子据此跳过重复签名，第三方自带签名的程序也不去覆盖 */
export function hasAuthenticodeSignature(file) {
  return authenticodeTable(readFileSync(file)) !== null
}

/** PE 可选头里 Certificate Table 数据目录的位置与长度；不是 PE 抛错，没签名返回 null */
export function authenticodeTable(buffer) {
  if (buffer.length < 0x40 || buffer.readUInt16LE(0) !== 0x5a4d) throw new Error('不是 PE 文件（缺少 MZ 头）')
  const pe = buffer.readUInt32LE(0x3c)
  if (pe + 24 + 96 > buffer.length || buffer.readUInt32LE(pe) !== 0x4550) throw new Error('不是 PE 文件（缺少 PE 头）')
  const optional = pe + 24
  const magic = buffer.readUInt16LE(optional)
  if (magic !== 0x10b && magic !== 0x20b) throw new Error(`未知的 PE 可选头：0x${magic.toString(16)}`)
  const entry = optional + (magic === 0x20b ? 112 : 96) + 4 * 8 // IMAGE_DIRECTORY_ENTRY_SECURITY
  if (entry + 8 > buffer.length) throw new Error('PE 可选头被截断')
  const offset = buffer.readUInt32LE(entry)
  const size = buffer.readUInt32LE(entry + 4)
  if (!offset || !size) return null
  if (offset + size > buffer.length) throw new Error('PE 签名表越过文件末尾，文件可能被截断')
  return { offset, size }
}

/** 外层 DER 对象（SEQUENCE）按头部声明的总长度；不是 DER 或长度越界返回 null */
export function derObjectLength(buffer) {
  if (buffer.length < 2 || buffer[0] !== 0x30) return null
  let header = 2
  let content = buffer[1]
  if (content & 0x80) {
    const bytes = content & 0x7f
    if (bytes === 0 || bytes > 4 || buffer.length < 2 + bytes) return null
    content = 0
    for (let i = 0; i < bytes; i++) content = content * 256 + buffer[2 + i]
    header = 2 + bytes
  }
  const total = header + content
  return total <= buffer.length ? total : null
}

/**
 * 第一个 WIN_CERTIFICATE 里的 PKCS#7 DER（Authenticode 签名）；没签名返回 null。
 * dwLength 按 8 字节对齐，DER 后面可能跟着填充字节：openssl pkcs7 不在意，asn1parse 会报 header too long，所以按 DER 头截准。
 */
export function authenticodeBlob(buffer) {
  const table = authenticodeTable(buffer)
  if (!table) return null
  const length = buffer.readUInt32LE(table.offset)
  const revision = buffer.readUInt16LE(table.offset + 4)
  const type = buffer.readUInt16LE(table.offset + 6)
  if (length < 8 || length > table.size || revision !== 0x200 || type !== 2) throw new Error(`PE 签名表格式不对：length=${length} revision=0x${revision.toString(16)} type=${type}`)
  const blob = buffer.subarray(table.offset + 8, table.offset + length)
  const exact = derObjectLength(blob)
  return exact === null ? blob : blob.subarray(0, exact)
}

/**
 * 解析 "CN=a, O=b" 形式的主题，规则与 electron-updater（builder-util-runtime 的 parseDn）一致：
 * 引号、反斜杠转义（含 RFC2253 的 \xx 十六进制）、逗号/分号/加号分隔，键不改大小写。
 */
export function parseDn(value) {
  const result = new Map()
  const sequence = value.trim()
  let quoted = false
  let key = null
  let token = ''
  const flush = () => { if (key !== null) result.set(key, token.trim()); key = null; token = '' }
  for (let i = 0; i < sequence.length; i++) {
    const char = sequence[i]
    if (char === '"') { quoted = !quoted; continue }
    if (!quoted) {
      if (char === '\\' && i + 1 < sequence.length) {
        const code = parseInt(sequence.slice(i + 1, i + 3), 16)
        if (sequence.length >= i + 3 && !Number.isNaN(code) && /^[0-9a-f]{2}$/i.test(sequence.slice(i + 1, i + 3))) { token += String.fromCharCode(code); i += 2 } else { token += sequence[i + 1]; i += 1 }
        continue
      }
      if (key === null && char === '=') { key = token.trim(); token = ''; continue }
      if (char === ',' || char === ';' || char === '+') { flush(); continue }
    }
    token += char
  }
  flush()
  return result
}

/** 配置的 publisherName 是完整/部分 DN 时逐键比对，只是一个名字时比对 CN；与 electron-updater 装上后核对更新包的规则相同 */
export function publisherMatches(publisherName, subject) {
  const actual = subject instanceof Map ? subject : parseDn(subject)
  const configured = parseDn(publisherName)
  if (configured.size) return [...configured].every(([key, value]) => actual.get(key) === value)
  return publisherName.trim() === actual.get('CN')
}

/** openssl x509 -text 的输出里取主题、签发者和扩展用途 */
export function describeCertificate(printed) {
  const subject = printed.match(/^\s*Subject:\s*(.*)$/m)?.[1]?.trim() ?? ''
  const issuer = printed.match(/^\s*Issuer:\s*(.*)$/m)?.[1]?.trim() ?? ''
  const usage = printed.match(/Extended Key Usage:[^\n]*\n\s*([^\n]*)/)?.[1] ?? ''
  return { subject, issuer, codeSigning: /Code Signing|1\.3\.6\.1\.5\.5\.7\.3\.3/.test(usage) }
}

/** 签名者是链里带 Code Signing 用途、又没给别的证书签发的那张；时间戳服务的链和中间 CA 都排除掉 */
export function signerOf(certificates) {
  const issuers = new Set(certificates.map(certificate => certificate.issuer))
  const leaves = certificates.filter(certificate => certificate.codeSigning && !issuers.has(certificate.subject))
  const subjects = [...new Set(leaves.map(certificate => certificate.subject))]
  if (subjects.length !== 1) throw new Error(subjects.length ? `签名里有多个签名者：${subjects.join(' | ')}` : '签名里找不到带 Code Signing 用途的签名者证书')
  return leaves.find(certificate => certificate.subject === subjects[0])
}

/** openssl 按 RFC2253 打印州名用 ST，Windows 的 Get-AuthenticodeSignature 用 S；装上后核对更新包的是 Windows，主题按它的写法记 */
export function windowsSubject(subject) {
  return subject.replace(/(^|[,;+]\s*)ST=/g, '$1S=')
}

const SIGNED_DATA_OID = Buffer.from('2a864886f70d010702', 'hex')
const RFC3161_OID = Buffer.from('2b060104018237030301', 'hex')
const COUNTERSIGNATURE_OID = Buffer.from('2a864886f70d010906', 'hex')
const TST_INFO_OID = Buffer.from('2a864886f70d0109100104', 'hex')

/** 只遍历 DER 容器的直接子项，不把证书扩展或签名值里的字节误当成时间戳属性。 */
function derChildren(content) {
  const children = []
  for (let offset = 0; offset < content.length;) {
    if (offset + 2 > content.length) throw new Error('签名 DER 头被截断')
    const tag = content[offset++]
    let length = content[offset++]
    if (length & 0x80) {
      const count = length & 0x7f
      if (!count || count > 4 || offset + count > content.length) throw new Error('签名 DER 长度无效')
      length = 0
      for (let i = 0; i < count; i++) length = length * 256 + content[offset++]
    }
    if (length > content.length - offset) throw new Error('签名 DER 内容被截断')
    children.push({ tag, content: content.subarray(offset, offset + length) })
    offset += length
  }
  return children
}

const isOid = (node, oid) => node?.tag === 0x06 && node.content.equals(oid)

function signedData(node) {
  if (node?.tag !== 0x30) return null
  const info = derChildren(node.content)
  if (!isOid(info[0], SIGNED_DATA_OID) || info[1]?.tag !== 0xa0) return null
  const wrapped = derChildren(info[1].content)
  return wrapped.length === 1 && wrapped[0].tag === 0x30 ? derChildren(wrapped[0].content) : null
}

/**
 * 判断主签名者的未签名属性是否带传统副署或 RFC 3161 令牌；只判断存在性，信任与有效性仍由 Windows 验证。
 * TimeStamperCertificate 可能为空，即使同一文件的 Windows 属性页能显示 RFC 3161 副署。
 */
export function hasAuthenticodeTimestamp(blob) {
  const roots = derChildren(blob)
  const data = roots.length === 1 ? signedData(roots[0]) : null
  const signers = data?.at(-1)
  if (signers?.tag !== 0x31) return false
  for (const signer of derChildren(signers.content)) {
    if (signer.tag !== 0x30) continue
    const attributes = derChildren(signer.content).at(-1)
    if (attributes?.tag !== 0xa1) continue
    for (const attribute of derChildren(attributes.content)) {
      if (attribute.tag !== 0x30) continue
      const [oid, values] = derChildren(attribute.content)
      if (values?.tag !== 0x31) continue
      if (!isOid(oid, COUNTERSIGNATURE_OID) && !isOid(oid, RFC3161_OID)) continue
      for (const value of derChildren(values.content)) {
        if (value.tag !== 0x30) continue
        if (isOid(oid, COUNTERSIGNATURE_OID)) return true
        const token = signedData(value)
        const encapsulated = token?.[2]
        if (encapsulated?.tag !== 0x30) continue
        const [type, payload] = derChildren(encapsulated.content)
        if (isOid(type, TST_INFO_OID) && payload?.tag === 0xa0 && payload.content.length) return true
      }
    }
  }
  return false
}

function inspectWithOpenssl(blob, run) {
  const directory = mkdtempSync(join(tmpdir(), 'monkeyai-authenticode-'))
  const exec = (args) => run('openssl', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    const der = join(directory, 'signature.der')
    writeFileSync(der, blob)
    const pem = exec(['pkcs7', '-inform', 'DER', '-in', der, '-print_certs'])
    const blocks = pem.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? []
    if (!blocks.length) throw new Error('签名里没有证书')
    const certificates = blocks.map((block, index) => {
      const path = join(directory, `${index}.pem`)
      writeFileSync(path, block + '\n')
      return describeCertificate(exec(['x509', '-in', path, '-noout', '-text', '-nameopt', 'RFC2253,-esc_msb']))
    })
    const signer = signerOf(certificates)
    const subject = windowsSubject(signer.subject)
    return { signed: true, subject, dn: parseDn(subject), issuer: windowsSubject(signer.issuer), timestamped: hasAuthenticodeTimestamp(blob), chain: certificates.map(certificate => windowsSubject(certificate.subject)) }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

/**
 * Get-AuthenticodeSignature 负责信任链状态（Valid / NotTrusted / HashMismatch…），
 * 但它在部分主机上会返回 $null（实测 pwsh.exe 签名在资源管理器里有效、这里却拿到空 Status 和空 Subject），
 * 此时状态与签名者都读不到。签名者改用 .NET 的 X509Certificate.CreateFromSignedFile 直接从文件取证书，
 * 不依赖 cmdlet；状态拿不到就留空，交给调用方当作「未知」，不要误判成无效签名。
 */
function inspectWithPowerShell(file, blob, run) {
  const path = file.replace(/'/g, "''")
  const script = `[Console]::OutputEncoding = [Text.Encoding]::UTF8; `
    + `$s = Get-AuthenticodeSignature -LiteralPath '${path}'; `
    + `$c = $s.SignerCertificate; `
    + `if ($null -eq $c) { try { $c = [Security.Cryptography.X509Certificates.X509Certificate]::CreateFromSignedFile('${path}') } catch { $c = $null } }; `
    + `@{ status = [string]$s.Status; subject = [string]$c.Subject; issuer = [string]$c.Issuer; timestamped = ($null -ne $s.TimeStamperCertificate) } | ConvertTo-Json -Compress`
  const output = run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  let data
  try { data = JSON.parse(output) } catch { throw new Error(`签名读取返回了非 JSON：${String(output).trim().slice(0, 200)}`) }
  if (!data.subject) throw new Error(`读不出签名证书：file=${file} status=${JSON.stringify(data.status)}`)
  return {
    signed: true,
    subject: data.subject,
    dn: parseDn(data.subject),
    issuer: data.issuer,
    timestamped: Boolean(data.timestamped) || hasAuthenticodeTimestamp(blob),
    status: data.status,
    // 状态为空表示 cmdlet 没给出结论，不能据此判定签名无效
    ...(data.status ? { valid: data.status === 'Valid' } : {}),
  }
}

/**
 * 读一个 PE 的 Authenticode 签名：没签名返回 { signed: false }；有签名给出签名者主题（Windows 写法）、是否带时间戳。
 * 各平台均可解析内嵌时间戳；macOS/Linux 用 openssl 读取证书链，Windows 用 Get-AuthenticodeSignature 验证信任链并给出 Valid 状态。
 */
export function inspectSignature(file, { run = execFileSync, platform = process.platform } = {}) {
  const blob = authenticodeBlob(readFileSync(file))
  if (!blob) return { signed: false }
  return platform === 'win32' ? inspectWithPowerShell(file, blob, run) : inspectWithOpenssl(blob, run)
}

/** 一组产物的签名问题：缺文件、没签名、签名无效、签名者与 publisherName 不一致；没有时间戳只算提醒。顺带给出实际的签名者 */
export function signatureProblems(files, { publisherName, inspect = inspectSignature, root = '' } = {}) {
  const problems = []
  const warnings = []
  const signers = new Set()
  const display = file => (root && file.startsWith(root) ? file.slice(root.length).replace(/^[\\/]/, '') : file)
  for (const file of files) {
    if (!existsSync(file)) { problems.push(`缺少文件：${display(file)}`); continue }
    let info
    try { info = inspect(file) } catch (error) { problems.push(`读不出签名（${display(file)}）：${error.message}`); continue }
    if (!info.signed) { problems.push(`没有签名：${display(file)}`); continue }
    signers.add(info.subject)
    if (info.valid === false) problems.push(`签名无效（${info.status}）：${display(file)}`)
    if (publisherName && !publisherMatches(publisherName, info.dn)) problems.push(`签名者「${info.subject}」与 publisherName「${publisherName}」不一致：${display(file)}`)
    if (!info.timestamped) warnings.push(`签名没有时间戳，证书过期后系统会把它当成无效签名：${display(file)}`)
  }
  return { problems, warnings, signers: [...signers] }
}

if (isMain(import.meta.url)) {
  const [command, file] = process.argv.slice(2)
  try {
    if (command === 'inspect' && file) {
      const info = inspectSignature(file)
      if (!info.signed) { console.log(`${file}：没有 Authenticode 签名`); process.exitCode = 1 } else {
        console.log(`签名者：${info.subject}\nCN：${info.dn.get('CN') ?? ''}\n签发者：${info.issuer}\n时间戳：${info.timestamped ? '有' : '无'}${info.status ? `\n状态：${info.status}` : ''}`)
        if (info.chain) console.log(`证书链：\n  ${info.chain.join('\n  ')}`)
      }
    } else if (command === 'sign' && file) {
      const platform = signingPlatform()
      if (!platform) throw new Error('未配置签名平台：设置 WIN_SIGN_SERVER 和 WIN_SIGN_TOKEN。')
      await signFileWithPlatform(file, platform, { log: console.log })
      const info = inspectSignature(file)
      console.log(`签名者：${info.subject}；时间戳：${info.timestamped ? '有' : '无'}`)
    } else {
      console.log('用法：node scripts/win-sign.mjs inspect <exe|dll>   读出签名者、CN 与时间戳\n      node scripts/win-sign.mjs sign <exe|dll>      经签名平台签名并原地替换（需要 WIN_SIGN_SERVER/TOKEN）')
      process.exitCode = command ? 1 : 0
    }
  } catch (error) {
    console.error(`[win-sign] ${error.message}`)
    process.exitCode = 1
  }
}
