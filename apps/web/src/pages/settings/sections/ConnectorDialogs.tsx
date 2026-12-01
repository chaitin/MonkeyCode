/**
 * [INPUT]: 依赖设置仓库的连接器详情、保存与凭证创建接口，以及共享字段校验、ResourceDialog 与请求头编辑器。
 * [OUTPUT]: 导出 ConnectorDialog 和 looksLikeSecret。表单核对保存回执中的 TLS 设置，再提交首份凭证。定义待审时跳过凭证写入。
 * [POS]: 连接器定义编辑器；描述只属于连接器本身，密钥只进凭证。新建请求头认证时一并保存首份个人凭证，已有凭证由 ConnectorAccess 管理。 编辑仅在认证方式或 OAuth 字段改变后提交认证配置。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { resourceEditVersion } from '@monkeyai/protocol/resource-reviews'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { UserConnectorInput } from '@monkeyai/protocol'
import { Field, FieldDescription, FieldError, FieldLabel } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Switch } from '@monkeyai/ui/components/switch'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { useSettings } from '@/features/settings/store'
import { SecretInput } from '@/shared/ui/SecretInput'
import { ResourceDialog, useResourceDetail } from '../ResourceEditor'
import { ResourceTextField } from '../ResourceForm'
import { HeaderEditor, headerRows } from '../HeaderEditor'

// 描述会公开展示。用户把请求头填进描述的典型形态是 “Authorization: …”“Bearer …” 或 “key=长串”，
// 命中时在描述框下提示并阻止保存。只看形态，不看具体服务，避免误伤普通介绍。
const SECRET_PATTERNS = [/\bbearer\s+\S{8,}/i, /\bauthorization\s*[:=]/i, /\b(api[-_ ]?key|token|secret|password)\s*[:=]\s*\S{8,}/i]

export function looksLikeSecret(text: string): boolean {
  return SECRET_PATTERNS.some((pattern) => pattern.test(text))
}

export function ConnectorDialog({ id, onCreated, onClose }: { id: string | null; onCreated?: () => void; onClose: () => void }) {
  const { t } = useTranslation()
  const detail = useResourceDetail('connector', id),
    save = useSettings((s) => s.saveResource),
    refresh = useSettings((s) => s.refreshConnectors),
    createCredential = useSettings((s) => s.createCredential)
  const [form, setForm] = useState({ name: '', description: '', url: '', skipTlsVerify: false, auth: 'none', authorizationUrl: '', tokenUrl: '', clientId: '', scopes: '', secret: '' })
  // 新建时顺手保存的首份凭证：默认给一行 Authorization，填值或删行都行，空值不放行。
  const [headers, setHeaders] = useState(() => headerRows({ Authorization: '' }))
  // 保存回执决定重试使用的 ID 和版本。确认 TLS 设置后才复用整份定义，单独补交凭证。
  const saved = useRef<{ id: string; etag: string; skipTlsVerify: boolean; definition?: string } | null>(null)
  useEffect(() => {
    if (detail.detail) {
      const p = detail.detail.resource
      saved.current = null
      setForm({
        name: p.name,
        description: p.description ?? '',
        url: p.url ?? '',
        skipTlsVerify: p.skip_tls_verify ?? false,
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
  const inlineCredential = !id && form.auth === 'http_header'
  const secretInDescription = looksLikeSecret(form.description)
  const original = detail.detail?.resource
  const originalAuth = original?.authorization_mode === 'none' ? 'none' : original?.authorization_method
  const authChanged = !original || form.auth !== originalAuth
  const oauth = original?.oauth_config
  const oauthChanged = !original || authChanged || form.authorizationUrl !== (oauth?.authorization_url ?? '') || form.tokenUrl !== (oauth?.token_url ?? '') || form.clientId !== (oauth?.client_id ?? '') || form.scopes !== (oauth?.scopes ?? '')
  const keepOAuth = original?.oauth_config_redacted === true && ![form.authorizationUrl, form.tokenUrl, form.clientId, form.scopes].some(value => value.trim())
  return (
    <ResourceDialog review={detail.detail?.resource} memberWrite
      title={t(id ? 'settings.tools.editTitle' : 'settings.tools.addTitle')}
      description={id ? t('settings.tools.connectionEditHint') : undefined}
      onClose={onClose}
      onSaved={id ? undefined : onCreated}
      loading={detail.loading}
      error={detail.error}
      reload={id ? detail.reload : undefined}
      valid={!id || Boolean(detail.detail)}
      validateFields
      onSave={async () => {
        const input: UserConnectorInput = {
          name: form.name,
          description: form.description,
          ...(!original?.url_redacted || form.url.trim() ? { url: form.url.trim() } : {}),
          ...(authChanged && {
            authorization_mode: form.auth === 'none' ? 'none' : 'independent',
            authorization_method: form.auth === 'none' ? null : (form.auth as 'http_header' | 'oauth'),
          }),
        }
        if (form.auth === 'oauth') {
          if (oauthChanged && !keepOAuth) input.oauth_config = { ...original?.oauth_config, authorization_url: form.authorizationUrl.trim(), token_url: form.tokenUrl.trim(), client_id: form.clientId.trim(), scopes: form.scopes.trim() }
          if (form.secret) input.oauth_client_secret = form.secret
        }
        const withCredential = inlineCredential && headers.length > 0
        const definition = JSON.stringify({ ...input, skip_tls_verify: form.skipTlsVerify })
        if (saved.current?.definition !== definition) {
          const previousTls = saved.current?.skipTlsVerify ?? detail.detail?.resource.skip_tls_verify ?? false
          if (form.skipTlsVerify !== previousTls) input.skip_tls_verify = form.skipTlsVerify
          const receipt = await save(
            'connector', input, saved.current?.id ?? id ?? undefined,
            saved.current?.etag ?? resourceEditVersion(detail.detail), withCredential ? 'afterCredential' : undefined,
          )
          if ('approval_id' in receipt) return withCredential ? { ...receipt, reviewHint: t('settings.resources.sharing.credentialDeferred') } : receipt
          const { resource, etag } = receipt
          // 旧 runtime 或服务端可能静默过滤该字段。回执缺字段时，不能认定校验策略已经改变。
          const confirmedTls = resource.skip_tls_verify ?? previousTls
          saved.current = { id: resource.id, etag, skipTlsVerify: confirmedTls }
          if (confirmedTls !== form.skipTlsVerify) {
            // 此分支不会写凭证，补上原本延迟到凭证保存后的目录刷新。
            if (withCredential) void refresh().catch(() => {})
            throw new Error(t('settings.tools.tlsSettingUnconfirmed'))
          }
          saved.current.definition = definition
        }
        if (withCredential) {
          await createCredential(saved.current.id, { name: t('settings.credentials.defaultName'), http_headers: Object.fromEntries(headers.map((row) => [row.key.trim(), row.value])) }, 'background')
        }
      }}
    >
      <ResourceTextField label={t('settings.resources.name')} id="connector-name" value={form.name} maxLength={200} onChange={(event) => setForm({ ...form, name: event.target.value })} />
      <Field data-invalid={secretInDescription || undefined}>
        <FieldLabel htmlFor="connector-description">{t('settings.resources.description')}</FieldLabel>
        <Textarea
          id="connector-description"
          rows={2}
          value={form.description}
          data-field-invalid={secretInDescription || undefined}
          aria-invalid={secretInDescription || undefined}
          aria-describedby={secretInDescription ? 'connector-description-error' : undefined}
          onChange={(event) => setForm({ ...form, description: event.target.value })}
        />
        {secretInDescription && <FieldError id="connector-description-error">{t('settings.tools.descriptionSecret')}</FieldError>}
      </Field>
      <ResourceTextField label={t('settings.tools.url')} id="connector-url" type="url" value={form.url} required={!original?.url_redacted} placeholder={original?.url_redacted ? t('settings.resources.sharing.keepRedacted') : 'https://mcp.example.com/mcp'} onChange={(event) => setForm({ ...form, url: event.target.value })} />
      <Field orientation="horizontal">
        <FieldLabel htmlFor="connector-skip-tls">{t('settings.tools.skipTlsVerify')}</FieldLabel>
        <Switch id="connector-skip-tls" checked={form.skipTlsVerify} onCheckedChange={skipTlsVerify => setForm({ ...form, skipTlsVerify })} />
      </Field>
      <Field>
        <FieldLabel htmlFor="connector-auth">{t('settings.tools.authMethod')}</FieldLabel>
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
          {original?.oauth_config_redacted && <FieldDescription>{t('settings.resources.sharing.keepRedacted')}</FieldDescription>}
          <ResourceTextField label={t('settings.tools.authorizationUrl')} id="connector-authorize" required={!keepOAuth} type="url" value={form.authorizationUrl} onChange={(event) => setForm({ ...form, authorizationUrl: event.target.value })} />
          <ResourceTextField label={t('settings.tools.tokenUrl')} id="connector-token" required={!keepOAuth} type="url" value={form.tokenUrl} onChange={(event) => setForm({ ...form, tokenUrl: event.target.value })} />
          <ResourceTextField label="Client ID" id="connector-client" required={!keepOAuth} value={form.clientId} onChange={(event) => setForm({ ...form, clientId: event.target.value })} />
          <Field>
            <FieldLabel htmlFor="connector-secret">Client Secret</FieldLabel>
            <SecretInput id="connector-secret" value={form.secret} onChange={(event) => setForm({ ...form, secret: event.target.value })} />
            {id && <FieldDescription>{t('settings.models.apiKeyKeep')}</FieldDescription>}
          </Field>
          <Field>
            <FieldLabel htmlFor="connector-scopes">{t('settings.tools.scopes')}</FieldLabel>
            <Input id="connector-scopes" value={form.scopes} onChange={(event) => setForm({ ...form, scopes: event.target.value })} />
          </Field>
        </>
      )}
      {form.auth === 'http_header' &&
        (inlineCredential ? (
          <Field>
            <FieldLabel>{t('settings.credentials.title')}</FieldLabel>
            <HeaderEditor credential idPrefix="connector" rows={headers} onChange={setHeaders} hint={t('settings.tools.inlineCredentialHint')} />
          </Field>
        ) : (
          <FieldDescription data-testid="credentials-managed-hint">{t('settings.tools.credentialsManagedHint')}</FieldDescription>
        ))}
    </ResourceDialog>
  )
}
