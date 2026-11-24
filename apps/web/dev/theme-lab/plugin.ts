import type { Plugin } from 'vite'
import type { ClientTheme } from '../../../../packages/protocol/src/client-theme.ts'
import { themeError, type Snapshot } from './contract'

export function themeLab(): Plugin {
  return {
    name: 'client-theme-lab', apply: 'serve',
    transformIndexHtml(_html, ctx) {
      if (ctx.path === '/theme-lab.html') return
      return [{ tag: 'script', attrs: { type: 'module', src: '/dev/theme-lab/client.ts' }, injectTo: 'body' }]
    },
    configureServer(server) {
      let snapshot: Snapshot = { serial: 0, theme: null }
      server.ws.on('skin-lab:read', (_, peer) => peer.send('skin-lab:state', snapshot))
      server.ws.on('skin-lab:set', (value: unknown, peer) => {
        // Vite 的开发通道只暂存这一份；不写文件、账号或正式品牌接口。
        const error = value === null ? null : themeError(value)
        if (error) { peer.send('skin-lab:error', error); return }
        snapshot = { serial: snapshot.serial + 1, theme: value as ClientTheme | null }
        server.ws.send('skin-lab:state', snapshot)
      })
    },
  }
}
