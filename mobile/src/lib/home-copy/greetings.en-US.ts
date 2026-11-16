/**
 * [INPUT]: depends on HomeGreetingPeriod from ./types.
 * [OUTPUT]: English (US) home greetings covering every period; a curated subset.
 * [POS]: English creative copy pool.
 * [PROTOCOL]: Periods must match zh-CN (5-11 / 11-14 / 14-18 / 18-23 / 23-5).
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
    'Not quite booted yet? I can start.',
    'Tell your phone, let the computer work, wake up slowly.',
    'Say what you need in a few words — no need to get it perfect.',
  ],
  [
    'Hand it off before lunch.',
    'Send it from your phone and go eat.',
    'Check the progress when you get back.',
  ],
  [
    'Early afternoon is good for moving things forward.',
    'Let the computer handle the repetitive parts; keep the judgment calls.',
    'Describe the task on your phone and it runs alongside you.',
  ],
  [
    'Call it a day.',
    'Send the odds and ends from your phone and sign off.',
    'Watch progress on your computer, then rest early.',
  ],
  [
    'Do not push through the night.',
    'Hand it over and look tomorrow.',
    'The computer can keep going — get some sleep.',
  ],
]);