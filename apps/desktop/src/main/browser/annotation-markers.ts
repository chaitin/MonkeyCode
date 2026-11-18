/**
 * [INPUT]: 接收已持久化的批注及网页；仅将编号和几何交给隔离世界。
 * [OUTPUT]: 原网页标记及真实点击通知；捕获前移除，滚动、缩放或布局变化时隐藏。
 * [POS]: 网页装饰层不持有批注正文，不拥有文件读取或消息发送能力。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { randomUUID } from 'node:crypto'
import type { WebContents } from 'electron'
import type { BrowserAnnotation } from '@monkeyai/protocol'
import { browserDebugger } from './debugger-session'
import { captureBrowserAnnotation, setAnnotationCaptureCleanup } from './annotations'
const cleanups = new WeakMap<WebContents, () => Promise<void>>()
export async function markBrowserAnnotations(contents: WebContents, annotation: BrowserAnnotation, notify: (itemId: string) => void): Promise<boolean> {
  await cleanups.get(contents)?.()
  if ((await captureBrowserAnnotation(contents)).id !== annotation.id) return false
  const release = browserDebugger(contents)
  const binding = 'annotation_' + randomUUID().replaceAll('-', '')
  let contextId = 0, cleaned = false
  const send = (method: string, params: Record<string, unknown> = {}) => contents.debugger.sendCommand(method, params)
  const message = (_event: unknown, method: string, params: { name?: string; payload?: string; executionContextId?: number }) => {
    if (method !== 'Runtime.bindingCalled' || params.name !== binding || params.executionContextId !== contextId || typeof params.payload !== 'string') return
    if (annotation.items.some(item => item.id === params.payload)) notify(params.payload)
  }
  const cleanup = async () => {
    if (cleaned) return
    cleaned = true; cleanups.delete(contents)
    contents.debugger.removeListener('message', message)
    if (!contents.isDestroyed() && contents.debugger.isAttached()) {
      await send('Runtime.evaluate', { contextId, expression: 'globalThis.__monkeyAnnotationCleanup?.()' }).catch(() => {})
      await send('Runtime.removeBinding', { name: binding }).catch(() => {})
    }
    release()
  }
  try {
    const { frameTree } = await send('Page.getFrameTree') as { frameTree: { frame: { id: string } } }
    const world = await send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'monkeyai-browser-annotations' }) as { executionContextId: number }
    contextId = world.executionContextId
    await send('Runtime.enable')
    await send('Runtime.addBinding', { name: binding, executionContextId: contextId })
    contents.debugger.on('message', message)
    const geometry = annotation.items.map(item => ({ id: item.id, number: item.number, rect: item.rect }))
    await send('Runtime.evaluate', { contextId, expression: `(() => {
      const items=${JSON.stringify(geometry)}, notify=globalThis[${JSON.stringify(binding)}];
      const root=document.createElement('div');
      root.style.cssText='all:initial!important;position:fixed!important;inset:0!important;z-index:2147483646!important;pointer-events:none!important;';
      const shadow=root.attachShadow({mode:'closed'});
      shadow.innerHTML='<style>:host{all:initial}button{position:absolute;box-sizing:border-box;border:2px solid #f26440;background:transparent;pointer-events:auto;cursor:pointer;padding:0}span{position:absolute;top:-12px;left:-12px;width:24px;height:24px;border-radius:50%;display:grid;place-items:center;color:#fff;background:#f26440;font:bold 12px sans-serif}</style>';
      for(const item of items){
        const button=document.createElement('button'), label=document.createElement('span'), r=item.rect;
        button.type='button';button.setAttribute('aria-label','批注 '+item.number);
        button.style.cssText='left:'+r.x*100+'%;top:'+r.y*100+'%;width:'+r.width*100+'%;height:'+r.height*100+'%;';
        label.textContent=String(item.number);button.append(label);
        button.addEventListener('click',event=>{event.preventDefault();event.stopImmediatePropagation();if(event.isTrusted)notify(item.id)},true);
        shadow.append(button);
      }
      (document.documentElement||document.body).append(root);
      const hide=()=>{root.remove();observer.disconnect();removeEventListener('scroll',hide,true);removeEventListener('resize',hide)};
      const observer=new MutationObserver(records=>{if(records.some(record=>record.target!==root&&!root.contains(record.target)))hide()});
      observer.observe(document.documentElement,{subtree:true,childList:true,attributes:true,characterData:true});
      addEventListener('scroll',hide,true);addEventListener('resize',hide);
      globalThis.__monkeyAnnotationCleanup=hide;
    })()` })
    cleanups.set(contents, cleanup)
    setAnnotationCaptureCleanup(contents, cleanup)
    return true
  } catch (error) { await cleanup(); throw error }
}
