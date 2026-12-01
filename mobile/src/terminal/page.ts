import assets from './xterm-assets.json';

export const terminalSource = { html: String.raw`<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';script-src 'unsafe-inline';style-src 'unsafe-inline'">
<style>${assets.css}
*{box-sizing:border-box}html,body{height:100%;margin:0;background:#101215;color:#e7e9eb}body{display:flex;flex-direction:column}
#screen{flex:1;min-height:0;padding:5px}nav{display:flex;overflow-x:auto;flex:none;border-top:1px solid #384049;background:#191d21;scrollbar-width:none}
button{flex:1 0 38px;min-height:40px;border:0;background:transparent;color:#dce2e6;font:15px monospace}button[aria-pressed=true]{background:#364958;color:white}nav[hidden]{display:none}</style></head>
<body><div id="screen"></div><nav hidden></nav>
<script>${assets.js}</script><script>${assets.fit}</script><script>
const send = m => window.ReactNativeWebView.postMessage(JSON.stringify(m));
const term = new Terminal({cursorBlink:true,disableStdin:true,scrollback:2000,fontSize:13,fontFamily:'monospace',theme:{background:'#101215',foreground:'#e7e9eb'}});
const fit = new FitAddon.FitAddon(); term.loadAddon(fit);
const screen=document.querySelector('#screen'), nav=document.querySelector('nav');term.open(screen);
let writable=false, ctrl=false, alt=false;
function reportSize(){const d=fit.proposeDimensions();if(!d || !d.cols || !d.rows)return;
  const cols=Math.max(2,Math.min(500,d.cols)),rows=Math.max(1,Math.min(300,d.rows));term.resize(cols,rows);send({kind:'size',cols,rows});}
new ResizeObserver(reportSize).observe(screen);
function marks(){for(const b of nav.children)if(b.textContent==='Ctrl'||b.textContent==='Alt')b.setAttribute('aria-pressed',String(b.textContent==='Ctrl'?ctrl:alt));}
function input(data){if(!writable)return;
  if(ctrl&&data.length===1){const c=data.toUpperCase().charCodeAt(0);if(c>=64&&c<=95)data=String.fromCharCode(c-64);else if(c===32)data=String.fromCharCode(0);else if(c===63)data=String.fromCharCode(127);}
  if(alt)data=String.fromCharCode(27)+data;ctrl=alt=false;marks();send({kind:'input',data});}
term.onData(input);
for(const [label,seq] of [['Esc','\x1b'],['Tab','\t'],['Ctrl',''],['Alt',''],['←','D'],['↓','B'],['↑','A'],['→','C']]){
 const b=document.createElement('button');b.textContent=label;b.tabIndex=-1;
 b.onpointerdown=e=>e.preventDefault();b.onclick=()=>{if(!writable)return;if(label==='Ctrl')ctrl=!ctrl;else if(label==='Alt')alt=!alt;
 else input('ABCD'.includes(seq)&&seq.length===1?'\x1b'+(term.modes.applicationCursorKeysMode?'O':'[')+seq:seq);marks();term.focus();};nav.appendChild(b);}
window.terminalBridge={localize:(lang,label)=>{document.documentElement.lang=lang;nav.setAttribute('aria-label',label);},write:data=>term.write(data),control:enabled=>{
 writable=enabled;term.options.disableStdin=!enabled;nav.hidden=!enabled;ctrl=alt=false;marks();if(!enabled)term.blur();requestAnimationFrame(reportSize);
}};
send({kind:'ready'});
</script></body></html>` };
