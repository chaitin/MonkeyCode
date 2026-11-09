/**
 * [INPUT]: 无依赖，只处理字符串。
 * [OUTPUT]: `stripAnsi` 剥离 ANSI 转义序列，`createTerminalBuffer` / `pushTerminalOutput`
 *           维护一个带上限的回滚文本缓冲。
 * [POS]: 纯文本终端的最底层；页面只拿「已经可以逐行显示的文字」，不引 xterm。
 * [PROTOCOL]: 终端输出是带控制序列的原始字节流；手机端不解释光标定位，
 *             只保留可读文字 + 换行，回滚上限与服务端 TERMINAL_SCROLLBACK 一致。
 */

/** 一行里可能出现的 C0 控制字符：除 \n / \t 外全部丢弃。 */
function isCsiFinal(code: number): boolean {
  return code >= 0x40 && code <= 0x7e;
}

/**
 * 剥离 ANSI 转义序列。
 *
 * 覆盖终端实际会发的几类：
 * - CSI（颜色、清行、光标移动）：ESC [ … 终止字节
 * - OSC / DCS / SOS / PM / APC（标题、超链接、私有数据）：ESC ] / P / X / ^ / _ … BEL 或 ST
 * - 其他双字节转义与字符集选择（ESC ( B 等）
 * - 除换行、制表符以外的 C0 控制字符
 *
 * 不解释 SGR 语义，也不保留颜色：手机端按纯文本显示。
 */
export function stripAnsi(input: string): string {
  if (!input) return '';

  const out: string[] = [];
  let index = 0;

  while (index < input.length) {
    const ch = input[index];

    if (ch === '\x1b') {
      const next = input[index + 1];
      if (next === '[') {
        // CSI：跳到 0x40–0x7e 的终止字节
        index += 2;
        while (index < input.length && !isCsiFinal(input.charCodeAt(index))) {
          index += 1;
        }
        index += 1;
        continue;
      }
      if (
        next === ']' ||
        next === 'P' ||
        next === 'X' ||
        next === '^' ||
        next === '_'
      ) {
        // OSC / DCS 一类字符串序列：BEL 或 ESC \ 结束
        index += 2;
        while (index < input.length) {
          if (input[index] === '\x07') {
            index += 1;
            break;
          }
          if (input[index] === '\x1b' && input[index + 1] === '\\') {
            index += 2;
            break;
          }
          index += 1;
        }
        continue;
      }
      // 双字节转义；字符集选择再多吃掉一个字节（ESC ( B）
      index += 2;
      if (
        next === '(' ||
        next === ')' ||
        next === '*' ||
        next === '+' ||
        next === '#' ||
        next === '%'
      ) {
        index += 1;
      }
      continue;
    }

    if (ch === '\n' || ch === '\t') {
      out.push(ch);
      index += 1;
      continue;
    }

    const code = input.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) {
      index += 1;
      continue;
    }

    out.push(ch);
    index += 1;
  }

  return out.join('');
}

/* ---------------- 回滚缓冲 ---------------- */

export interface TerminalBuffer {
  /** 已经确定的整行（已剥离 ANSI） */
  lines: string[];
  /** 最后一个换行之后的半行；原样保存，显示时再剥离 */
  pending: string;
}

/**
 * 一行原始文本 → 可显示文字。
 *
 * 先去掉行尾的 CR（PTY 的 CRLF 换行），再按 `\r` 覆盖只留最后一次内容
 * （进度条），最后剥离 ANSI。顺序不能反：先剥 CR 会把整行吞掉。
 */
function visibleLine(raw: string): string {
  const withoutCRLF = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
  const overwritten = withoutCRLF.slice(withoutCRLF.lastIndexOf('\r') + 1);
  return stripAnsi(overwritten);
}

/** 半行也不能无限增长：超长时截断尾部，保留最近的内容。 */
const MAX_PENDING_CHARS = 64 * 1024;

export function createTerminalBuffer(): TerminalBuffer {
  return { lines: [], pending: '' };
}

/**
 * 追加一段终端输出。
 *
 * - 以 `\n` 切行；最后一截留在 pending，等下一段补完；
 * - 同一行里出现 `\r` 时只保留最后一次回车之后的内容（进度条覆盖）；
 * - 超过 `maxLines` 丢最旧的行，避免长时间运行把内存吃满。
 *
 * 返回新对象，方便直接塞进 useState。
 */
export function pushTerminalOutput(
  buffer: TerminalBuffer,
  data: string,
  maxLines: number = 2000,
): TerminalBuffer {
  if (!data) return buffer;

  const text = buffer.pending + data;
  const parts = text.split('\n');
  const pending = parts.pop() ?? '';

  const lines = buffer.lines.slice();
  for (const part of parts) {
    lines.push(visibleLine(part));
  }

  const trimmed =
    maxLines > 0 && lines.length > maxLines
      ? lines.slice(lines.length - maxLines)
      : lines;

  return {
    lines: trimmed,
    pending:
      pending.length > MAX_PENDING_CHARS
        ? pending.slice(pending.length - MAX_PENDING_CHARS)
        : pending,
  };
}

/** 把缓冲拼成可直接塞进一个 Text 的整段文字；空缓冲返回空串。 */
export function bufferText(buffer: TerminalBuffer): string {
  const visible = visibleLine(buffer.pending);
  const body = buffer.lines.join('\n');
  if (visible.length === 0) return body;
  return body.length === 0 ? visible : `${body}\n${visible}`;
}
