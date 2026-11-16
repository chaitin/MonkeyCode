/**
 * [INPUT]: 依赖 ./types 的 HomeGreetingPeriod。
 * [OUTPUT]: 繁體中文（台灣）問候語，時段齊全；條目少於簡中，屬於精選。
 * [POS]: 台灣地區用語的創意文案池。
 * [PROTOCOL]: 時段必須與簡中一致（5-11 / 11-14 / 14-18 / 18-23 / 23-5）。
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
    '腦袋還沒開機？我先來。',
    '手機交代一聲，電腦先忙，你慢慢醒。',
    '先用文字說說要做什麼，不趕著一次到位。',
  ],
  [
    '午休前把它交出去。',
    '手機交代好，電腦接手，你去吃飯。',
    '吃完回來看進度就好。',
  ],
  [
    '下午這段時間最適合推進。',
    '把重複的事交給電腦，你專心做判斷。',
    '手機交代任務，電腦同步跑。',
  ],
  [
    '今天先收到這裡。',
    '手機把雜事交代好，你可以下班了。',
    '進度用電腦盯，你早點休息。',
  ],
  [
    '夜裡也別硬撐。',
    '交代好就好，明天再看結果。',
    '電腦能接著跑，你先睡。',
  ],
]);