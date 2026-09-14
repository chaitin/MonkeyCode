import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { McpServerIcon } from '@hugeicons/core-free-icons'
import { Field, FieldDescription, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { useSettings, type McpServer } from '@/features/settings/store'
import { ResourceToggle } from '@/features/settings/ResourceToggle'
import { ResourceActions, ResourceDialog } from '../ResourceEditor'
import { ResourceCreateButton, ResourceList, ResourceRow } from '../ResourceList'
import { SectionHint, SectionLoading, useSettingsData } from '../shared'

const kvToText = (o?: Record<string, string>, sep = '=') =>
  Object.entries(o ?? {})
    .map(([k, v]) => `${k}${sep}${v}`)
    .join('\n')
/** 运行时不回传已保存的值，只列出有值的键：预填成空值行，留空表示保留原值，删掉整行表示删除 */
const maskedText = (values: Record<string, string> | undefined, masked: string[] | undefined, sep: string) => {
  const merged: Record<string, string> = { ...(values ?? {}) }
  for (const key of masked ?? []) if (!(key in merged)) merged[key] = ''
  return kvToText(merged, sep)
}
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
  const [editing, setEditing] = useState<{ server: McpServer | null } | null>(null),
    [deleting, setDeleting] = useState<McpServer | null>(null)
  if (loading && !config) return <SectionLoading />
  if (!config) return <SectionHint>{error ?? t('settings.common.loadError')}</SectionHint>
  const servers = config.mcp
  return (
    <div className="space-y-4">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <p className="text-xs text-muted-foreground">{t('settings.tools.localHint')}</p>
        <ResourceCreateButton label={t('settings.tools.addLocal')} onClick={() => setEditing({ server: null })} />
      </div>
      <ResourceList>
        {servers.map((server) => (
          <ResourceRow
            key={server.name}
            icon={McpServerIcon}
            name={server.name}
            badges={<ResourceToggle id={'mcp/' + server.name} name={server.name} defaultEnabled={server.enabled !== false} />}
            description={server.transport === 'stdio' ? server.command : server.url}
            metadata={t(server.transport === 'stdio' ? 'settings.tools.stdio' : 'settings.tools.http')}
            onOpen={() => setEditing({ server })}
            actions={<ResourceActions name={server.name} onEdit={() => setEditing({ server })} onDelete={() => setDeleting(server)} />}
          />
        ))}
      </ResourceList>
      {editing && (
        <ServerDialog
          key={editing.server?.name ?? 'new'}
          server={editing.server}
          onClose={() => setEditing(null)}
          onSave={(server) => save(editing.server ? servers.map((item) => (item.name === editing.server!.name ? server : item)) : [...servers, server])}
        />
      )}
      {deleting && (
        <ResourceDialog
          title={t('settings.resources.deleteTitle', { name: deleting.name })}
          description={t('settings.tools.deleteLocalHint')}
          destructive
          onClose={() => setDeleting(null)}
          onSave={() => save(servers.filter((item) => item.name !== deleting.name))}
        />
      )}
    </div>
  )
}

function ServerDialog({ server, onClose, onSave }: { server: McpServer | null; onClose: () => void; onSave: (server: McpServer) => Promise<void> }) {
  const { t } = useTranslation()
  const [name, setName] = useState(server?.name ?? '')
  const [transport, setTransport] = useState<McpServer['transport']>(server?.transport ?? 'stdio')
  const [command, setCommand] = useState(server?.command ?? '')
  const [args, setArgs] = useState((server?.args ?? []).join(' '))
  const [env, setEnv] = useState(maskedText(server?.env, server?.maskedKeys?.env, '=')),
    [url, setUrl] = useState(server?.url ?? ''),
    [headers, setHeaders] = useState(maskedText(server?.headers, server?.maskedKeys?.headers, ': '))
  const maskedEnv = Boolean(server?.maskedKeys?.env?.length), maskedHeaders = Boolean(server?.maskedKeys?.headers?.length)
  const TRANSPORTS = { stdio: t('settings.tools.stdio'), 'streamable-http': t('settings.tools.http') }
  const nameValid = Boolean(name.trim()) && !/[\s/]/.test(name.trim()) && !name.includes('__')
  const valid = nameValid && (transport === 'stdio' ? Boolean(command.trim()) : /^https?:\/\//.test(url.trim()))
  return (
    <ResourceDialog
      title={t(server ? 'settings.tools.editTitle' : 'settings.tools.addLocal')}
      successText={t('settings.liveResources.saved')}
      onClose={onClose}
      valid={valid}
      onSave={() =>
        onSave(
          transport === 'stdio'
            ? { ...(server?.tool_filter ? { tool_filter: server.tool_filter } : {}), ...(server?.tool_states ? { tool_states: server.tool_states } : {}), ...(server?.enabled === undefined ? {} : { enabled: server.enabled }), name: name.trim(), transport, command: command.trim(), args: args.trim() ? args.trim().split(/\s+/) : undefined, env: textToKv(env, '=') }
            : { ...(server?.tool_filter ? { tool_filter: server.tool_filter } : {}), ...(server?.tool_states ? { tool_states: server.tool_states } : {}), ...(server?.enabled === undefined ? {} : { enabled: server.enabled }), name: name.trim(), transport, url: url.trim(), headers: textToKv(headers, ':') },
        )
      }
    >
      <div className="grid grid-cols-2 gap-4">
        <Field>
          <FieldLabel htmlFor="s-name">{t('settings.tools.name')}</FieldLabel>
          <Input id="s-name" value={name} aria-invalid={Boolean(name) && !nameValid} onChange={(e) => setName(e.target.value)} />
          <FieldDescription>{t('settings.liveResources.serverNameHint')}</FieldDescription>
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
            {maskedEnv && <FieldDescription data-testid="masked-env-hint">{t('settings.tools.maskedHint')}</FieldDescription>}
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
            {maskedHeaders && <FieldDescription data-testid="masked-headers-hint">{t('settings.tools.maskedHint')}</FieldDescription>}
          </Field>
        </>
      )}
    </ResourceDialog>
  )
}
