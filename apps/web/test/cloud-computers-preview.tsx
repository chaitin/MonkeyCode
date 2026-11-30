/**
 * [INPUT]: 依赖真实设备页、云电脑服务、主题样式与共享设置导航；注入内存控制面及宿主替身。
 * [OUTPUT]: 提供云电脑多状态、镜像、新版与操作记录场景。十语样例包含分页实例、六位小数单价和已付费截止时间。
 * [POS]: 云电脑浏览器验收夹具；请求使用独立预览账号，创建与启停仅修改内存，不连接真实服务器。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { useTranslation } from 'react-i18next'
import { createBrowserHost } from '@monkeyai/host-bridge'
import type { CloudEnvironment, EnvironmentMutation, RemoteDevice, RemoteServiceStatus } from '@monkeyai/protocol'
import { HugeiconsIcon } from '@hugeicons/react'
import { Dialog, DialogContent, DialogTitle } from '@monkeyai/ui/components/dialog'
import { Button } from '@monkeyai/ui/components/button'
import { SETTINGS_SECTION_GROUPS, SETTINGS_SECTIONS } from '../src/features/settings/sections'
import '../src/app/styles.css'
import '../src/app/emboss.css'

const params = new URLSearchParams(location.search)
document.documentElement.classList.toggle('dark', params.has('dark'))
document.documentElement.dataset.settingsOpen = ''
const uuid = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const userId = uuid(1)
const serverUrl = 'https://cloud-preview.invalid'
const base: CloudEnvironment = {
  id: uuid(2), user_id: userId, name: '开发工作台', runtime_version: '1.0.0', machine_id: uuid(3), generation: 3, observed_generation: 3,
  desired: 'running', phase: 'running', stale: false, runtime_ready: true, connectable: true,
  storage_retained: true, workload_verified: false, reason: '', spec: { resource: { cpu_millis: 2000, memory_bytes: 4 * 1024 ** 3 } },
}
const deleted: CloudEnvironment = { ...base, id: uuid(4), name: '临时测试环境', desired: 'deleted', phase: 'deleted', runtime_ready: false, connectable: false }
let items = [base, deleted, { ...deleted, id: uuid(5), name: '旧版构建环境' }]
if (params.get('scene') === 'mixed') items = [base,
  { ...base, id: uuid(6), name: '文档与数据处理工作台 · 长名称布局检查', desired: 'stopped', phase: 'stopped', runtime_ready: false, connectable: false },
  { ...base, id: uuid(7), name: '持续集成环境', runtime_version: '1.1.0', phase: 'starting', runtime_ready: false, connectable: false },
  { ...base, id: uuid(8), name: '等待清理的实例', desired: 'deleted', phase: 'failed', runtime_ready: false, connectable: false }, deleted,
]
if (params.get('scene') === 'deleted') items = Array.from({ length: 21 }, (_, i) => ({ ...deleted, id: uuid(100 + i), name: `历史实例 ${i + 1}` }))
if (params.get('scene') === 'locale') items = Array.from({ length: 21 }, (_, i) => ({
  ...base, id: uuid(100 + i), name: i ? `Cloud PC ${i + 1}` : 'Atlas 7 · مختبر', desired: 'stopped', phase: 'stopped',
  connectable: false, runtime_ready: false, billing: { state: 'stopped', hourly_credits: '1234.000001', settled_credits: '2468.000002', prepaid_until: '2026-12-03T23:59:08Z' },
}))
if (params.get('scene') === 'empty') items = []
let localStatus: RemoteServiceStatus = { phase: 'disabled', supported: true, device: { identity: { serverId: 'preview', userId, machineId: uuid(9) }, publicKey: 'preview', enabled: false, pendingRevoke: false, generation: 1, registrationVersion: 1, grantVersion: 1 } }
const local: RemoteDevice = { target: { transport: 'local', serverId: 'preview', userId, machineId: uuid(9), name: 'MacBook Pro' }, platform: 'darwin', arch: 'arm64', deploymentMode: 'desktop_managed', status: 'online', accessState: 'disabled', executionSupported: true, compatible: true }
const examples = [
  { name: 'm-dev', platform: 'linux', status: 'offline', accessState: 'enabled', runtimeVersion: '26.1125.9' },
  { name: '办公 MacBook Pro', platform: 'darwin', status: 'online', accessState: 'disabled' },
  { name: 'm-dev', platform: 'linux', status: 'offline', accessState: 'enabled' },
  { name: '构建服务器', platform: 'linux', status: 'online', accessState: 'enabled', runtimeVersion: '26.1125.8' },
  { name: 'Windows 工作站', platform: 'windows', status: 'online', accessState: 'enabled' },
  { name: 'Windows 测试机', platform: 'windows', status: 'online', accessState: 'enabled' },
  { name: 'MacBook Pro', platform: 'darwin', status: 'online', accessState: 'disabled' },
  { name: '备用 Mac', platform: 'darwin', status: 'offline', accessState: 'enabled' },
] as const
const otherDevices: RemoteDevice[] = Array.from({ length: params.get('devices') === 'none' ? 0 : params.get('devices') === 'many' ? 24 : 8 }, (_, index) => {
  const example = examples[index % examples.length]
  return { ...local, ...example, target: { ...local.target, transport: 'relay', machineId: uuid(200 + index), name: example.name }, arch: example.platform === 'darwin' ? 'arm64' : 'x64', deploymentMode: example.platform === 'linux' ? 'standalone' : 'desktop_managed' }
})
const browserHost = createBrowserHost()
window.monkeyai = {
  ...browserHost, kind: 'electron', platform: 'darwin',
  accountRequest: async (method, input) => {
    const request = input as EnvironmentMutation & { id?: string; page?: number; page_size?: number }
    let data: unknown
    if (method.endsWith('/list')) {
      const page = request.page ?? 1, size = request.page_size ?? 20
      data = { items: items.slice((page - 1) * size, page * size), page, page_size: size }
    } else if (method.endsWith('/specifications')) data = { revision: 1, items: [{ id: uuid(501), version: 1, ...base.spec.resource }] }
    else if (method.endsWith('/images')) data = [
      { id: uuid(601), display_name: 'registry.example.test/environments/monkeyai-environment:runtime-26.1120.1-v26112001', architectures: ['amd64', 'arm64'], is_default: true },
      { id: uuid(602), display_name: 'Ubuntu', architectures: ['amd64'], is_default: false },
    ]
    else if (method.endsWith('/hosts')) {
      const billing = params.get('scene') === 'locale'
        ? { cpu_credits_per_core_hour: '1234.000001', memory_credits_per_gib_hour: '0.125' }
        : { cpu_credits_per_core_hour: '100', memory_credits_per_gib_hour: '50' }
      data = { items: [{ id: uuid(502), name: '开发宿主', architecture: 'amd64', available: true, billing }], page: 1, page_size: 100 }
    }
    else if (method.endsWith('/runtime')) {
      const env = items.find(item => item.id === request.id)
      data = { current_version: env?.runtime_version || '1.0.0', latest_version: '1.1.0', update_available: env?.runtime_version !== '1.1.0', can_update: env?.phase === 'stopped' }
    } else if (method.endsWith('/get')) {
      const item = items.find(row => row.id === request.id)
      data = item?.id === base.id && item.desired === 'running' ? {
        ...item,
        usage: { at: new Date().toISOString(), cpu_cores: .72, memory_bytes: 1.5 * 1024 ** 3 },
        billing: { state: 'running', hourly_credits: '400', settled_credits: '800', prepaid_until: new Date(Date.now() + 1800000).toISOString() },
      } : item
    }
    else if (method.endsWith('/operations')) data = { items: request.id === base.id && params.get('history') !== 'empty' ? [
      { id: uuid(301), environment_id: base.id, generation: 3, desired: 'running', status: 'succeeded', reason: '', created_at: '2026-11-05T09:50:07.435969Z', finished_at: '2026-11-05T09:50:08Z' },
      { id: uuid(302), environment_id: base.id, generation: 2, desired: 'stopped', status: 'succeeded', reason: '', created_at: '2026-11-05T09:49:56.758322Z', finished_at: '2026-11-05T09:49:57Z' },
      { id: uuid(303), environment_id: base.id, generation: 1, desired: 'running', status: 'succeeded', reason: '', created_at: '2026-11-05T08:46:37.82535Z', finished_at: '2026-11-05T08:46:38Z' },
    ] : [], page: 1, page_size: 20 }
    else if (method.endsWith('/change')) {
      const environment = request.action === 'create' ? { ...base, id: crypto.randomUUID(), name: request.name }
        : { ...items.find(item => item.id === request.id)! }
      if (request.action !== 'create') {
        environment.generation++; environment.observed_generation = environment.generation
        environment.desired = request.action === 'start' ? 'running' : request.action === 'delete' ? 'deleted' : 'stopped'
        if (request.action === 'upgrade') environment.runtime_version = request.version
        environment.phase = environment.desired
        environment.connectable = environment.runtime_ready = environment.desired === 'running'
      }
      items = [environment, ...items.filter(item => item.id !== environment.id)]
      data = { environment, operation: { id: crypto.randomUUID(), environment_id: environment.id, generation: environment.generation, desired: environment.desired, status: 'succeeded', reason: '', created_at: new Date().toISOString(), finished_at: null } }
      document.body.dataset.lastCloudAction = request.action
    } else throw new Error('Unexpected preview account method')
    return { result: { data } as never }
  },
  devices: { ...browserHost.devices, runtimeRelease: async () => '26.1125.10', list: async () => ({ supported: true, devices: [local, ...otherDevices] }), open: async id => { document.body.dataset.openedMachine = id } },
  remoteAccess: { ...browserHost.remoteAccess, status: async () => localStatus, setEnabled: async enabled => { localStatus = { ...localStatus, phase: enabled ? 'online' : 'disabled', device: { ...localStatus.device!, enabled } }; return localStatus } },
  pairing: {
    create: async () => ({ pairingId: 'preview', secret: 'preview', qrPayload: 'monkeyai-mobile://preview', expiresIn: 60 }),
    status: async () => ({ pairingId: 'preview', status: 'pending', expiresAt: new Date(Date.now() + 60_000).toISOString() }),
    approve: async () => {}, cancel: async () => {},
  },
}
const { initI18n } = await import('../src/shared/i18n')
await initI18n(params.get('lang') === 'en' ? 'en-US' : 'zh-CN')
const { useAuth } = await import('../src/entities/account/store')
useAuth.setState({ status: 'authenticated', account: { id: userId, user: { id: userId, name: '预览账号' }, server: { kind: 'private', url: serverUrl }, lastUsedAt: '' } })
const { DeviceDirectorySection } = await import('../src/pages/settings/sections/DeviceDirectorySection')

function Preview() {
  const { t } = useTranslation()
  const [open, setOpen] = useState(true)
  return <main className="h-svh bg-muted/40 p-5 text-foreground">
    <Button onClick={() => setOpen(true)}>打开设备设置</Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="flex h-[min(48rem,calc(100svh-2rem))] w-[calc(100%-2rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-6xl">
        <DialogTitle className="flex h-12 shrink-0 items-center border-b px-5">{t('settings.title')}</DialogTitle>
        <div className="flex min-h-0 flex-1">
          <nav aria-label={t('settings.title')} className="settings-nav hidden w-44 shrink-0 flex-col gap-4 border-r bg-muted/30 p-3 sm:flex">
            {SETTINGS_SECTION_GROUPS.map(group => <div key={group} className={group === 'support' ? 'mt-auto' : ''}>
              {group !== 'support' && <p className="mb-2 px-2 text-xs font-medium text-muted-foreground">{t(`settings.groups.${group}`)}</p>}
              {SETTINGS_SECTIONS.filter(section => section.group === group && section.id !== 'storage').map(section => <Button key={section.id} variant="ghost" size="sm" aria-current={section.id === 'devices' ? 'page' : undefined} className={`mb-1 w-full justify-start gap-3 ${section.id === 'devices' ? 'bg-primary-text/10 font-medium' : 'text-muted-foreground'}`}>
                <HugeiconsIcon icon={section.icon} size={16} />{t(`settings.sections.${section.id}`)}
              </Button>)}
            </div>)}
          </nav>
          <div data-settings-scroll className="min-h-0 min-w-0 flex-1 overflow-auto overscroll-contain [scrollbar-gutter:stable]"><div className="p-5 sm:p-6"><DeviceDirectorySection /></div></div>
        </div>
      </DialogContent>
    </Dialog>
  </main>
}
createRoot(document.getElementById('root')!).render(<Preview />)
