/** 显式选择的 Chrome 密码 CSV；不查询系统浏览器或钥匙串。 */
export function passwordRows(input: string) {
  const rows: string[][] = []; let row: string[] = [], field = '', quoted = false
  const data = input.replace(/^﻿/, '')
  for (let i = 0; i < data.length; i++) {
    const c = data[i]
    if (c === '"') {
      if (quoted && data[i+1] === '"') { field += '"'; i++ } else quoted = !quoted
    } else if (!quoted && c === ',') { row.push(field); field = '' }
    else if (!quoted && (c === '\n' || c === '\r')) { if (c === '\r' && data[i+1] === '\n') i++; rows.push([...row,field]); row=[]; field='' }
    else field += c
    if (rows.length > 10000 || row.length > 32 || field.length > 32768) throw Error('invalid import')
  }
  if (quoted) throw Error('invalid import')
  if (row.length || field) rows.push([...row,field])
  const header = rows.shift() || []; const [u,n,p] = ['url','username','password'].map(k=>header.indexOf(k))
  if (Math.min(u,n,p)<0) throw Error('invalid import')
  return rows.flatMap(r=>{try { const url=new URL(r[u]); return url.protocol==='https:' && !url.username && !url.password && r[p] ? [{origin:url.origin,username:r[n] || '',password:r[p]}] : [] } catch {return []} })
}

/** 只接受文件中显式给出的作用域，不降级分区 Cookie，也不放宽域或 SameSite。 */
export function cookieRows(input: string): Electron.CookiesSetDetails[] {
  const rows: unknown = JSON.parse(input)
  if (!Array.isArray(rows) || rows.length > 10000) throw Error('invalid import')
  return rows.flatMap(c => {
    if (!c || typeof c !== 'object' || c.partitionKey || c.partitioned || c.firstPartyDomain || typeof c.name !== 'string' || !c.name || typeof c.value !== 'string' || typeof c.domain !== 'string' || !/^[.]?[a-z0-9-]+(?:[.][a-z0-9-]+)*$/i.test(c.domain) || typeof c.path !== 'string' || !c.path.startsWith('/') || typeof c.secure !== 'boolean' || typeof c.httpOnly !== 'boolean' || typeof c.hostOnly !== 'boolean') return []
    const sameSite = c.sameSite === 'none' ? 'no_restriction' : c.sameSite
    if (!['unspecified','strict','lax','no_restriction'].includes(sameSite)) return []
    if (c.expirationDate !== undefined && (!Number.isFinite(c.expirationDate) || c.expirationDate <= Date.now()/1000)) return []
    return [{url:(c.secure?'https://':'http://') + c.domain.replace(/^[.]/,''), ...(c.hostOnly?{}:{domain:c.domain}), name:c.name, value:c.value, path:c.path, secure:c.secure, httpOnly:c.httpOnly, sameSite, expirationDate:c.expirationDate}]
  })
}
