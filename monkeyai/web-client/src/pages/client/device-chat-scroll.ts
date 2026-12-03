type ScrollArea = Pick<HTMLElement, "scrollHeight" | "clientHeight" | "scrollTop">

export function atChatBottom(el: ScrollArea) {
  return el.scrollHeight - el.clientHeight - el.scrollTop <= 1
}

export function followChatBottom(el: ScrollArea, wasAtBottom: boolean) {
  if (wasAtBottom && !atChatBottom(el)) el.scrollTop = el.scrollHeight - el.clientHeight
}
