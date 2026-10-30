/**
 * [INPUT]: 依赖协议的 HTML 资源转换与工作区图片 CSP 来源。
 * [OUTPUT]: 转出资源转换函数，提供 canvasFrameDocument 注入画布展示策略。
 * [POS]: HTML 产物的画布展示边界；透明文字层禁用脚本，完整网页支持内联展示。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { hydrateHtmlAssets, presentPrototypeMedia, WORKSPACE_IMAGE_CSP_SOURCES } from '@monkeyai/protocol/html-artifact'

export { hydrateHtmlAssets, presentPrototypeMedia }

const PASS_THROUGH_POLICY = `default-src 'none'; img-src data: blob: https: ${WORKSPACE_IMAGE_CSP_SOURCES}; media-src data: blob: https:; style-src 'unsafe-inline'; font-src 'self' data:;`
const PRESENTATION_POLICY = `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob: https: ${WORKSPACE_IMAGE_CSP_SOURCES}; font-src 'self' data: https:; media-src data: blob: https:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'`
/** 画布容器收不到指针。模板会把人物视频停在第一帧等鼠标拖动，这里改走无悬停播放。 */
const PRESENTATION_SHIM = `<script data-canvas-presentation>(function(){var native=window.matchMedia.bind(window);var reduce=false;try{reduce=native('(prefers-reduced-motion: reduce)').matches}catch(e){}window.matchMedia=function(query){var text=String(query);if(/hover|pointer/i.test(text)){var matches=/hover:\\s*none|pointer:\\s*coarse/i.test(text)&&!/hover:\\s*hover|pointer:\\s*fine/i.test(text);return{matches:matches,media:text,onchange:null,addListener:function(){},removeListener:function(){},addEventListener:function(){},removeEventListener:function(){},dispatchEvent:function(){return false}}}return native(text)};if(reduce)return;function arm(video){if(!video||video.dataset.canvasArmed)return;video.dataset.canvasArmed='1';video.muted=true;video.defaultMuted=true;var starting=false;function play(){if(starting||!video.paused)return;starting=true;var pending=video.play&&video.play();var done=function(){starting=false};if(pending&&pending.then)pending.then(done,done);else done()}video.addEventListener('loadeddata',play);video.addEventListener('pause',play);play()}function scan(){document.querySelectorAll('video').forEach(arm)}if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',scan);else scan();new MutationObserver(scan).observe(document.documentElement,{childList:true,subtree:true})})()</script>`

function injectHead(content: string, injection: string): string {
  return /<head[\s>]/i.test(content) ? content.replace(/<head([^>]*)>/i, `<head$1>${injection}`) : injection + content
}

/** 穿透文字层保持无脚本透明底。完整网页容器要能跑模板自己的内联脚本和视频。 */
export function canvasFrameDocument(content: string, passThrough = false): string {
  if (passThrough) return injectHead(content, `<meta http-equiv="Content-Security-Policy" content="${PASS_THROUGH_POLICY}"><style data-canvas-layer-reset>html,body{background:transparent!important;background-image:none!important}</style>`)
  return injectHead(content, `<meta http-equiv="Content-Security-Policy" content="${PRESENTATION_POLICY}">${PRESENTATION_SHIM}`)
}
