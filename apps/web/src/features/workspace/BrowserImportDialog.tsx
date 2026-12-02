import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Clock01Icon, CookieIcon, Key01Icon } from '@hugeicons/core-free-icons'
import { HugeiconsIcon } from '@hugeicons/react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Button } from '@monkeyai/ui/components/button'
import { Switch } from '@monkeyai/ui/components/switch'
import { Checkbox } from '@monkeyai/ui/components/checkbox'
import { SelectField } from '@/shared/ui/SelectField'

type Visit = {url: string; title: string; visited: number}
export function BrowserImportDialog({ profiles, selected, site, onSelect, onClose, onImport, historySource, fileAction }: {
  profiles: { id: string; name: string }[]; selected: string; site: string
  onSelect(value: string): void; onClose(): void; onImport(): void
  historySource?: { account: string; read(): Promise<Visit[]>; visit(url: string): void }
  fileAction?(kind:'passwords'|'cookies'|'use-password'):Promise<number|null>
}) {
  const { t } = useTranslation()
  const [cookies, setCookies] = useState(true)
  const [passwords,setPasswords] = useState(false)
  const [fileCookies,setFileCookies] = useState(false)
  const [history, setHistory] = useState(false)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [visits, setVisits] = useState<Visit[] | null>(null)
  const storage = 'browser.imported-history.v1:' + historySource?.account
  const saved = (): Visit[] => JSON.parse(localStorage.getItem(storage) || '[]')
  const k = 'workspace.browser.cookieImport.'
  const rows = [
    { label: t(k + 'passwords'), icon: Key01Icon, available: !!fileAction, checked: passwords, change: setPasswords, detail: fileAction && t(k+'passwordFile') },
    { label: 'Cookie', icon: CookieIcon, available: true, checked: cookies, change: setCookies, detail: fileCookies ? t(k+'allFileSites') : t(k + 'siteOnly', {site}) },
    { label: t(k + 'history'), icon: Clock01Icon, available: !!historySource, checked: history, change: setHistory, detail: historySource && t(k + 'historyScope') },
  ]
  const confirm = async () => {
    if (!canConfirm) return
    const results:string[]=[]
    if (fileAction && (passwords || cookies && fileCookies)) {
      setBusy(true)
      try {
        for (const kind of ['passwords','cookies'] as const) {
          if (kind==='passwords' ? !passwords : !cookies || !fileCookies) continue
          const count=await fileAction(kind)
          if (count===null) {setNotice([...results,t('common.cancel')].join(' · '));return}
          results.push((kind==='passwords'?t(k+'passwords'):'Cookie')+'：'+count)
        }
        setNotice(results.join(' · '))
      } catch {setNotice([...results,t(k+'fileFailed')].join(' · '));return} finally {setBusy(false)}
    }
    if (history && historySource) {
      setBusy(true)
      try {
        const fresh = await historySource.read()
        const unique = new Map<string, Visit>()
        for (const visit of [...fresh, ...saved()].sort((a,b) => b.visited-a.visited)) if (!unique.has(visit.url)) unique.set(visit.url,visit)
        const next = [...unique.values()].slice(0,1000)
        localStorage.setItem(storage,JSON.stringify(next))
        setNotice([...results,t(k + 'historyDone', {count:fresh.length})].join(' · '))
        if (!cookies) setVisits(next)
      } catch { setNotice(t(k + 'historyFailed')); return } finally { setBusy(false) }
    }
    if (cookies && !fileCookies) onImport()
  }
  const canConfirm=!busy && (cookies || passwords || history) && (!(history || cookies && !fileCookies) || !!selected)
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <DialogContent closeLabel={t('common.close')} className="browser-import-dialog gap-4 sm:max-w-lg">
      <DialogHeader className="gap-1"><DialogTitle className="text-lg">{t(k + 'title')}</DialogTitle><DialogDescription>{t(k + 'description')}</DialogDescription></DialogHeader>
      <div className="flex items-center gap-3 [&_button]:min-w-0 [&_button]:flex-1"><span className="shrink-0 text-muted-foreground">{t(k + 'from')}</span>
        <SelectField menuClassName="browser-import-source-menu" disabled={busy} label={t(k + 'source')} value={selected} placeholder={t(k + 'select')} options={profiles.map(p => ({ value: p.id, label: p.name, group: 'Google Chrome' }))} onChange={onSelect} />
      </div>
      <div className="divide-y rounded-lg border bg-muted/30 px-3">{rows.map(row => <div key={row.label} className="flex items-center gap-3 py-3">
        <HugeiconsIcon icon={row.icon} size={17} className="shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0 flex-1"><span>{row.label}</span>{row.detail && <p className="break-words text-xs text-muted-foreground">{row.detail}</p>}</div>
        {!row.available && <span className="text-xs text-muted-foreground">{t(k + 'unsupported')}</span>}
        <Switch aria-label={row.label} disabled={!row.available || busy} checked={row.checked} onCheckedChange={row.change} />
      </div>)}</div>
      {cookies && fileAction && <label className="flex items-center gap-2 text-xs"><Checkbox aria-label={t(k+'cookieFile')} disabled={busy} checked={fileCookies} onCheckedChange={setFileCookies}/>{t(k+'cookieFile')}</label>}
      {cookies && <p className="text-xs leading-relaxed text-muted-foreground">{t(k + (fileCookies?'allFileSites':'sharedNotice'))}</p>}
      {fileAction && <Button size="sm" variant="ghost" disabled={busy} onClick={async()=>{setBusy(true);try{const r=await fileAction('use-password');if(r!==null)setNotice(t(k+(r?'passwordCopied':'passwordMissing')))}catch{setNotice(t(k+'fileFailed'))}finally{setBusy(false)}}}>{t(k+'usePassword')}</Button>}
      {historySource && <div><Button size="sm" variant="ghost" disabled={busy} onClick={() => { try { setVisits(visits ? null : saved()) } catch { setNotice(t(k + 'historyFailed')) } }}>{t(k + 'viewHistory')}</Button>
        {visits && <div className="max-h-40 overflow-auto rounded border p-2">{!visits.length && t(k + 'historyEmpty')}{visits.map(v => <button type="button" key={v.url} className="block w-full truncate p-1 text-start" title={v.url} onClick={() => { if (/^https?:\/\//i.test(v.url)) { onClose(); historySource.visit(v.url) } }}>{v.title} · {new URL(v.url).hostname}</button>)}</div>}</div>}
      {notice && <p role="status">{notice}</p>}
      <DialogFooter><Button disabled={busy} variant="ghost" size="sm" onClick={onClose}>{t('common.cancel')}</Button><Button size="sm" disabled={!canConfirm} onClick={confirm}>{t(k + 'confirm')}</Button></DialogFooter>
    </DialogContent>
  </Dialog>
}
