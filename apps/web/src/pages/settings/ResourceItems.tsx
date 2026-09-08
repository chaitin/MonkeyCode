import { useTranslation } from 'react-i18next'
import { HugeiconsIcon } from '@hugeicons/react'
import { BookOpen01Icon, Shield01Icon, SparklesIcon } from '@hugeicons/core-free-icons'
import { Badge } from '@monkeyai/ui/components/badge'
import { Item, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@monkeyai/ui/components/item'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@monkeyai/ui/components/table'
import type { ServerConnector, ServerExpert, ServerResource, ServerSkill } from '@/features/settings/store'

// 服务器目录中的资源只展示信息，不复用本机资源的写入操作。
export function RuleItems({ items }: { items: readonly ServerResource[] }) {
  const { t } = useTranslation()
  if (!items.length) return null
  return (
    <ItemGroup className="gap-1">
      {items.map((rule) => (
        <Item key={rule.id} size="sm" variant="outline">
          <ItemMedia variant="icon"><HugeiconsIcon icon={Shield01Icon} size={16} /></ItemMedia>
          <ItemContent>
            <ItemTitle>
              {rule.name}
              {rule.required && <Badge variant="secondary" className="ml-2">{t('settings.rules.required')}</Badge>}
            </ItemTitle>
            {rule.description && <ItemDescription>{rule.description}</ItemDescription>}
          </ItemContent>
        </Item>
      ))}
    </ItemGroup>
  )
}

export function SkillItems({ items }: { items: readonly ServerSkill[] }) {
  const { t } = useTranslation()
  if (!items.length) return null
  return (
    <ItemGroup className="gap-2">
      {items.map((skill) => (
        <Item key={skill.id} variant="outline">
          <ItemMedia variant="icon"><HugeiconsIcon icon={BookOpen01Icon} size={16} /></ItemMedia>
          <ItemContent>
            <ItemTitle>
              {skill.name}
              {skill.tags.map((tag) => <Badge key={tag.id} variant="secondary" className="ml-2">{tag.name}</Badge>)}
              {!skill.ready && <Badge variant="destructive" className="ml-2">{t('settings.skills.notDownloaded')}</Badge>}
            </ItemTitle>
            {skill.description && <ItemDescription>{skill.description}</ItemDescription>}
          </ItemContent>
        </Item>
      ))}
    </ItemGroup>
  )
}

export function ExpertItems({ items }: { items: readonly ServerExpert[] }) {
  const { t } = useTranslation()
  if (!items.length) return null
  return (
    <ItemGroup className="gap-2">
      {items.map((expert) => (
        <Item key={expert.id} variant="outline">
          <ItemMedia variant="icon"><HugeiconsIcon icon={SparklesIcon} size={16} /></ItemMedia>
          <ItemContent>
            <ItemTitle>
              {expert.name}
              {!expert.available && <Badge variant="destructive" className="ml-2">{t('settings.experts.unavailable')}</Badge>}
            </ItemTitle>
            <ItemDescription>{expert.description || expert.prompt.slice(0, 120)}{expert.skills.length ? ' · ' + expert.skills.join(', ') : ''}</ItemDescription>
          </ItemContent>
        </Item>
      ))}
    </ItemGroup>
  )
}

export function ConnectorItems({ items }: { items: readonly ServerConnector[] }) {
  const { t } = useTranslation()
  if (!items.length) return null
  return (
    <>
      <div className="rounded-md border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('settings.tools.name')}</TableHead>
              <TableHead>{t('settings.tools.auth')}</TableHead>
              <TableHead>{t('settings.tools.toolsCount')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((connector) => (
              <TableRow key={connector.id}>
                <TableCell className="font-medium">
                  {connector.name}
                  {connector.provider_identifier && <code className="ml-2 text-xs text-muted-foreground">{connector.provider_identifier}</code>}
                </TableCell>
                <TableCell>
                  <Badge variant={connector.authorization_status === 'authorization_required' ? 'destructive' : 'secondary'}>
                    {t('settings.tools.authStatus.' + connector.authorization_status, { defaultValue: connector.authorization_status })}
                  </Badge>
                </TableCell>
                <TableCell className="text-muted-foreground">{connector.tools.length}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <p className="text-xs text-muted-foreground">{t('settings.tools.connectorsHint')}</p>
    </>
  )
}
