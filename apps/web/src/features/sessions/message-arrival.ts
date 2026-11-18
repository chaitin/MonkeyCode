/**
 * [INPUT]: 依赖已完成布局的新用户消息、首条标记、输入区方向与完成回调。
 * [OUTPUT]: 以只读快照播放上抛 24px 再回落的单次入场；普通 360ms、首条 260ms；触发发送的原始按键不取消新动画，后续操作或减少动态效果直接恢复真实消息。
 * [POS]: 会话发送的纯展示动效，不修改消息内容、发送状态或滚动布局。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
export function animateMessageArrival(source: HTMLElement, { first, originTop, onComplete }: { first: boolean; originTop?: number; onComplete: () => void }): () => void {
  const doc = source.ownerDocument
  const win = doc.defaultView
  const bounds = source.getBoundingClientRect()
  if (!win || doc.hidden || win.matchMedia?.('(prefers-reduced-motion: reduce)').matches || typeof source.animate !== 'function' || !bounds.width || !bounds.height) {
    onComplete()
    return () => {}
  }

  const snapshot = doc.createElement('div')
  snapshot.className = 'message-arrival-snapshot'
  snapshot.setAttribute('aria-hidden', 'true')
  snapshot.setAttribute('inert', '')
  Object.assign(snapshot.style, { left: bounds.left + 'px', top: bounds.top + 'px', width: bounds.width + 'px', height: bounds.height + 'px' })
  const copy = source.cloneNode(true) as HTMLElement
  const originals = [source, ...source.querySelectorAll<HTMLElement>('*')]
  const copies = [copy, ...copy.querySelectorAll<HTMLElement>('*')]
  const visibility = source.style.visibility
  // 快照保留当前主题和正文排版，不依赖挂到 body 后已经改变的继承上下文。
  source.style.visibility = 'visible'
  try {
    originals.forEach((node, index) => {
      const target = copies[index]!
      const style = win.getComputedStyle(node)
      for (const property of Array.from(style)) target.style.setProperty(property, style.getPropertyValue(property))
      for (const attribute of ['id', 'autofocus', 'name', 'data-message-id', 'data-message-arrival']) target.removeAttribute(attribute)
      target.style.setProperty('animation', 'none')
      target.style.setProperty('transition', 'none')
    })
  } finally {
    source.style.visibility = visibility
  }
  Object.assign(copy.style, { margin: '0', position: 'relative', inset: 'auto', width: '100%', maxWidth: 'none', transform: 'none' })
  snapshot.append(copy)
  doc.body.append(snapshot)

  const distance = Math.max(96, (originTop ?? bounds.bottom + 72) - bounds.bottom + 24)
  const animation = snapshot.animate([
    { transform: 'translateY(' + distance + 'px)', opacity: 0, offset: 0, easing: 'cubic-bezier(0, 0, 0, 1)' },
    { transform: 'translateY(-24px)', opacity: 1, offset: first ? 0.62 : 0.84, easing: 'cubic-bezier(0.42, 0, 0.58, 1)' },
    { transform: 'translateY(0)', opacity: 1, offset: 1 },
  ], { duration: first ? 260 : 360, fill: 'forwards' })
  let done = false
  const events = ['resize', 'pagehide', 'wheel', 'touchstart', 'pointerdown', 'keydown']
  const finish = () => {
    if (done) return
    done = true
    for (const event of events) win.removeEventListener(event, finish, true)
    doc.removeEventListener('visibilitychange', hidden)
    animation.cancel()
    snapshot.remove()
    onComplete()
  }
  const hidden = () => { if (doc.hidden) finish() }
  // 发送可能在按键的冒泡阶段同步提交；捕获阶段已结束，不会用这次发送操作取消刚启动的动画。
  for (const event of events) win.addEventListener(event, finish, { passive: true, capture: true })
  doc.addEventListener('visibilitychange', hidden)
  void animation.finished.then(finish, finish)
  return finish
}
