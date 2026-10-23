/**
 * [INPUT]: 依赖 HTML 字符串与浏览器预览策略。
 * [OUTPUT]: 提供视频文件识别、预览文档封装、普通文件的双向滚动兜底和开发服务器入口判断。
 * [POS]: 浏览器降级预览的纯文本边界，桌面原生预览由宿主另行提供。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { WORKSPACE_IMAGE_CSP_SOURCES } from '@monkeyai/protocol/html-artifact'

export const isVideoPreviewPath = (path: string): boolean => /\.(?:mp4|m4v|webm|mov|ogv)$/i.test(path)

/** 浏览器宿主的降级预览使用无同源权限的 iframe；桌面预览由独立原生视图承载。 */
export function htmlPreviewDocument(content: string): string {
  const policy =
    `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob: https: ${WORKSPACE_IMAGE_CSP_SOURCES}; font-src data:; media-src data: blob: https:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'`
  return `<meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer">${content}`
}

/** 仅用于文件查看：保留原始尺寸，将根页面及溢出的顶层裁切容器改为可滚动，不改变画布或幻灯片的适配。 */
export function scrollableHtmlPreview(content: string): string {
  const style = '<style data-monkeyai-file-scroll>html{overflow:auto!important}body{overflow:visible!important}</style>'
  const script = `<script data-monkeyai-file-scroll>(function(){
function unlock(){
  var root=document.documentElement,body=document.body;
  if(!body)return;
  root.style.setProperty('overflow','auto','important');
  body.style.setProperty('overflow','visible','important');
  [].forEach.call(body.children,function(el){
    var style=getComputedStyle(el);
    if(/^(hidden|clip)$/.test(style.overflowX)&&el.scrollWidth>el.clientWidth+1)el.style.setProperty('overflow-x','auto','important');
    if(/^(hidden|clip)$/.test(style.overflowY)&&el.scrollHeight>el.clientHeight+1)el.style.setProperty('overflow-y','auto','important');
  });
}
addEventListener('resize',unlock);
addEventListener('load',unlock,true);
if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',unlock);else unlock();
if(document.fonts&&document.fonts.ready)document.fonts.ready.then(unlock);
var observer=new MutationObserver(unlock);
observer.observe(document.documentElement,{childList:true,subtree:true});
addEventListener('pagehide',function(){observer.disconnect()});
})();</script>`
  const page = /<head(?:\s[^>]*)?>/i.test(content)
    ? content.replace(/<head(?:\s[^>]*)?>/i, match => `${match}${style}`)
    : `${style}${content}`
  return /<\/body>/i.test(page) ? page.replace(/<\/body>/i, `${script}</body>`) : `${page}${script}`
}

/** 项目入口需要开发服务，不把缺少脚本的空白页面当成预览结果。 */
export function htmlRequiresServer(content: string): boolean {
  return (
    /<script\b[^>]*\bsrc\s*=/i.test(content) ||
    (content.match(/<link\b[^>]*>/gi) ?? []).some((tag) => /\brel\s*=\s*(?:"[^"]*\bstylesheet\b|'[^']*\bstylesheet\b|stylesheet\b)/i.test(tag) && /\bhref\s*=/i.test(tag))
  )
}
