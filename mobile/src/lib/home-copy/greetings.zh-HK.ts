/**
 * [INPUT]: 依赖 ./types 的 HomeGreetingPeriod。
 * [OUTPUT]: 繁體中文（香港）問候語，時段齊全；條目少於簡中，屬於精選。
 * [POS]: 香港用語（網絡／項目）的創意文案池。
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
    '未開機？我先頂住。',
    '手機講一聲，電腦先做，你慢慢起身。',
    '先用文字講講要做甚麼，唔急住一次搞掂。',
  ],
  [
    '食飯前交低佢。',
    '手機交代好，電腦接手，你去食飯。',
    '食完返嚟睇進度就得。',
  ],
  [
    '下晝最適合推進。',
    '把重複嘅事交畀電腦，你專心做判斷。',
    '手機交代任務，電腦同步跑。',
  ],
  [
    '今日收到呢度。',
    '手機把雜事交代好，你可以收工。',
    '進度用電腦睇，你早啲休息。',
  ],
  [
    '夜咗唔好硬撐。',
    '交代好就得，聽日再睇結果。',
    '電腦可以繼續跑，你先睡。',
  ],
]);