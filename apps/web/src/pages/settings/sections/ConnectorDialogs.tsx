/**
 * [INPUT]: 依赖设置仓库的连接器详情与保存接口，以及 ResourceDialog 表单框架。
 * [OUTPUT]: 导出 ConnectorDialog，创建或修改连接地址与认证方式。
 * [POS]: 连接器定义编辑器；个人访问凭证由 ConnectorAccess 单独配置。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { UserConnectorInput } from '@monkeyai/protocol'
import { Field, FieldDescription, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { useSettings } from '@/features/settings/store'
import { ResourceDialog, useResourceDetail } from '../ResourceEditor'

export function ConnectorDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { t } = useTranslation()
  const detail = useResourceDetail('connector', id),
    save = useSettings((s) => s.saveResource)
  const [form, setForm] = useState({ name: '', description: '', url: '', auth: 'none', authorizationUrl: '', tokenUrl: '', clientId: '', scopes: '', secret: '' })
  useEffect(() => {
    if (detail.detail) {
      const p = detail.detail.resource
      setForm({
        name: p.name,
        description: p.description ?? '',
        url: p.url,
        auth: p.authorization_mode === 'none' ? 'none' : (p.authorization_method ?? 'http_header'),
        authorizationUrl: p.oauth_config?.authorization_url ?? '',
        tokenUrl: p.oauth_config?.token_url ?? '',
        clientId: p.oauth_config?.client_id ?? '',
        scopes: p.oauth_config?.scopes ?? '',
        secret: '',
      })
    }
  }, [detail.detail])
  const authItems = { none: t('settings.tools.noAuth'), http_header: t('settings.tools.headerAuth'), oauth: 'OAuth' }
  const valid =
    Boolean(form.name.trim()) &&
    /^https?:\/\//.test(form.url.trim()) &&
    (form.auth !== 'oauth' || Boolean(form.clientId.trim() && /^https?:\/\//.test(form.authorizationUrl) && /^https?:\/\//.test(form.tokenUrl))) &&
    (!id || Boolean(detail.detail))
  return (
    <ResourceDialog
      title={t(id ? 'settings.tools.editTitle' : 'settings.tools.addTitle')}
      description={id ? t('settings.tools.connectionEditHint') : undefined}
      onClose={onClose}
      loading={detail.loading}
      error={detail.error}
      reload={id ? detail.reload : undefined}
      valid={valid}
      onSave={async () => {
        const input: UserConnectorInput = {
          name: form.name,
          description: form.description,
          url: form.url.trim(),
          authorization_mode: form.auth === 'none' ? 'none' : 'independent',
          authorization_method: form.auth === 'none' ? null : (form.auth as 'http_header' | 'oauth'),
        }
        if (form.auth === 'oauth') {
          input.oauth_config = { authorization_url: form.authorizationUrl.trim(), token_url: form.tokenUrl.trim(), client_id: form.clientId.trim(), scopes: form.scopes.trim() }
          if (form.secret) input.oauth_client_secret = form.secret
        }
        await save('connector', input, id ?? undefined, detail.detail?.etag)
      }}
    >
      <Field>
        <FieldLabel htmlFor="connector-name">{t('settings.resources.name')}</FieldLabel>
        <Input id="connector-name" value={form.name} maxLength={200} required onChange={(event) => setForm({ ...form, name: event.target.value })} />
      </Field>
      <Field>
        <FieldLabel htmlFor="connector-url">{t('settings.tools.url')}</FieldLabel>
        <Input id="connector-url" value={form.url} placeholder="https://mcp.example.com/mcp" required onChange={(event) => setForm({ ...form, url: event.target.value })} />
      </Field>
      <Field>
        <FieldLabel htmlFor="connector-auth">{t('settings.tools.authentication')}</FieldLabel>
        <Select
          items={authItems}
          value={form.auth}
          onValueChange={(value) => {
            if (value) setForm({ ...form, auth: String(value) })
          }}
        >
          <SelectTrigger id="connector-auth">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(authItems).map(([value, label]) => (
              <SelectItem key={value} value={value}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      {form.auth === 'oauth' && (
        <>
          <Field>
            <FieldLabel htmlFor="connector-authorize">{t('settings.tools.authorizationUrl')}</FieldLabel>
            <Input id="connector-authorize" value={form.authorizationUrl} required onChange={(event) => setForm({ ...form, authorizationUrl: event.target.value })} />
          </Field>
          <Field>
            <FieldLabel htmlFor="connector-token">{t('settings.tools.tokenUrl')}</FieldLabel>
            <Input id="connector-token" value={form.tokenUrl} required onChange={(event) => setForm({ ...form, tokenUrl: event.target.value })} />
          </Field>
          <Field>
            <FieldLabel htmlFor="connector-client">Client ID</FieldLabel>
            <Input id="connector-client" value={form.clientId} required onChange={(event) => setForm({ ...form, clientId: event.target.value })} />
          </Field>
          <Field>
            <FieldLabel htmlFor="connector-secret">Client Secret</FieldLabel>
            <Input id="connector-secret" type="password" autoComplete="new-password" value={form.secret} onChange={(event) => setForm({ ...form, secret: event.target.value })} />
            {id && <FieldDescription>{t('settings.models.apiKeyKeep')}</FieldDescription>}
          </Field>
          <Field>
            <FieldLabel htmlFor="connector-scopes">{t('settings.tools.scopes')}</FieldLabel>
            <Input id="connector-scopes" value={form.scopes} onChange={(event) => setForm({ ...form, scopes: event.target.value })} />
          </Field>
        </>
      )}
      <Field>
        <FieldLabel htmlFor="connector-description">{t('settings.resources.description')}</FieldLabel>
        <Textarea id="connector-description" rows={2} value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} />
      </Field>
    </ResourceDialog>
  )
}
