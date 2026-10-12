/**
 * [INPUT]: 依赖设置仓库的连接器详情、保存与凭证创建接口，以及 ResourceDialog 表单框架和请求头编辑器。
 * [OUTPUT]: 导出 ConnectorDialog（分“基本信息”“认证设置”两组创建或修改连接器）和 looksLikeSecret（描述里的密钥形态识别）。
 * [POS]: 连接器定义编辑器；描述只属于连接器本身，密钥只进凭证。新建请求头认证时一并保存首份个人凭证，已有凭证由 ConnectorAccess 管理。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { UserConnectorInput } from '@monkeyai/protocol'
import { Field, FieldDescription, FieldError, FieldLabel, FieldLegend, FieldSet } from '@monkeyai/ui/components/field'
import { Input } from '@monkeyai/ui/components/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@monkeyai/ui/components/select'
import { Textarea } from '@monkeyai/ui/components/textarea'
import { useSettings } from '@/features/settings/store'
import { SecretInput } from '@/shared/ui/SecretInput'
import { ResourceDialog, useResourceDetail } from '../ResourceEditor'
import { HeaderEditor, headersValid, type HeaderRow } from '../HeaderEditor'

// 描述会公开展示。用户把请求头填进描述的典型形态是 “Authorization: …”“Bearer …” 或 “key=长串”，
// 命中就按填错位置处理：不让保存，并把人指到凭证区。只看形态，不看具体服务，避免误伤普通介绍。
const SECRET_PATTERNS = [/\bbearer\s+\S{8,}/i, /\bauthorization\s*[:=]/i, /\b(api[-_ ]?key|token|secret|password)\s*[:=]\s*\S{8,}/i]

export function looksLikeSecret(text: string): boolean {
  return SECRET_PATTERNS.some((pattern) => pattern.test(text))
}

export function ConnectorDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const { t } = useTranslation()
  const detail = useResourceDetail('connector', id),
    save = useSettings((s) => s.saveResource),
    createCredential = useSettings((s) => s.createCredential)
  const [form, setForm] = useState({ name: '', description: '', url: '', auth: 'none', authorizationUrl: '', tokenUrl: '', clientId: '', scopes: '', secret: '' })
  // 新建时顺手保存的首份凭证：默认给一行 Authorization，填值或删行都行，空值不放行。
  const [headers, setHeaders] = useState<HeaderRow[]>([{ key: 'Authorization', value: '' }])
  // 连接器已建成但凭证保存失败时，重试只按新版本号更新定义并补凭证，不再重复创建。
  const created = useRef<{ id: string; etag: string } | null>(null)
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
  const inlineCredential = !id && form.auth === 'http_header'
  const secretInDescription = looksLikeSecret(form.description)
  const valid =
    Boolean(form.name.trim()) &&
    /^https?:\/\//.test(form.url.trim()) &&
    !secretInDescription &&
    (form.auth !== 'oauth' || Boolean(form.clientId.trim() && /^https?:\/\//.test(form.authorizationUrl) && /^https?:\/\//.test(form.tokenUrl))) &&
    (!inlineCredential || !headers.length || headersValid(headers)) &&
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
        if (id) {
          await save('connector', input, id, detail.detail?.etag)
          return
        }
        const result = await save('connector', input, created.current?.id, created.current?.etag)
        created.current = { id: result.resource.id, etag: result.etag }
        if (inlineCredential && headers.length) {
          await createCredential(result.resource.id, { name: t('settings.credentials.defaultName'), http_headers: Object.fromEntries(headers.map((row) => [row.key.trim(), row.value])) })
        }
      }}
    >
      <FieldSet className="gap-4">
        <FieldLegend variant="label" className="mb-0 text-xs text-muted-foreground">{t('settings.tools.basicInfo')}</FieldLegend>
        <Field>
          <FieldLabel htmlFor="connector-name">{t('settings.resources.name')}</FieldLabel>
          <Input id="connector-name" value={form.name} maxLength={200} required onChange={(event) => setForm({ ...form, name: event.target.value })} />
        </Field>
        <Field>
          <FieldLabel htmlFor="connector-url">{t('settings.tools.url')}</FieldLabel>
          <Input id="connector-url" value={form.url} placeholder="https://mcp.example.com/mcp" required onChange={(event) => setForm({ ...form, url: event.target.value })} />
        </Field>
        <Field data-invalid={secretInDescription || undefined}>
          <FieldLabel htmlFor="connector-description">{t('settings.resources.description')}</FieldLabel>
          <Textarea
            id="connector-description"
            rows={2}
            value={form.description}
            placeholder={t('settings.tools.descriptionPlaceholder')}
            aria-invalid={secretInDescription || undefined}
            onChange={(event) => setForm({ ...form, description: event.target.value })}
          />
          {secretInDescription ? <FieldError>{t('settings.tools.descriptionSecret')}</FieldError> : <FieldDescription>{t('settings.tools.descriptionHint')}</FieldDescription>}
        </Field>
      </FieldSet>
      <FieldSet className="gap-4">
        <FieldLegend variant="label" className="mb-0 text-xs text-muted-foreground">{t('settings.tools.authentication')}</FieldLegend>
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
              <HeaderEditor idPrefix="connector" rows={headers} onChange={setHeaders} hint={t('settings.tools.inlineCredentialHint')} />
            </Field>
          ) : (
            <FieldDescription data-testid="credentials-managed-hint">{t('settings.tools.credentialsManagedHint')}</FieldDescription>
          ))}
      </FieldSet>
    </ResourceDialog>
  )
}
