// [INPUT]: 依赖 Go 解释器提供的标准 ECMAScript 对象。
// [OUTPUT]: 提供无网络和文件入口的环境与有界任务排空。
// [POS]: xterm 内核宿主适配；定时回调只在本次串行解析中执行。
// [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
var module = { exports: {} };
var exports = module.exports;
var self = globalThis;
var window = globalThis;
var navigator = { userAgent: 'monkeyai-runtime', platform: '', language: 'en-US' };
var performance = { now: function () { return Date.now(); } };
var console = { log: function () {}, warn: function () {}, error: function () {} };
var __tasks = [], __callbacks = {}, __nextTask = 0;
function setTimeout(callback) {
  if (__tasks.length >= 128) throw Error('terminal task budget');
  var id = ++__nextTask;
  __callbacks[id] = callback;
  __tasks.push(id);
  return id;
}
function clearTimeout(id) { delete __callbacks[id]; }
function __flush() {
  var count = 0;
  while (__tasks.length) {
    if (++count > 1024) throw Error('terminal task budget');
    var id = __tasks.shift(), callback = __callbacks[id];
    delete __callbacks[id];
    if (callback) callback();
  }
}
