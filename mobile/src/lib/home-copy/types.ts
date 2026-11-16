/**
 * [INPUT]: 无外部依赖。
 * [OUTPUT]: 首页创意文案的类型：问候语时段、单条问候、推荐任务。
 * [POS]: 各语种文案文件的共同契约。
 * [PROTOCOL]: 新增字段先改这里，再补所有语种文件。
 */

export interface HomeGreetingCopy {
  headline: string;
  subtitles: readonly string[];
}

export interface HomeGreetingPeriod {
  startHour: number;
  endHour: number;
  greetings: readonly HomeGreetingCopy[];
}

export interface HomeRecommendation {
  id: string;
  title: string;
  category: string;
  cover: "report" | "travel" | "data";
  /** 自带全部参数、一次交付的完整任务；不能要求用户再补充信息。 */
  prompt: string;
}
