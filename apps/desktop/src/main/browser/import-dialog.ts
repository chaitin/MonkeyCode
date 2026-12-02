import { clipboard, dialog, type BrowserWindow, type Session } from 'electron'
import { closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, renameSync, writeFileSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { openString, requireSecureStorage, sealString } from '../credentials'
import { passwordRows, cookieRows } from './import-files'

type Login = ReturnType<typeof passwordRows>[number]
function loadVault(file: string): Login[] {
  if (!existsSync(file)) return []
  const sealed = JSON.parse(readFileSync(file,'utf8'))
  if (sealed?.cipher !== 'safeStorage') throw Error('vault unavailable')
  const plain = openString(sealed); if (!plain) throw Error('vault unavailable')
  return JSON.parse(plain)
}
function chosenFile(file: string) {
  const fd = openSync(file,'r')
  try {
    const stat = fstatSync(fd); if (!stat.isFile() || stat.size > 4*1024*1024) throw Error('invalid file')
    const bytes = Buffer.alloc(stat.size); let at=0
    while (at<bytes.length) {const n=readSync(fd,bytes,at,bytes.length-at,null); if (!n) break; at+=n}
    return bytes.toString('utf8',0,at)
  } finally { closeSync(fd) }
}

export async function browserFileAction(kind: 'passwords'|'cookies'|'use-password', window: BrowserWindow, accountDir: string, origin: string, current: () => Session) {
  current()
  const vault=join(accountDir,'browser-passwords.v1.json')
  if (kind!=='cookies') requireSecureStorage()
  if (kind==='use-password') {
    if (!origin.startsWith('https://')) return 0
    const logins=loadVault(vault).filter(r=>r.origin===origin)
    for (const row of logins) {
      const {response}=await dialog.showMessageBox(window,{message:'使用此网站的已保存密码？', detail:origin+' · '+(row.username || '未命名账号')+'。复制后请手动粘贴；系统剪贴板可能被其他应用读取。',buttons:['取消','复制密码','下一个账号'],defaultId:0,cancelId:0})
      current(); if (response===0) return null
      if (response===1) {
        await clipboard.writeText(row.password)
        const timer=setTimeout(()=>{ void (async()=>{ if (await clipboard.readText()===row.password) await clipboard.clear() })().catch(()=>{}) },20000)
        timer.unref(); return 1
      }
    }
    return 0
  }
  const passwords=kind==='passwords'
  const picked=await dialog.showOpenDialog(window,{title:passwords?'选择 Chrome 导出的密码 CSV':'选择要迁移的 Cookie JSON',properties:['openFile'],filters:[{name:passwords?'密码 CSV':'Cookie JSON',extensions:[passwords?'csv':'json']}]})
  if (picked.canceled || !picked.filePaths[0]) return null
  current(); const data=chosenFile(picked.filePaths[0])
  const rows=passwords?passwordRows(data):cookieRows(data)
  if (!rows.length) return 0
  const sites=new Set(rows.map(r=>'origin' in r?r.origin:new URL(r.url).hostname))
  const {response}=await dialog.showMessageBox(window,{message:passwords?'将密码加密保存到当前账号？':'导入文件中多个网站的登录状态？',detail:'共 '+rows.length+' 条，涉及 '+sites.size+' 个网站。\n'+[...sites].slice(0,5).join('、')+(sites.size>5?'…':'')+'\n'+(passwords?'同一网站和用户名的密码会被更新。':'可能替换当前账号其他对话在这些网站的登录身份。'),buttons:['取消','确认导入'],defaultId:0,cancelId:0})
  if (response!==1) return null
  const session=current()
  if (passwords) {
    const merged=new Map<string,Login>(); for (const r of [...loadVault(vault),...rows as Login[]]) merged.set(JSON.stringify([r.origin,r.username]),r)
    const temp=vault+'.'+randomUUID(); try {writeFileSync(temp,JSON.stringify(sealString(JSON.stringify([...merged.values()]))),{mode:0o600,flag:'wx'}); renameSync(temp,vault)} finally {rmSync(temp,{force:true})}
    return rows.length
  }
  let count=0
  for (const cookie of rows as Electron.CookiesSetDetails[]) {current(); try {await session.cookies.set(cookie); count++} catch { /* 单条不兼容不阻止其他记录 */ }}
  await session.cookies.flushStore(); return count
}
