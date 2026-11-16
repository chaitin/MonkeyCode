/**
 * [INPUT]: 依赖产物 HTML 字符串。
 * [OUTPUT]: 注入视口、自适应宽度与纵向滚动约束。
 * [POS]: 设计网页预览的文档适配；不接管产物自身响应式布局。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
/** 网页预览按窗口宽度适配，超出高度时可以滚动；固定画布不得裁成不可滚动的一角。响应式布局仍由产物自身负责。 */
export function guardWebPreview(content: string): string {
  const viewport = /<meta\b[^>]*\bname\s*=\s*["']viewport["']/i.test(content)
    ? ''
    : '<meta name="viewport" content="width=device-width, initial-scale=1">'
  const style = '<style data-monkeyai-responsive-guard>html,body{height:auto!important;min-height:100%!important;overflow:auto!important}</style>'
  const script = `<script data-monkeyai-responsive-guard>(function(){var root,body,zoom;function unlock(el){if(!el)return;el.style.setProperty('height','auto','important');el.style.setProperty('max-height','none','important');el.style.setProperty('overflow','visible','important');}function fit(){root=document.documentElement;body=document.body;if(!body)return;if(zoom===undefined)zoom=root.style.getPropertyValue('zoom');root.style.setProperty('zoom',zoom);unlock(root);unlock(body);[].slice.call(body.children).forEach(function(el){if(el.scrollWidth>window.innerWidth+1||el.scrollHeight>window.innerHeight+1)unlock(el);});var width=Math.max(root.scrollWidth,body.scrollWidth,root.offsetWidth,body.offsetWidth),scale=width>window.innerWidth+1?window.innerWidth/width:1;root.style.setProperty('zoom',scale<1?String(scale):zoom,'important');root.style.setProperty('height','auto','important');root.style.setProperty('overflow-x',scale<1?'hidden':'auto','important');root.style.setProperty('overflow-y','auto','important');body.style.setProperty('height','auto','important');body.style.setProperty('min-height','100%','important');body.style.setProperty('overflow','visible','important');}addEventListener('resize',fit);addEventListener('load',fit);if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',fit);else fit();if(document.fonts&&document.fonts.ready)document.fonts.ready.then(fit);})();</script>`
  let result = content
  if (viewport) result = /<head(?:\s[^>]*)?>/i.test(result) ? result.replace(/<head(?:\s[^>]*)?>/i, match => `${match}${viewport}${style}`) : `${viewport}${style}${result}`
  else result = /<head(?:\s[^>]*)?>/i.test(result) ? result.replace(/<head(?:\s[^>]*)?>/i, match => `${match}${style}`) : `${style}${result}`
  return /<\/body>/i.test(result) ? result.replace(/<\/body>/i, `${script}</body>`) : `${result}${script}`
}
