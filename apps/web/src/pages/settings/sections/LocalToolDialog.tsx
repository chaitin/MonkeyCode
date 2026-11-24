/**
 * [INPUT]: 依赖本地 MCP 配置、调用方保存接口、共享字段校验、请求头编辑器与连接测试。
 * [OUTPUT]: 导出 LocalToolDialog，编辑本地连接参数，创建成功后通知列表。
 * [POS]: 本机连接器的保存与测试共用参数。运行时按名称恢复密钥，改名后须补填或移除仍引用旧值的字段。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Field, FieldDescription, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Switch } from '@monkeyai/ui/components/switch'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { type McpServer } from '@/features/settings/store'
import { ResourceDialog } from '../ResourceEditor'
import { ResourceTextField, resourceUrlIssue } from '../ResourceForm'
import { HeaderEditor, headerRows, headersValid } from '../HeaderEditor'
import { LocalMcpTestPanel } from './ConnectionTest'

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

export function LocalToolDialog({ server, onCreated, onClose, onSave }: { server: McpServer | null; onCreated?: () => void; onClose: () => void; onSave: (server: McpServer) => Promise<void> }) {
  const { t } = useTranslation()
  const [name, setName] = useState(server?.name ?? '')
  const [transport, setTransport] = useState<McpServer['transport']>(server?.transport ?? 'stdio')
  const [skipTlsVerify, setSkipTlsVerify] = useState(server?.tls_insecure_skip_verify)
  const [command, setCommand] = useState(server?.command ?? '')
  const [args, setArgs] = useState((server?.args ?? []).join(' '))
  const [env, setEnv] = useState(maskedText(server?.env, server?.maskedKeys?.env, '=')),
    [url, setUrl] = useState(server?.url ?? ''),
    [headers, setHeaders] = useState(() => headerRows(server?.headers, server?.maskedKeys?.headers))
  const maskedEnvKeys = server?.maskedKeys?.env ?? [], maskedHeaderKeys = server?.maskedKeys?.headers ?? []
  const TRANSPORTS = { stdio: t('settings.tools.stdio'), 'streamable-http': t('settings.tools.http') }
  const nameValid = Boolean(name.trim()) && !/[\s/]/.test(name.trim()) && !name.includes('__')
  /** 保存和测试用同一份对象：测的就是将要保存的内容。空值的 header/env 由运行时用已保存的值补齐 */
  const compose = (): McpServer => {
    const kept = { ...(server?.tool_filter ? { tool_filter: server.tool_filter } : {}), ...(server?.tool_states ? { tool_states: server.tool_states } : {}), ...(server?.enabled === undefined ? {} : { enabled: server.enabled }) }
    if (transport === 'stdio') {
      return { ...kept, name: name.trim(), transport, command: command.trim(), args: args.trim() ? args.trim().split(/\s+/) : undefined, env: textToKv(env, '=') }
    }
    return {
      ...kept, name: name.trim(), transport, url: url.trim(),
      ...(skipTlsVerify === undefined ? {} : { tls_insecure_skip_verify: skipTlsVerify }),
      headers: headers.length ? Object.fromEntries(headers.map((row) => [row.key.trim(), row.value.trim()])) : undefined,
    }
  }
  const draft = compose()
  const renamed = Boolean(server && draft.name !== server.name)
  const hasOldSecrets = renamed && (transport === 'stdio'
    ? maskedEnvKeys.some(key => draft.env?.[key] === '')
    : maskedHeaderKeys.some(key => draft.headers?.[key] === ''))
  const nameIssue = !nameValid ? t('settings.liveResources.serverNameHint') : hasOldSecrets ? t('settings.tools.renameMaskedValues') : undefined
  const valid = !nameIssue && (transport === 'stdio' ? Boolean(command.trim()) : Boolean(url.trim()) && !resourceUrlIssue(url) && headersValid(headers, maskedHeaderKeys))
  return (
    <ResourceDialog
      title={t(server ? 'settings.tools.editTitle' : 'settings.tools.addLocal')}
      successText={t('settings.liveResources.saved')}
      onClose={onClose}
      onSaved={server ? undefined : onCreated}
      validateFields
      onSave={() => onSave(draft)}
    >
      <div className="grid grid-cols-2 gap-4">
        <ResourceTextField label={t('settings.tools.name')} id="s-name" value={name} immediate={Boolean(name)} issue={nameIssue}
          hint={t('settings.liveResources.serverNameHint')} onChange={e => setName(e.target.value)} />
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
          <ResourceTextField label={t('settings.tools.command')} id="s-cmd" value={command} placeholder="npx" onChange={(e) => setCommand(e.target.value)} />
          <Field>
            <FieldLabel htmlFor="s-args">{t('settings.tools.args')}</FieldLabel>
            <Input id="s-args" value={args} placeholder="-y @modelcontextprotocol/server-filesystem /tmp" onChange={(e) => setArgs(e.target.value)} />
            <FieldDescription>{t('settings.tools.argsHint')}</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="s-env">{t('settings.tools.env')}</FieldLabel>
            <Textarea id="s-env" value={env} className="font-mono text-xs" rows={3} onChange={(e) => setEnv(e.target.value)} />
            <FieldDescription>{t('settings.tools.envHint')}</FieldDescription>
            {!renamed && maskedEnvKeys.length > 0 && <FieldDescription data-testid="masked-env-hint">{t('settings.tools.maskedHint')}</FieldDescription>}
          </Field>
        </>
      ) : (
        <>
          <ResourceTextField label={t('settings.tools.url')} id="s-url" type="url" value={url} placeholder="https://mcp.example.com/db" onChange={(e) => setUrl(e.target.value)} />
          <Field orientation="horizontal">
            <FieldLabel htmlFor="s-skip-tls">{t('settings.tools.skipTlsVerify')}</FieldLabel>
            <Switch id="s-skip-tls" checked={skipTlsVerify ?? false} onCheckedChange={setSkipTlsVerify} />
          </Field>
          <Field>
            <FieldLabel>{t('settings.tools.headers')}</FieldLabel>
            <HeaderEditor idPrefix="s" rows={headers} onChange={setHeaders} masked={renamed ? [] : maskedHeaderKeys} hint={t('settings.tools.headersHint')} />
            {!renamed && maskedHeaderKeys.length > 0 && <FieldDescription data-testid="masked-headers-hint">{t('settings.tools.maskedHint')}</FieldDescription>}
          </Field>
        </>
      )}
      <LocalMcpTestPanel server={draft} valid={valid} />
    </ResourceDialog>
  )
}
