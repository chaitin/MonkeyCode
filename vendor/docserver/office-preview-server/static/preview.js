/**
 * [INPUT]: 读取本机服务的转换进度、分页产物和桌面宿主的语言变更。
 * [OUTPUT]: 展示当前语言的只读控件与进度；保留页码、缩放、文字选区和工作簿状态。
 * [POS]: Office 独立视图控制器。PDF.js 绘制原文，语言切换只更新外壳和工作表控件名称。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { previewMessages } from '/preview-locale.js';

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

let pdfjsLib, pdfDoc = null;
let pages = [];
let currentPage = 0;
let requestedScroll = null;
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
let locale;
let copy;
let number;
let percent;
let statusState = { key: 'parsing' };

function formatBytes(value) {
  const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte'];
  let size = value, unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit++;
  }
  return new Intl.NumberFormat(locale, {
    style: 'unit', unit: units[unit], unitDisplay: 'short', maximumFractionDigits: unit && size < 100 ? 1 : 0,
  }).format(size);
}

function updateStatus() {
  const { key, current, total, received, fraction } = statusState;
  if (key === 'pages') {
    statusText.textContent = copy.pages.replace('{current}', number.format(current)).replace('{total}', number.format(total));
    return;
  }
  const parts = [copy[key]];
  if (total > 0) parts.push(received === undefined ? formatBytes(total) : formatBytes(received) + ' / ' + formatBytes(total));
  if (fraction !== undefined) parts.push(percent.format(fraction));
  statusText.textContent = parts.join(' · ');
}
function setStatus(state) {
  statusState = state;
  updateStatus();
}
function labelThumbnail(button, index) {
  const n = number.format(index + 1);
  button.title = copy.page.replace('{n}', n);
  button.setAttribute('aria-label', button.title);
  button.querySelector('span').textContent = n;
}
function updateNumbers() {
  pageLabel.textContent = number.format(currentPage + 1) + ' / ' + number.format(pages.length || 1);
  zoomLabel.textContent = percent.format(zoom);
}
function updateWorkbookLabels() {
  // 工作簿在不透明来源的沙箱里。只发送公开控件名称，不传文件、URL 或设备凭据。
  if (html.hasAttribute('src')) html.contentWindow?.postMessage({
    type: 'office-workbook-locale', locale, address: copy.address, value: copy.value,
  }, '*');
}
function applyLocale(tag) {
  const next = Object.hasOwn(previewMessages, tag) ? tag : 'zh-CN';
  if (locale === next) return;
  locale = next;
  copy = previewMessages[locale];
  number = new Intl.NumberFormat(locale);
  percent = new Intl.NumberFormat(locale, { style: 'percent' });
  const rtl = locale === 'ar';
  document.documentElement.lang = locale;
  document.documentElement.dir = rtl ? 'rtl' : 'ltr';
  document.title = copy.title;
  for (const el of document.querySelectorAll('[data-text]')) el.textContent = copy[el.dataset.text];
  for (const el of document.querySelectorAll('[data-title]')) el.title = copy[el.dataset.title];
  for (const el of document.querySelectorAll('[data-action]')) {
    el.title = copy[el.dataset.action];
    el.setAttribute('aria-label', el.title);
  }
  pagePrev.textContent = rtl ? '›' : '‹';
  pageNext.textContent = rtl ? '‹' : '›';
  updateNumbers();
  updateStatus();
  pdfThumbs.querySelectorAll('.pdf-thumb').forEach(labelThumbnail);
  updateWorkbookLabels();
}
applyLocale(location.hash.slice(1));
window.addEventListener('monkeyai:preview-locale', ({ detail }) => {
  if (!Object.hasOwn(previewMessages, detail) || detail === locale) return;
  history.replaceState(null, '', '#' + detail);
  applyLocale(detail);
});
html.addEventListener('load', updateWorkbookLabels);
document.getElementById('retry').addEventListener('click', () => location.reload());

const es = new EventSource(`${base}/events?t=${encodeURIComponent(token)}`);
es.addEventListener('state', (e) => {
  const { phase } = JSON.parse(e.data);
  setStatus({ key: phase === 'parsing' ? 'parsing' : 'waiting' });
  showIndeterminate();
});
es.addEventListener('progress', (e) => {
  const { phase, received, total, percent: value, stage } = JSON.parse(e.data);
  if (phase === 'parsing') {
    const key = ['reading', 'fonts', 'layout', 'render', 'done'].includes(stage) ? stage : 'parsing';
    setStatus({ key, total, fraction: (value ?? 0) / 100 });
    showProgress(Math.max(2, value ?? 0));
  } else if (typeof received === 'number' && total > 0) {
    setStatus({ key: 'reading', total, received, fraction: received / total });
    showProgress(received / total * 100);
  } else {
    setStatus({ key: 'reading', total });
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
    setStatus({ key: 'drawing' });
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
      const { code, message } = JSON.parse(e.data);
      showError(message, code);
    } catch (_) {}
  }
});

function showError(message, code) {
  status.className = 'err';
  status.style.display = 'flex';
  setStatus({ key: code === 'timeout' ? 'timeout' : 'failed' });
  document.getElementById('diagnostic').textContent = message || '';
  document.getElementById('error-details').hidden = !message;
  document.getElementById('retry').hidden = false;
  progressWrap.hidden = true;
}

async function renderPdf(url) {
  // 先显示当前语言的等待状态。只有分页文档需要加载 PDF.js，工作簿直接使用自身的只读视图。
  pdfjsLib = await import('/vendor/pdf.js');
  pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.js';
  pdfDoc = await pdfjsLib.getDocument(url).promise;
  pdfViewer.style.display = 'flex';
  pages = [];
  currentPage = 0;
  pdfPages.innerHTML = '';
  pdfThumbs.replaceChildren();
  totalPages = pdfDoc.numPages;
  pdfPages.toggleAttribute('data-multipage', totalPages > 1);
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
  updateNumbers();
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
  const target = Math.max(0, Math.min(pdfPages.scrollHeight - pdfPages.clientHeight, top));
  requestedScroll = Math.abs(pdfPages.scrollTop - target) <= 1 ? null : target;
  pdfPages.scrollTo({ top: target, behavior: 'smooth' });
}

function watchPages() {
  // 窄窗可同时显示数个完整页面。按视口顶端定位，避免下一张刚出现的页面抢走页码。
  pdfPages.onscroll = () => {
    if (requestedScroll !== null) {
      if (Math.abs(pdfPages.scrollTop - requestedScroll) <= 1) requestedScroll = null;
      return;
    }
    const top = pdfPages.getBoundingClientRect().top + pdfPages.clientTop + 1;
    let first = 0, last = pages.length - 1;
    while (first < last) {
      const middle = Math.ceil((first + last) / 2);
      if (pages[middle].wrapper.getBoundingClientRect().top <= top) first = middle;
      else last = middle - 1;
    }
    if (currentPage !== first) setCurrent(first);
  };
}
for (const event of ['wheel', 'pointerdown', 'touchstart']) {
  pdfPages.addEventListener(event, () => { requestedScroll = null; }, { passive: true });
}

async function paintThumbs() {
  pdfThumbs.hidden = pages.length < 2;
  pdfThumbs.replaceChildren();
  for (const [index, entry] of pages.entries()) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'pdf-thumb';
    const label = document.createElement('span');
    const canvas = document.createElement('canvas');
    button.append(label, canvas);
    labelThumbnail(button, index);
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
    if (entry === pages[pages.length - 1]) pdfPages.style.setProperty('--last-page-height', height + 'px');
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
      setStatus({ key: 'pages', current: renderedPages, total: totalPages });
      showProgress((renderedPages / totalPages) * 100);
    }
  }
  updateNumbers();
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
  if ([locale === 'ar' ? 'ArrowLeft' : 'ArrowRight', 'ArrowDown', 'PageDown'].includes(event.key)) {
    event.preventDefault();
    scrollToPage(currentPage + 1);
  } else if ([locale === 'ar' ? 'ArrowRight' : 'ArrowLeft', 'ArrowUp', 'PageUp'].includes(event.key)) {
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
