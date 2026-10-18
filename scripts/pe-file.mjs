/**
 * [INPUT]: 依赖 PE 产物字节与边界校验。
 * [OUTPUT]: 只读解析架构、导入、节与签名区域，以及版本资源里的文件版本；不加载代码。
 * [POS]: 随包程序与原生模块共用的二进制解析层。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
/** Minimal, bounds-checked PE inspection for build artifacts; never loads code. */
export function inspectPe(data) {
  const bound = (offset, size) => {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset + size > data.length) throw new Error('PE data is out of bounds')
    return offset
  }
  const u16 = offset => data.readUInt16LE(bound(offset, 2))
  const u32 = offset => data.readUInt32LE(bound(offset, 4))
  if (data.length < 64 || data.toString('ascii', 0, 2) !== 'MZ') throw new Error('Not a PE file')
  const pe = u32(60)
  if (data.toString('hex', bound(pe, 24), pe + 4) !== '50450000') throw new Error('Invalid PE signature')
  const optional = pe + 24, magic = u16(optional), plus = magic === 0x20b
  if (!plus && magic !== 0x10b) throw new Error('Invalid PE optional header')
  const optionalSize = u16(pe + 20), sectionCount = u16(pe + 6)
  bound(optional, optionalSize + sectionCount * 40)
  const directory = optional + (plus ? 112 : 96)
  const directoryCount = u32(optional + (plus ? 108 : 92))
  if (directoryCount > 32 || directory + directoryCount * 8 > optional + optionalSize) throw new Error('Invalid PE directory table')
  const sections = []
  for (let i = 0; i < sectionCount; i++) {
    const offset = optional + optionalSize + i * 40
    const raw = u32(offset + 20), size = u32(offset + 16)
    bound(raw, size)
    sections.push({ name: data.toString('ascii', offset, offset + 8).replace(/\0.*$/, ''), virtualSize: u32(offset + 8), virtual: u32(offset + 12), size, raw, executable: Boolean(u32(offset + 36) & 0x20000000) })
  }
  const offsetOf = (rva, size = 1) => {
    if (rva < u32(optional + 60)) return bound(rva, size)
    const section = sections.find(section => rva >= section.virtual && rva + size <= section.virtual + section.size)
    if (!section) throw new Error('PE RVA has no file-backed section')
    return bound(section.raw + rva - section.virtual, size)
  }
  const stringAt = rva => {
    const start = offsetOf(rva)
    const end = data.indexOf(0, start)
    if (end < start || end - start > 4096) throw new Error('Invalid PE string')
    return data.toString('utf8', start, end)
  }
  const dir = index => index < directoryCount ? { rva: u32(directory + index * 8), size: u32(directory + index * 8 + 4) } : { rva: 0, size: 0 }
  const functionsAt = rva => {
    const names = [], width = plus ? 8 : 4
    for (let i = 0; i < data.length / width; i++) {
      const offset = offsetOf(rva + i * width, width)
      const value = plus ? data.readBigUInt64LE(offset) : BigInt(u32(offset))
      if (!value) return names
      const ordinalMask = plus ? 1n << 63n : 1n << 31n
      if (value & ordinalMask) names.push('#' + (value & 0xffffn))
      else {
        if (value > 0xffffffffn) throw new Error('Invalid PE import address')
        names.push(stringAt(Number(value) + 2))
      }
    }
    throw new Error('Unterminated PE import table')
  }
  const imports = []
  const importDirectory = dir(1)
  if (importDirectory.rva) {
    for (let i = 0; i < Math.floor(importDirectory.size / 20); i++) {
      const offset = offsetOf(importDirectory.rva + i * 20, 20)
      const name = u32(offset + 12)
      if (!name) break
      imports.push({ library: stringAt(name), functions: functionsAt(u32(offset) || u32(offset + 16)) })
    }
  }
  const exports = Object.create(null)
  const exportDirectory = dir(0)
  if (exportDirectory.rva) {
    const offset = offsetOf(exportDirectory.rva, 40), count = u32(offset + 24), functions = u32(offset + 28), names = u32(offset + 32), ordinals = u32(offset + 36)
    if (count > data.length / 4) throw new Error('Invalid PE export count')
    for (let i = 0; i < count; i++) {
      const name = stringAt(u32(offsetOf(names + 4 * i, 4)))
      const ordinal = u16(offsetOf(ordinals + 2 * i, 2))
      if (ordinal >= u32(offset + 20)) throw new Error('Invalid PE export ordinal')
      const rva = u32(offsetOf(functions + 4 * ordinal, 4))
      if (rva >= exportDirectory.rva && rva < exportDirectory.rva + exportDirectory.size) exports[name] = { forwarder: stringAt(rva) }
      else {
        // Exported variables may live in zero-initialized memory or occupy fewer
        // than eight file-backed bytes. Only actual code needs the N-API probe.
        const section = sections.find(section => rva >= section.virtual && rva < section.virtual + Math.max(section.size, section.virtualSize))
        if (rva && !section) throw new Error('Invalid PE export address')
        exports[name] = { rva, ...(section?.executable && rva + 8 <= section.virtual + section.size ? { code: data.subarray(offsetOf(rva, 8), offsetOf(rva, 8) + 8).toString('hex') } : {}) }
      }
    }
  }
  const versionExport = exports.node_api_module_get_api_version_v1
  const immediate = versionExport?.code && /^b8([a-f0-9]{8})c3/.exec(versionExport.code)
  const napi = immediate ? Buffer.from(immediate[1], 'hex').readUInt32LE(0) : null
  return { machine: u16(pe + 4), bits: plus ? 64 : 32, osVersion: [u16(optional + 40), u16(optional + 42)], subsystemVersion: [u16(optional + 48), u16(optional + 50)], linkerVersion: [data[optional + 2], data[optional + 3]], imports, napi, exports, sections, checksumOffset: optional + 64, securityDirectoryOffset: directory + 32, certificate: dir(4) }
}

