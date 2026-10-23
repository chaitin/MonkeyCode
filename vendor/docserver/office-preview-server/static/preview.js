import * as pdfjsLib from '/vendor/pdf.js';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.js';

const id = location.pathname.split('/').filter(Boolean).pop();
const token = new URLSearchParams(location.search).get('t') || '';
const status = document.getElementById('status');
const statusText = document.getElementById('status-text');
const progressWrap = document.getElementById('progress');
const progressBar = document.getElementById('progress-bar');
const htmlWrap = document.getElementById('html-wrap');
const html = document.getElementById('html');
const pdfViewer = document.getElementById('pdf-viewer');
const pdfPages = document.getElementById('pdf-pages');
const pdfThumbs = document.getElementById('pdf-thumbs');
const pageLabel = document.getElementById('page-label');
const zoomLabel = document.getElementById('zoom-label');
const pagePrev = document.getElementById('page-prev');
const pageNext = document.getElementById('page-next');
const fitWidthButton = document.getElementById('fit');
const fitPageButton = document.getElementById('fit-page');
const base = `/p/${id}`;

let pdfDoc = null;
let pages = [];
let currentPage = 0;
let zoom = 1;
let fitMode = 'width';
// 首屏渲染进度：只在首次画页时更新进度条，缩放/重排不再显示
let renderingInitial = false;
let thumbsPainted = false;
let totalPages = 0;
let renderedPages = 0;
// 同一张 canvas 上两轮 render 交错会在绘制中途重设画布尺寸，丢掉 pdf.js 写入的 y 轴翻转变换，
// 页面于是上下颠倒（刷新重建即恢复）。串行化：任意时刻只跑一轮，期间的请求合并成结束后的一轮。
let layingOut = false;
let relayout = false;

