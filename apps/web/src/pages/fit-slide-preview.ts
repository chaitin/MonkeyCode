/** 把固定尺寸的幻灯片缩放到当前预览视口内，避免按原始像素裁切。 */
export function fitSlidePreview(content: string, width?: number, height?: number): string {
  const designWidth = positive(width)
  const designHeight = positive(height)
  const script = `<script data-monkeyai-fit>(function(){var dw=${designWidth},dh=${designHeight};function fit(){var body=document.body;if(!body)return;body.style.transform='none';body.style.width='';body.style.height='';var nodes=[body].concat([].slice.call(body.children));var width=dw,height=dh;for(var i=0;i<nodes.length;i++){width=Math.max(width,nodes[i].scrollWidth||0,nodes[i].offsetWidth||0);height=Math.max(height,nodes[i].scrollHeight||0,nodes[i].offsetHeight||0);}width=width||window.innerWidth;height=height||window.innerHeight;var scale=Math.min(window.innerWidth/width,window.innerHeight/height);var x=(window.innerWidth-width*scale)/2,y=(window.innerHeight-height*scale)/2;document.documentElement.style.overflow='hidden';document.documentElement.style.height='100%';document.documentElement.style.background='#f4f4f5';body.style.margin='0';body.style.overflow='hidden';body.style.transformOrigin='0 0';body.style.width=width+'px';body.style.height=height+'px';body.style.transform='translate('+x+'px,'+y+'px) scale('+scale+')';}addEventListener('resize',fit);if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',fit);else fit();})();</script>`
  return /<\/body>/i.test(content) ? content.replace(/<\/body>/i, `${script}</body>`) : `${content}${script}`
}

function positive(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : 0
}
