/**
 * [INPUT]: 依赖设备名称、目录上报版本、桌面发行版本、共享弹窗与系统剪贴板。
 * [OUTPUT]: 从新版标签打开目标设备的升级说明，提供可复制的管理员命令及两种安装模式的停启步骤。
 * [POS]: 设备列表的独立 runtime 升级指引。命令由用户在目标 Linux 设备执行。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CodeSnippet } from '@/shared/ui/CodeSnippet'
import { Button } from '@monkeyai/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@monkeyai/ui/components/dialog'

const upgradeCommand = 'sudo monkeyai-runtime upgrade'

export function RuntimeUpgradeGuide({ name, installed, version }: { name: string; installed: string; version: string }) {
  const { t } = useTranslation()
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const copy = async () => {
    try { await navigator.clipboard.writeText(upgradeCommand); setCopyState('copied') }
    catch { setCopyState('failed') }
  }
  return <Dialog onOpenChange={open => { if (open) setCopyState('idle') }}>
    <DialogTrigger className="shrink-0 cursor-pointer rounded-md bg-primary-text/8 px-1.5 py-0.5 text-xs font-medium text-primary-text hover:bg-primary-text/15 focus-visible:outline-2" title={t('settings.devices.runtimeGuide.hint', { version })}
      aria-label={t('settings.devices.runtimeGuide.open', { name })}>{t('settings.devices.runtimeGuide.label')}</DialogTrigger>
    <DialogContent closeLabel={t('settings.common.close')}>
      <DialogHeader>
        <DialogTitle>{t('settings.devices.runtimeGuide.title', { name })}</DialogTitle>
        <DialogDescription>{t('settings.devices.runtimeGuide.versions', { installed, version })}</DialogDescription>
      </DialogHeader>
      <div className="space-y-3">
        <p>{t('settings.devices.runtimeGuide.terminal', { name })}</p>
        <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
          <li>{t('settings.devices.runtimeGuide.systemd')}</li>
          <li>{t('settings.devices.runtimeGuide.manual')}</li>
        </ul>
        <CodeSnippet language="bash" title="Shell" code={upgradeCommand} compact copyAction={
          <Button size="xs" variant="ghost" onClick={() => { void copy() }}><span role="status">{t(copyState === 'copied' ? 'settings.devices.install.copied' : 'settings.devices.runtimeGuide.copy')}</span></Button>
        } />
        {copyState === 'failed' && <p role="alert">{t('settings.devices.runtimeGuide.copyFailed')}</p>}
      </div>
      <p className="text-sm text-muted-foreground">{t('settings.devices.runtimeGuide.source')}</p>
    </DialogContent>
  </Dialog>
}
