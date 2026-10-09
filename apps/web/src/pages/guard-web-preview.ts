/** 给网页原型预览补上安全兜底；响应式布局仍应由产物自身负责。 */
export function guardWebPreview(content: string): string {
  const viewport = /<meta\b[^>]*\bname\s*=\s*["']viewport["']/i.test(content)
    ? ''
    : '<meta name="viewport" content="width=device-width, initial-scale=1">'
  const script = `<script data-monkeyai-responsive-guard>(function(){var body,root,zoom,rootY,bodyY;function restore(){if(!body)return;body.style.setProperty('zoom',zoom);root.style.overflowY=rootY;body.style.overflowY=bodyY;}function fit(){body=document.body;root=document.documentElement;if(!body)return;if(zoom===undefined){zoom=body.style.getPropertyValue('zoom');rootY=root.style.overflowY;bodyY=body.style.overflowY;}restore();var width=Math.max(root.scrollWidth,body.scrollWidth,root.offsetWidth,body.offsetWidth),height=Math.max(root.scrollHeight,body.scrollHeight,root.offsetHeight,body.offsetHeight),scale=width>window.innerWidth?window.innerWidth/width:1;if(scale<1)body.style.setProperty('zoom',String(scale));if(height*scale>window.innerHeight+1){var ry=getComputedStyle(root).overflowY,by=getComputedStyle(body).overflowY;if(ry==='hidden'||ry==='clip')root.style.overflowY='auto';if(by==='hidden'||by==='clip')body.style.overflowY='visible';}}addEventListener('resize',fit);addEventListener('load',fit);if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',fit);else fit();if(document.fonts&&document.fonts.ready)document.fonts.ready.then(fit);})();</script>`
  let result = content
  if (viewport) result = /<head(?:\s[^>]*)?>/i.test(result) ? result.replace(/<head(?:\s[^>]*)?>/i, match => `${match}${viewport}`) : `${viewport}${result}`
  return /<\/body>/i.test(result) ? result.replace(/<\/body>/i, `${script}</body>`) : `${result}${script}`
}
