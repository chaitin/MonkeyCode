/**
 * [INPUT]: ./types의 HomeGreetingPeriod에 의존합니다.
 * [OUTPUT]: 한국어 홈 인사말. 모든 시간대를 포함한 발췌본입니다.
 * [POS]: 한국어 크리에이티브 문구 풀.
 * [PROTOCOL]: 시간대는 zh-CN과 같아야 합니다(5-11 / 11-14 / 14-18 / 18-23 / 23-5).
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
    '아직 머리가 안 켜졌나요? 제가 시작할게요.',
    '휴대폰으로 알려 주세요. 컴퓨터가 하고, 천천히 깨세요.',
    '하고 싶은 일을 한마디로. 완벽할 필요는 없습니다.',
  ],
  [
    '점심 전에 넘겨 두세요.',
    '휴대폰으로 보내고 식사하러 가세요.',
    '돌아와서 진행 상황만 확인하면 됩니다.',
  ],
  [
    '이른 오후가 일을 밀어붙이기 좋습니다.',
    '반복 작업은 컴퓨터에, 판단은 직접 하세요.',
    '휴대폰으로 알려 주면 나란히 진행됩니다.',
  ],
  [
    '오늘은 여기까지 합시다.',
    '자잘한 일은 휴대폰으로 넘기고 퇴근하세요.',
    '진행 상황은 컴퓨터로 보고 일찍 쉬세요.',
  ],
  [
    '밤에 무리하지 마세요.',
    '넘겨 두면 됩니다. 결과는 내일 보세요.',
    '컴퓨터는 계속 돌아갑니다. 먼저 주무세요.',
  ],
]);