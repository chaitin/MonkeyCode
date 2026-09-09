import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { Delete02Icon, Edit02Icon } from '@hugeicons/core-free-icons'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { useSettings, type McpServer } from '@/features/settings/store'
import { SectionHint, SectionLoading, runSave, useSettingsData } from '../shared'

const kvToText = (o?: Record<string, string>, sep = '=') =>
  Object.entries(o ?? {})
    .map(([k, v]) => `${k}${sep}${v}`)
    .join('\n')
const textToKv = (text: string, sep: '=' | ':'): Record<string, string> | undefined => {
  const out: Record<string, string> = {}
  for (const line of text.split('\n')) {
    const i = line.indexOf(sep)
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim()
  }
  return Object.keys(out).length ? out : undefined
}

export function LocalToolsSection() {
  const { t } = useTranslation()
  const { config, loading, error } = useSettingsData()
  const save = useSettings((s) => s.saveMcp)
  const [editing, setEditing] = useState<{ server: McpServer | null } | null>(null)
  if (loading) return <SectionLoading />
  if (!config) return <SectionHint>{error ?? t('settings.common.loadError')}</SectionHint>
  const servers = config.mcp
  const persist = (list: McpServer[]) => runSave(() => save(list), t('settings.common.savedNextSession'))
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">{t('settings.tools.localHint')}</p>
        <Button size="sm" variant="outline" onClick={() => setEditing({ server: null })}>
          {t('settings.tools.addLocal')}
        </Button>
      </div>
      <div className="divide-y">
        {servers.map((server) => (
          <div key={server.name} className="flex items-center gap-3 py-3 text-sm">
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{server.name}</p>
              <p className="truncate text-xs text-muted-foreground">{server.transport === 'stdio' ? [server.command, ...(server.args ?? [])].join(' ') : server.url}</p>
            </div>
            <Button size="icon-sm" variant="ghost" aria-label={t('settings.common.edit')} onClick={() => setEditing({ server })}>
              <HugeiconsIcon icon={Edit02Icon} size={15} />
            </Button>
            <Button size="icon-sm" variant="ghost" aria-label={t('settings.common.remove')} onClick={() => void persist(servers.filter((item) => item.name !== server.name))}>
              <HugeiconsIcon icon={Delete02Icon} size={15} />
            </Button>
          </div>
        ))}
      </div>
      {editing && (
        <ServerDialog
          server={editing.server}
          onClose={() => setEditing(null)}
          onSave={async (server) => {
            const next = editing.server ? servers.map((item) => (item.name === editing.server!.name ? server : item)) : [...servers, server]
            if (await persist(next)) setEditing(null)
          }}
        />
      )}
    </div>
  )
}

function ServerDialog({ server, onClose, onSave }: { server: McpServer | null; onClose: () => void; onSave: (s: McpServer) => Promise<void> }) {
  const { t } = useTranslation()
  const [name, setName] = useState(server?.name ?? '')
  const [transport, setTransport] = useState<McpServer['transport']>(server?.transport ?? 'stdio')
  const [command, setCommand] = useState(server?.command ?? '')
  const [args, setArgs] = useState((server?.args ?? []).join(' '))
  const [env, setEnv] = useState(kvToText(server?.env))
  const [url, setUrl] = useState(server?.url ?? '')
  const [headers, setHeaders] = useState(kvToText(server?.headers, ': '))
  const [busy, setBusy] = useState(false)
  const TRANSPORTS = { stdio: t('settings.tools.stdio'), 'streamable-http': t('settings.tools.http') }
  const valid = name.trim() !== '' && (transport === 'stdio' ? command.trim() !== '' : /^https?:\/\//.test(url.trim()))

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[calc(100svh-2rem)] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t(server ? 'settings.tools.editTitle' : 'settings.tools.addTitle')}</DialogTitle>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (!valid) return
            setBusy(true)
            const s: McpServer =
              transport === 'stdio'
                ? { name: name.trim(), transport, command: command.trim(), args: args.trim() ? args.trim().split(/\s+/) : undefined, env: textToKv(env, '=') }
                : { name: name.trim(), transport, url: url.trim(), headers: textToKv(headers, ':') }
            void onSave(s).finally(() => setBusy(false))
          }}
        >
          <FieldGroup>
            <div className="grid grid-cols-2 gap-4">
              <Field>
                <FieldLabel htmlFor="s-name">{t('settings.tools.name')}</FieldLabel>
                <Input id="s-name" value={name} onChange={(e) => setName(e.target.value)} />
              </Field>
              <Field>
                <FieldLabel htmlFor="s-transport">{t('settings.tools.transport')}</FieldLabel>
                <Select items={TRANSPORTS} value={transport} onValueChange={(v) => v && setTransport(v as McpServer['transport'])}>
                  <SelectTrigger id="s-transport">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="stdio">{TRANSPORTS.stdio}</SelectItem>
                    <SelectItem value="streamable-http">{TRANSPORTS['streamable-http']}</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
            </div>
            {transport === 'stdio' ? (
              <>
                <Field>
                  <FieldLabel htmlFor="s-cmd">{t('settings.tools.command')}</FieldLabel>
                  <Input id="s-cmd" value={command} placeholder="npx" onChange={(e) => setCommand(e.target.value)} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="s-args">{t('settings.tools.args')}</FieldLabel>
                  <Input id="s-args" value={args} placeholder="-y @modelcontextprotocol/server-filesystem /tmp" onChange={(e) => setArgs(e.target.value)} />
                  <FieldDescription>{t('settings.tools.argsHint')}</FieldDescription>
                </Field>
                <Field>
                  <FieldLabel htmlFor="s-env">{t('settings.tools.env')}</FieldLabel>
                  <Textarea id="s-env" value={env} className="font-mono text-xs" rows={3} onChange={(e) => setEnv(e.target.value)} />
                  <FieldDescription>{t('settings.tools.envHint')}</FieldDescription>
                </Field>
              </>
            ) : (
              <>
                <Field>
                  <FieldLabel htmlFor="s-url">{t('settings.tools.url')}</FieldLabel>
                  <Input id="s-url" value={url} placeholder="https://mcp.example.com/db" onChange={(e) => setUrl(e.target.value)} />
                </Field>
                <Field>
                  <FieldLabel htmlFor="s-headers">{t('settings.tools.headers')}</FieldLabel>
                  <Textarea id="s-headers" value={headers} className="font-mono text-xs" rows={3} onChange={(e) => setHeaders(e.target.value)} />
                  <FieldDescription>{t('settings.tools.headersHint')}</FieldDescription>
                </Field>
              </>
            )}
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('settings.common.cancel')}
            </Button>
            <Button type="submit" disabled={!valid || busy}>
              {t(busy ? 'settings.common.saving' : 'settings.common.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
