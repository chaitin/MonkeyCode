import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { ArrowDown01Icon, Globe02Icon } from '@hugeicons/core-free-icons'
import type { StoredMessage } from '@monkeyai/protocol'
import { isSourceFavicon } from '@monkeyai/protocol/browser'
import { useMemo, useState } from 'react'
import './search-sources.css'

type Source = { title: string; url: string; site: string; favicon?: string }

const previewCount = 3
const siteKey = (site: string) => site.startsWith('www.') ? site.slice(4) : site

function SiteMark({ site, favicon, onIconError }: Pick<Source, 'site' | 'favicon'> & { onIconError?: (icon: string) => void }) {
  const [failed, setFailed] = useState<string>()
  return <span className="source-site-mark" aria-hidden="true" title={siteKey(site)}>
    {favicon && favicon !== failed ? <img key={favicon} src={favicon} alt="" onError={() => { setFailed(favicon); onIconError?.(favicon) }} /> : <HugeiconsIcon icon={Globe02Icon} size={13} />}
  </span>
}

function SiteStack({ sources, limit, iconsOnly = false }: { sources: Source[]; limit: number; iconsOnly?: boolean }) {
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set())
  const sites = new Map<string, Source>()
  for (const source of sources) {
    if (iconsOnly && (!source.favicon || failed.has(source.favicon))) continue
    const key = siteKey(source.site)
    if (!sites.has(key) || (!sites.get(key)?.favicon && source.favicon)) sites.set(key, source)
  }
  if (!sites.size) return null
  const dropFailed = iconsOnly ? (icon: string) => setFailed(previous => new Set([...previous, icon])) : undefined
  return <span className="source-site-stack" aria-hidden="true">{[...sites].slice(0, limit).map(([key, source]) => <SiteMark key={key} site={source.site} favicon={source.favicon} onIconError={dropFailed} />)}</span>
}

export function SearchSources({ sources: records, onOpenBrowser }: { sources: NonNullable<StoredMessage['searchSources']>; onOpenBrowser?: (url: string) => void }) {
  const { t } = useTranslation()
  const [showAll, setShowAll] = useState(false)
  const sources = useMemo(() => {
    const unique = new Map<string, Source>()
    for (const hit of records) {
      if (typeof hit?.url !== 'string') continue
      let url: URL
      try { url = new URL(hit.url) } catch { continue }
      if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || unique.has(url.href)) continue
      const site = url.hostname
      unique.set(url.href, { title: typeof hit.title === 'string' && hit.title.trim() || site, url: url.href, site, favicon: isSourceFavicon(hit.favicon) ? hit.favicon : undefined })
    }
    return [...unique.values()]
  }, [records])
  if (!sources.length) return null
  const remaining = sources.slice(previewCount)
  return <details className="reply-sources" onToggle={event => { if (!event.currentTarget.open) setShowAll(false) }}>
    <summary className="reply-sources-summary">
      <span className="reply-sources-globe"><HugeiconsIcon icon={Globe02Icon} size={14} aria-hidden="true" /></span>
      <span>{t('browserControl.searchSources', { count: sources.length })}</span>
      <SiteStack sources={sources} limit={4} iconsOnly />
      <HugeiconsIcon icon={ArrowDown01Icon} size={13} aria-hidden="true" className="reply-sources-chevron" />
    </summary>
    <ul className="reply-source-grid">
      {(showAll ? sources : sources.slice(0, previewCount)).map((source, index) => <li key={source.url}>
        <a href={source.url} target="_blank" rel="noopener noreferrer" title={source.title + ' · ' + source.url} className="reply-source-tile" onClick={event => {
          if (!onOpenBrowser || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
          event.preventDefault(); onOpenBrowser(source.url)
        }}>
          <span className="reply-source-title">{source.title}</span>
          <span className="reply-source-site"><SiteMark site={source.site} favicon={source.favicon} /><span className="truncate">{siteKey(source.site)}</span><span className="reply-source-index" aria-hidden="true">{index + 1}</span></span>
        </a>
      </li>)}
      {remaining.length > 0 && <li key="more"><button type="button" className="reply-source-tile reply-source-more" aria-expanded={showAll} onClick={() => setShowAll(value => !value)}>
        <SiteStack sources={remaining} limit={3} />
        <span>{showAll ? t('browserControl.fewerSources') : t('browserControl.moreSources', { count: remaining.length })}</span>
      </button></li>}
    </ul>
  </details>
}