/** Ignore only fields changed by Authenticode signing; retain all executable data. */
export function peUnsignedPayload(data) {
  const pe = inspectPe(data)
  const { rva: offset, size } = pe.certificate // Security directory uses file offsets, not RVAs.
  if (offset && (offset % 8 || offset < pe.sections.reduce((end, section) => Math.max(end, section.raw + section.size), 0) || offset + size !== data.length)) throw new Error('Invalid PE certificate bounds')
  if ((!offset && size) || (offset && size < 8)) throw new Error('Invalid PE certificate table')
  const payload = Buffer.from(data.subarray(0, offset || data.length))
  payload.fill(0, pe.checksumOffset, pe.checksumOffset + 4)
  payload.fill(0, pe.securityDirectoryOffset, pe.securityDirectoryOffset + 8)
  return payload
}

/**
 * VS_FIXEDFILEINFO 里的文件版本：资源目录逐级找 RT_VERSION 的第一个名字、第一种语言，不在整个文件里搜特征字节。
 * 没有版本资源时返回 null；结构不完整时抛出。ms、ls 按无符号 32 位返回。
 */
export function peFileVersion(data) {
  const bound = (offset, size) => {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset + size > data.length) throw new Error('PE data is out of bounds')
    return offset
  }
  const u16 = offset => data.readUInt16LE(bound(offset, 2))
  const u32 = offset => data.readUInt32LE(bound(offset, 4))
  if (data.length < 64 || data.toString('ascii', 0, 2) !== 'MZ') throw new Error('Not a PE file')
  const pe = u32(60)
  if (data.toString('hex', bound(pe, 24), pe + 4) !== '50450000') throw new Error('Invalid PE signature')
  const optional = pe + 24, magic = u16(optional), plus = magic === 0x20b
  if (!plus && magic !== 0x10b) throw new Error('Invalid PE optional header')
  const optionalSize = u16(pe + 20), sectionCount = u16(pe + 6)
  bound(optional, optionalSize + sectionCount * 40)
  const directory = optional + (plus ? 112 : 96)
  const directoryCount = u32(optional + (plus ? 108 : 92))
  if (directoryCount > 32 || directory + directoryCount * 8 > optional + optionalSize) throw new Error('Invalid PE directory table')
  if (directoryCount <= 2) return null
  const resourceRva = u32(directory + 2 * 8)
  if (!resourceRva) return null
  const sections = []
  for (let i = 0; i < sectionCount; i++) {
    const offset = optional + optionalSize + i * 40
    sections.push({ virtual: u32(offset + 12), size: u32(offset + 16), raw: u32(offset + 20) })
  }
  const offsetOf = (rva, size) => {
    const section = sections.find(section => rva >= section.virtual && rva + size <= section.virtual + section.size)
    if (!section) throw new Error('PE RVA has no file-backed section')
    return bound(section.raw + rva - section.virtual, size)
  }
  const base = offsetOf(resourceRva, 16)
  // IMAGE_RESOURCE_DIRECTORY：12 字节头、命名项数、ID 项数，之后每项 8 字节（名字或 ID、指向下一级或数据）
  const entries = offset => {
    const count = u16(bound(offset, 16) + 12) + u16(offset + 14)
    if (count > 4096) throw new Error('Invalid PE resource directory')
    return Array.from({ length: count }, (_, i) => ({ name: u32(offset + 16 + i * 8), target: u32(offset + 20 + i * 8) }))
  }
  const subdirectory = target => {
    if (!(target & 0x80000000)) throw new Error('Invalid PE resource directory')
    return base + (target & 0x7fffffff)
  }
  const version = entries(base).find(entry => entry.name === 16)
  if (!version) return null
  const first = entries(subdirectory(version.target))[0]
  if (!first) return null
  const language = entries(subdirectory(first.target))[0]
  if (!language || language.target & 0x80000000) throw new Error('Invalid PE version resource')
  const dataEntry = bound(base + language.target, 16)
  const size = u32(dataEntry + 4)
  const start = offsetOf(u32(dataEntry), size)
  // VS_VERSIONINFO：长度、值长度、类型各 2 字节，键名 "VS_VERSION_INFO"，按 4 字节对齐后是 VS_FIXEDFILEINFO
  const key = 'VS_VERSION_INFO'
  if (size < 6 + (key.length + 1) * 2 || data.toString('utf16le', start + 6, start + 6 + key.length * 2) !== key) throw new Error('Invalid PE version resource')
  if (u16(start + 2) < 52) return null
  const fixed = start + ((6 + (key.length + 1) * 2 + 3) & ~3)
  if (fixed + 52 > start + size || u32(fixed) !== 0xfeef04bd) throw new Error('Invalid PE version resource')
  const ms = u32(fixed + 8), ls = u32(fixed + 12)
  return { ms, ls, parts: [ms >>> 16, ms & 0xffff, ls >>> 16, ls & 0xffff] }
}
