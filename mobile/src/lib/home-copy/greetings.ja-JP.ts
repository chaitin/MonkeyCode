/**
 * [INPUT]: ./types の HomeGreetingPeriod に依存。
 * [OUTPUT]: 日本語のホーム挨拶。全時間帯を網羅した抜粋版。
 * [POS]: 日本語のクリエイティブ文案プール。
 * [PROTOCOL]: 時間帯は zh-CN と一致させる（5-11 / 11-14 / 14-18 / 18-23 / 23-5）。
 */
import type { HomeGreetingPeriod } from "./types";
const PERIODS = [
  { startHour: 5, endHour: 11 },
  { startHour: 11, endHour: 14 },
  { startHour: 14, endHour: 18 },
  { startHour: 18, endHour: 23 },
  { startHour: 23, endHour: 5 },
];

function build(
  copy: string[][],
): HomeGreetingPeriod[] {
  return PERIODS.map((period, index) => ({
    ...period,
    greetings: [{ headline: copy[index][0], subtitles: copy[index].slice(1) }],
  }));
}

export const greetings: readonly HomeGreetingPeriod[] = build([
  [
    'まだ頭が起きていませんか？私が始めます。',
    'スマートフォンで伝えて、パソコンに任せて、ゆっくり起きてください。',
    'やりたいことを一言で。完璧である必要はありません。',
  ],
  [
    '昼休みの前に任せてしまいましょう。',
    'スマートフォンから伝えて、食事に行ってください。',
    '戻ってから進捗を確認すれば大丈夫です。',
  ],
  [
    '午後の早い時間は前に進めるのに向いています。',
    '繰り返しの作業はパソコンに、判断はあなたが。',
    'スマートフォンで伝えれば、並行して進みます。',
  ],
  [
    '今日はここまでにしましょう。',
    '細かい用事はスマートフォンから伝えて、退勤できます。',
    '進捗はパソコンで確認し、早めに休んでください。',
  ],
  [
    '夜中に無理をしないでください。',
    '伝えておけば大丈夫。結果は明日見ましょう。',
    'パソコンは動き続けます。先に休んでください。',
  ],
]);