function showProgress(percent) {
  progressWrap.hidden = false;
  progressWrap.classList.remove('indeterminate');
  progressBar.style.width = Math.max(0, Math.min(100, percent)) + '%';
}
function showIndeterminate() {
  progressWrap.hidden = false;
  progressWrap.classList.add('indeterminate');
}
function formatBytes(value) {
  if (typeof value !== 'number' || value <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${unit === 0 || size >= 100 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`;
}
const STAGE_LABELS = { reading: '读取文件', fonts: '准备字体', layout: '分页排版', render: '生成 PDF', done: '收尾' };

const es = new EventSource(`${base}/events?t=${encodeURIComponent(token)}`);
es.addEventListener('state', (e) => {
  const { phase } = JSON.parse(e.data);
  statusText.textContent = phase === 'parsing' ? '正在解析文档…' : '等待上传…';
  showIndeterminate();
});
// 进度事件：上传阶段给字节数与百分比，解析阶段给 pure-o2p 回调的百分比与阶段
es.addEventListener('progress', (e) => {
  const { phase, received, total, percent, stage } = JSON.parse(e.data);
  const size = formatBytes(total);
  if (phase === 'parsing') {
    const value = typeof percent === 'number' ? percent : 0;
    const label = STAGE_LABELS[stage] || '解析文档';
    statusText.textContent = `正在解析文档 · ${label}${size ? `（${size}）` : ''} ${value}%`;
    showProgress(Math.max(2, value));
    return;
  }
  if (typeof received === 'number' && typeof total === 'number' && total > 0) {
    const value = Math.round((received / total) * 100);
    statusText.textContent = `读取文件 ${formatBytes(received)} / ${size} · ${value}%`;
    showProgress(value);
  } else {
    statusText.textContent = size ? `读取文件…（${size}）` : '读取文件…';
    showIndeterminate();
  }
});
es.addEventListener('ready', (e) => {
  const { mime, docUrl: url, fontWarnings = [] } = JSON.parse(e.data);
  es.close();
  if (mime === 'application/pdf') {
    const warning = document.getElementById('font-warning');
    warning.hidden = fontWarnings.length === 0;
    warning.title = fontWarnings.join('\n');
    statusText.textContent = '正在渲染页面…';
    showIndeterminate();
    renderPdf(url).catch((err) => showError(err && err.message ? err.message : String(err)));
  } else {
    html.src = url;
    htmlWrap.style.display = 'flex';
    status.style.display = 'none';
  }
});
es.addEventListener('error', (e) => {
  if (e.data) {
    try {
      const { message } = JSON.parse(e.data);
      showError(message || '解析失败');
    } catch (_) {}
  }
});

function showError(message) {
  status.className = 'err';
  status.style.display = 'flex';
  statusText.textContent = '解析失败：' + message;
  progressWrap.hidden = true;
  if (document.getElementById('retry')) return;
  const retry = document.createElement('button');
  retry.type = 'button';
  retry.id = 'retry';
  retry.textContent = '重试';
  retry.addEventListener('click', () => location.reload());
  status.querySelector('.status-card')?.appendChild(retry) || status.appendChild(retry);
}

async function renderPdf(url) {
  pdfDoc = await pdfjsLib.getDocument(url).promise;
  pdfViewer.style.display = 'flex';
  pages = [];
  currentPage = 0;
  pdfPages.innerHTML = '';
  pdfThumbs.replaceChildren();
  totalPages = pdfDoc.numPages;
  renderedPages = 0;
  renderingInitial = true;
  thumbsPainted = false;
  for (let n = 1; n <= pdfDoc.numPages; n++) {
    const page = await pdfDoc.getPage(n);
    const wrapper = document.createElement('div');
    wrapper.className = 'pdf-page';
    const canvas = document.createElement('canvas');
    const textLayer = document.createElement('div');
    textLayer.className = 'textLayer';
    wrapper.append(canvas, textLayer);
    pdfPages.appendChild(wrapper);
    pages.push({ page, wrapper, canvas, textLayer, textLayerTask: null });
  }
  const widthBefore = pdfPages.clientWidth;
  await layout();
  // 竖滚动条出现会改变可用宽度：变窄就再排一次，避免页面宽度对不上
  if (pdfPages.clientWidth !== widthBefore) await layout();
  watchPages();
  setCurrent(0);
  renderingInitial = false;
  status.style.display = 'none';
}

function setCurrent(index) {
  if (!pages.length) return;
  currentPage = Math.max(0, Math.min(pages.length - 1, index));
  pageLabel.textContent = `${currentPage + 1} / ${pages.length}`;
  pagePrev.disabled = currentPage === 0;
  pageNext.disabled = currentPage === pages.length - 1;
  pdfThumbs.querySelectorAll('.pdf-thumb').forEach((item, itemIndex) => {
    const current = itemIndex === currentPage;
    item.classList.toggle('is-current', current);
    if (current) item.setAttribute('aria-current', 'true');
    else item.removeAttribute('aria-current');
  });
  const thumb = pdfThumbs.querySelector('.pdf-thumb.is-current');
  if (thumb) {
    const top = thumb.offsetTop - pdfThumbs.clientHeight / 2 + thumb.clientHeight / 2;
    pdfThumbs.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  }
}

function scrollToPage(index) {
  const next = Math.max(0, Math.min(pages.length - 1, index));
  setCurrent(next);
  const wrapper = pages[next]?.wrapper;
  if (!wrapper) return;
  // 只滚动页面栏；scrollIntoView 会连带滚动隐藏溢出的祖先，裁掉顶部工具栏。
  const top = pdfPages.scrollTop + wrapper.getBoundingClientRect().top - pdfPages.getBoundingClientRect().top - pdfPages.clientTop;
  pdfPages.scrollTo({ top, behavior: 'smooth' });
}

function watchPages() {
  if (typeof IntersectionObserver === 'undefined') return;
  const observer = new IntersectionObserver(entries => {
    const visible = entries.filter(entry => entry.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
    if (!visible) return;
    const index = pages.findIndex(item => item.wrapper === visible.target);
    if (index >= 0 && index !== currentPage) setCurrent(index);
  }, { root: pdfPages, threshold: [0.55, 0.8] });
  pages.forEach(item => observer.observe(item.wrapper));
}

async function paintThumbs() {
  pdfThumbs.hidden = pages.length < 2;
  pdfThumbs.replaceChildren();
  for (const [index, entry] of pages.entries()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'pdf-thumb';
    button.title = `第 ${index + 1} 页`;
    const label = document.createElement('span');
    label.textContent = String(index + 1);
    const canvas = document.createElement('canvas');
    button.append(label, canvas);
    button.addEventListener('click', () => scrollToPage(index));
    pdfThumbs.appendChild(button);
    const unscaled = entry.page.getViewport({ scale: 1 });
    const viewport = entry.page.getViewport({ scale: 132 / unscaled.width });
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.floor(viewport.width * ratio);
    canvas.height = Math.floor(viewport.height * ratio);
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;
    const ctx = canvas.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    await entry.page.render({ canvasContext: ctx, viewport }).promise;
  }
}

async function layout() {
  if (layingOut) { relayout = true; return; }
  layingOut = true;
  try {
    do {
      relayout = false;
      await layoutPass();
    } while (relayout);
  } finally {
    layingOut = false;
  }
}

async function layoutPass() {
  if (!pages.length) return;
  // 补跑轮次会重新数一遍，先归零，避免进度累加超过 100%
  if (renderingInitial) renderedPages = 0;
  // 用页面栏的 clientWidth：它已排除竖向滚动条和左侧缩略图，避免页面横向溢出
  const available = Math.max(80, (pdfPages.clientWidth || pdfViewer.clientWidth || window.innerWidth) - 64);
  const availableHeight = Math.max(80, (pdfPages.clientHeight || window.innerHeight) - 56);
  for (const entry of pages) {
    const { page, wrapper, canvas } = entry;
    const unscaled = page.getViewport({ scale: 1 });
    const fitWidth = Math.max(available / unscaled.width, 0.1);
    const fitHeight = Math.max(availableHeight / unscaled.height, 0.1);
    const fit = fitMode === 'page' ? Math.min(fitWidth, fitHeight) : fitWidth;
    const scale = fit * zoom;
    const viewport = page.getViewport({ scale });
    const ratio = window.devicePixelRatio || 1;
    const width = Math.floor(viewport.width);
    const height = Math.floor(viewport.height);
    wrapper.style.width = width + 'px';
    wrapper.style.height = height + 'px';
    wrapper.style.setProperty('--scale-factor', String(scale));
    canvas.width = Math.floor(viewport.width * ratio);
    canvas.height = Math.floor(viewport.height * ratio);
    canvas.style.width = width + 'px';
    canvas.style.height = height + 'px';
    const ctx = canvas.getContext('2d');
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    await page.render({ canvasContext: ctx, viewport }).promise;
    await renderTextLayer(entry, viewport, scale);
    if (renderingInitial) {
      renderedPages += 1;
      statusText.textContent = `正在渲染页面 ${renderedPages}/${totalPages}`;
      showProgress((renderedPages / totalPages) * 100);
    }
  }
  zoomLabel.textContent = `${Math.round(zoom * 100)}%`;
  fitWidthButton.setAttribute('aria-pressed', String(fitMode === 'width'));
  fitPageButton.setAttribute('aria-pressed', String(fitMode === 'page'));
  if (!thumbsPainted) {
    thumbsPainted = true;
    await paintThumbs();
  }
}

// 文字选择/复制依赖叠加的文本层：canvas 只有像素，这层是按 viewport 定位的透明 span。
// 缩放后重建；重建前先取消上一轮渲染，避免旧 span 残留错位。
async function renderTextLayer(entry, viewport, scale) {
  const { page, textLayer } = entry;
  entry.textLayerTask?.cancel?.();
  textLayer.replaceChildren();
  textLayer.style.setProperty('--scale-factor', String(scale));
  textLayer.style.setProperty('--total-scale-factor', String(scale));
  const task = new pdfjsLib.TextLayer({
    textContentSource: page.streamTextContent(),
    container: textLayer,
    viewport,
  });
  entry.textLayerTask = task;
  try {
    await task.render();
  } catch {
    // 缩放/切换时的 cancel 属正常，不做处理
  }
}

document.getElementById('zoom-in').addEventListener('click', () => {
  zoom = Math.min(zoom * 1.25, 5);
  layout();
});
document.getElementById('zoom-out').addEventListener('click', () => {
  zoom = Math.max(zoom / 1.25, 0.25);
  layout();
});
fitWidthButton.addEventListener('click', () => {
  fitMode = 'width';
  zoom = 1;
  layout();
});
fitPageButton.addEventListener('click', () => {
  fitMode = 'page';
  zoom = 1;
  layout();
});
pagePrev.addEventListener('click', () => scrollToPage(currentPage - 1));
pageNext.addEventListener('click', () => scrollToPage(currentPage + 1));
window.addEventListener('keydown', event => {
  if (!pdfDoc || event.altKey || event.metaKey || event.ctrlKey) return;
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'BUTTON') return;
  if (['ArrowRight', 'ArrowDown', 'PageDown'].includes(event.key)) {
    event.preventDefault();
    scrollToPage(currentPage + 1);
  } else if (['ArrowLeft', 'ArrowUp', 'PageUp'].includes(event.key)) {
    event.preventDefault();
    scrollToPage(currentPage - 1);
  }
});
let resizeTimer = null;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (pdfDoc) layout();
  }, 200);
});
