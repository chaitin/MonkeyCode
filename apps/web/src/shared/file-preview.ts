/**
 * [INPUT]: 依赖 HTML 字符串与浏览器预览策略。
 * [OUTPUT]: 提供视频识别、工作区及知识库 HTML 沙箱文档、普通文件滚动兜底和开发服务器入口判断。 知识库沙箱限定资源与导航，把页内锚点解析到当前正文。
 * [POS]: 浏览器降级预览的纯文本边界，桌面原生预览由宿主另行提供。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { knowledgeHtmlPolicy, WORKSPACE_IMAGE_CSP_SOURCES } from '@monkeyai/protocol/html-artifact'

export const isVideoPreviewPath = (path: string): boolean => /\.(?:mp4|m4v|webm|mov|ogv)$/i.test(path)

/** 浏览器宿主的降级预览使用无同源权限的 iframe；桌面预览由独立原生视图承载。 */
export function htmlPreviewDocument(content: string): string {
  const policy = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob: https: ${WORKSPACE_IMAGE_CSP_SOURCES}; font-src data:; media-src data: blob: https:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'`
  return `<meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer">${content}`
}

/** 可信外层先固定页内锚点的基准地址，再声明 CSP。内层继承此地址和策略，不能另设基准地址。 */
export function knowledgeHtmlDocument(content: string, title: string, runScripts = false): string {
  const attribute = (text: string) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;')
  return `<!doctype html><meta charset="utf-8"><base href="about:srcdoc"><meta http-equiv="Content-Security-Policy" content="${knowledgeHtmlPolicy(runScripts)}"><meta name="referrer" content="no-referrer"><meta http-equiv="x-dns-prefetch-control" content="off"><style>html,body,iframe{margin:0;width:100%;height:100%;border:0;display:block}</style><iframe title="${attribute(title)}" sandbox="${runScripts ? 'allow-scripts' : ''}" referrerpolicy="no-referrer" srcdoc="${attribute(content)}"></iframe>`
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
