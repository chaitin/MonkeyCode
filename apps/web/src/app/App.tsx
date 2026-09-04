import { useEffect, useState } from 'react'
import type { AppInfo } from '@monkeyai/host-bridge'
import logo from '@monkeyai/ui/assets/logo.png'
import { host } from '@/services/host'

export function App() {
  const [info, setInfo] = useState<AppInfo | null>(null)

  useEffect(() => {
    void host.getAppInfo().then(setInfo)
  }, [])

  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 bg-background text-foreground">
      <img src={logo} alt="MonkeyAI" className="size-32" draggable={false} />
      <h1 className="text-3xl font-semibold tracking-tight">MonkeyAI</h1>
      <p className="text-sm text-muted-foreground">脚手架已就绪，业务逻辑尚未开始。宿主：{host.kind}</p>
      {info && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 rounded-lg border px-6 py-4 text-xs">
          <dt className="text-muted-foreground">app</dt>
          <dd>
            {info.name} {info.version}
          </dd>
          <dt className="text-muted-foreground">electron</dt>
          <dd>{info.electron}</dd>
          <dt className="text-muted-foreground">chrome</dt>
          <dd>{info.chrome}</dd>
          <dt className="text-muted-foreground">node</dt>
          <dd>{info.node}</dd>
          <dt className="text-muted-foreground">runtime</dt>
          <dd>{info.runtime}</dd>
        </dl>
      )}
    </main>
  )
}
