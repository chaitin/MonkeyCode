// [INPUT]: 依赖固定 xterm 与 Unicode 提供方、目标 PTY 尺寸及共享滚动历史上限。
// [OUTPUT]: 提供串行初始化、解析、调整尺寸与内部协议应答。
// [POS]: 内存终端状态边界；不连接网络，不读取剪贴板，不运行输出中的代码。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
var __terminal, __replies = [], __replyBytes = 0, __colors;
function __reply(data) {
  if (data.length > 4096 || __replies.length >= 128 || __replyBytes + data.length > 16384) throw Error('terminal reply budget');
  __replies.push(data);
  __replyBytes += data.length;
}
function __rgb(text) {
  if (/^#[\da-f]{6}$/i.test(text)) return text.slice(1).toLowerCase();
  var match = /^rgb:([\da-f]{1,4})\/([\da-f]{1,4})\/([\da-f]{1,4})$/i.exec(text);
  if (!match) return null;
  return match.slice(1).map(function (part) { return Math.round(parseInt(part, 16) * 255 / (Math.pow(16, part.length) - 1)).toString(16).padStart(2, '0'); }).join('');
}
function __colorReply(code, index, value) {
  var channels = [value.slice(0, 2), value.slice(2, 4), value.slice(4, 6)];
  __reply('\x1b]' + code + ';' + (index === null ? '' : index + ';') + 'rgb:' + channels.map(function (c) { return c + c; }).join('/') + '\x1b\\');
}
function __defaultColor(index) {
  var basic = ['000000','cd0000','00cd00','cdcd00','0000ee','cd00cd','00cdcd','e5e5e5','7f7f7f','ff0000','00ff00','ffff00','5c5cff','ff00ff','00ffff','ffffff'];
  if (index < 16) return basic[index];
  if (index >= 232) { var gray = (8 + (index - 232) * 10).toString(16).padStart(2, '0'); return gray + gray + gray; }
  var n = index - 16, levels = [0, 95, 135, 175, 215, 255];
  return [levels[Math.floor(n / 36)], levels[Math.floor(n / 6) % 6], levels[n % 6]].map(function (v) { return v.toString(16).padStart(2, '0'); }).join('');
}
function __init(cols, rows, scrollback) {
  // resize 会从滚动历史补回屏幕，历史长度必须与浏览器一致。
  __terminal = new Terminal({ cols: cols, rows: rows, scrollback: scrollback, allowProposedApi: true, logLevel: 'off', windowOptions: { getWinSizeChars: true, getScreenSizeChars: true } });
  __terminal.loadAddon(new UnicodeGraphemesAddon());
  __terminal.onData(__reply);
  __colors = { foreground: 'dddddd', background: '151515', cursor: 'dddddd', indexed: {} };
  // 仅客户端显示超链接，执行端状态不保留 URI，且没有剪贴板通道。
  __terminal.parser.registerOscHandler(8, function () { return true; });
  __terminal.parser.registerOscHandler(52, function () { return true; });
  [10, 11, 12].forEach(function (code) {
    var name = ['foreground', 'background', 'cursor'][code - 10];
    __terminal.parser.registerOscHandler(code, function (data) {
      if (data === '?') __colorReply(code, null, __colors[name]);
      else { var value = __rgb(data); if (value) __colors[name] = value; }
      return true;
    });
    __terminal.parser.registerOscHandler(code + 100, function () { __colors[name] = code === 11 ? '151515' : 'dddddd'; return true; });
  });
  __terminal.parser.registerOscHandler(4, function (data) {
    var parts = data.split(';');
    for (var i = 0; i + 1 < parts.length; i += 2) {
      var index = Number(parts[i]);
      if (!Number.isInteger(index) || index < 0 || index > 255) continue;
      if (parts[i + 1] === '?') __colorReply(4, index, __colors.indexed[index] || __defaultColor(index));
      else { var value = __rgb(parts[i + 1]); if (value) __colors.indexed[index] = value; }
    }
    return true;
  });
  __terminal.parser.registerOscHandler(104, function (data) {
    if (!data) __colors.indexed = {};
    else data.split(';').forEach(function (key) { delete __colors.indexed[Number(key)]; });
    return true;
  });
  __terminal.parser.registerCsiHandler({ final: 't' }, function (params) {
    if (params[0] === 18 || params[0] === 19) __reply('\x1b[' + (params[0] === 18 ? 8 : 9) + ';' + __terminal.rows + ';' + __terminal.cols + 't');
    return true;
  });
  return __take();
}
function __memory() {
  // 固定版本的私有布局只在此处用于预算；失配直接失败，不能静默跳过校验。
  var buffers = __terminal._core._bufferService.buffers;
  var total = 8 * 1024 * 1024;
  [buffers.normal, buffers.alt].forEach(function (buffer) {
    for (var row = 0; row < buffer.lines.length; row++) {
      var line = buffer.lines.get(row);
      if (!line || !line._data || !line._combined || !line._extendedAttrs) throw Error('terminal profile mismatch');
      total += line._data.byteLength + 256;
      Object.keys(line._combined).forEach(function (key) { total += 256 + 4 * line._combined[key].length; });
      total += Object.keys(line._extendedAttrs).length * 512;
    }
  });
  if (total > 32 * 1024 * 1024) throw Error('terminal state budget');
  return total;
}
function __take() {
  var result = { replies: __replies, memory: __memory() };
  __replies = []; __replyBytes = 0;
  return result;
}
function __feed(buffer) {
  var complete = false;
  __terminal.write(new Uint8Array(buffer), function () { complete = true; });
  __flush();
  if (!complete) throw Error('terminal parse incomplete');
  return __take();
}
function __resize(cols, rows) { __terminal.resize(cols, rows); __flush(); return __take(); }
function __snapshot() {
  var buffer = __terminal.buffer.active, lines = [];
  for (var i = 0; i < buffer.length; i++) lines.push(buffer.getLine(i).translateToString(true));
  return { cols: __terminal.cols, rows: __terminal.rows, x: buffer.cursorX, y: buffer.cursorY, lines: lines, memory: __memory() };
}
