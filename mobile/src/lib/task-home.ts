/** Time-aware home greetings and launch suggestions shared by native page roots. */
import type { SessionSummary } from '../types';

import { HOME_GREETINGS } from './task-home-copy';

// Share random variants across native page roots; ordinary renders stay stable.
const headlineVariant = Math.random();
const subtitleVariant = Math.random();

/** Resolve paired copy against the phone's local time, including overnight. */
export function getHomeGreeting(now: number = Date.now()): {
  headline: string;
  subtitle: string;
} {
  const hour = new Date(now).getHours();
  const period = HOME_GREETINGS.find(({ startHour, endHour }) =>
    startHour < endHour
      ? hour >= startHour && hour < endHour
      : hour >= startHour || hour < endHour,
  )!;
  const greeting =
    period.greetings[Math.floor(headlineVariant * period.greetings.length)];
  return {
    headline: greeting.headline,
    subtitle:
      greeting.subtitles[
        Math.floor(subtitleVariant * greeting.subtitles.length)
      ],
  };
}

export function getHomeHeadline(now: number = Date.now()): string {
  return getHomeGreeting(now).headline;
}
export const RECENT_TASK_WINDOW_MS = 3 * 60 * 60 * 1000;
export const RECENT_TASK_LIMIT = 5;

/**
 * 近期任务：三小时内有更新、未归档、非子会话，按更新时间从新到旧取前五条。
 *
 * 排序只看时间，不看未读——未读是「我有没有看过」的状态，不该把一条
 * 早就结束的任务顶到刚聊过的任务前面。
 */
export function recentHomeTasks(
  sessions: readonly SessionSummary[],
  now: number,
): SessionSummary[] {
  return sessions
    .filter(task => {
      if (task.archivedAt) return false;
      // 子会话不是独立任务：它从父会话的子任务面板进入
      if (task.parent) return false;
      const age = now - Date.parse(task.updatedAt);
      return age >= 0 && age <= RECENT_TASK_WINDOW_MS;
    })
    .sort(
      (a, b) =>
        (Date.parse(b.updatedAt) || 0) - (Date.parse(a.updatedAt) || 0),
    )
    .slice(0, RECENT_TASK_LIMIT);
}

export interface HomeRecommendation {
  id: string;
  title: string;
  category: string;
  cover: 'report' | 'travel' | 'data';
  /** 自带全部参数、一次交付的完整任务；不能要求用户再补充信息。 */
  prompt: string;
}

export const HOME_RECOMMENDATIONS: readonly HomeRecommendation[] = [
  {
    id: 'dali-trip',
    title: '大理三天两晚怎么玩',
    category: '旅行',
    cover: 'travel',
    prompt:
      '帮我安排大理三天两晚的行程：两个人从昆明出发，人均预算 2500 元，4 月出行，节奏慢，偏爱自然风景和本地菜。按天列出交通方式、住宿区域、餐饮和景点，标出需要提前预订的项目和大致花费，最后附一份行李清单。',
  },
  {
    id: 'qinggan-loop',
    title: '青甘大环线七天，自驾带预算',
    category: '自驾',
    cover: 'travel',
    prompt:
      '帮我做一份青甘大环线七天自驾方案和预算：两个人从西宁出发，租一台 SUV，总预算 12000 元，9 月出行，想覆盖青海湖、茶卡、张掖和敦煌。按天给出路线、里程、落脚城镇、住宿价位、门票和加油的大致花费，标出必须提前订的项。',
  },
  {
    id: 'moving',
    title: '搬家前两周的准备清单',
    category: '生活',
    cover: 'travel',
    prompt:
      '帮我列一份同城搬家的准备清单：一个人住一居室，月底搬，养了一只猫，预算 2000 元。按搬家前 14 天倒排，每一项写清要做什么、找谁来做、大概花多少钱，最后列出搬家当天的先后顺序。',
  },
  {
    id: 'home-workout',
    title: '四周在家练的计划',
    category: '健身',
    cover: 'travel',
    prompt:
      '帮我做一份四周在家健身的计划：久坐上班族，每周练三次，每次 30 分钟，没有器械，目标是减脂和缓解腰背僵硬。按周给出动作、组数、次数和组间休息，说明怎么逐步加量，最后附一份配合的饮食原则。',
  },
  {
    id: 'leave-email',
    title: '年假申请邮件怎么写',
    category: '邮件',
    cover: 'report',
    prompt:
      '帮我写一封年假申请邮件：申请下周三到周五共 3 天年假，手上两个项目在推进，交接给同组的李工，语气正式简洁。给出邮件标题和正文，正文控制在 200 字内，另附一段给李工的交接说明。',
  },
  {
    id: 'weekly-template',
    title: '套上就能用的周报模板',
    category: '写作',
    cover: 'report',
    prompt:
      '给我一份每周复用的周报模板：互联网公司产品经理，向直属上级汇报，要体现进展、数据、风险和下周计划。每一部分配一句填写示例，全文控制在 400 字内，最后给三条让周报更好读的建议。',
  },
  {
    id: 'self-intro',
    title: '一分钟英文自我介绍',
    category: '面试',
    cover: 'report',
    prompt:
      '帮我写一份一分钟英文自我介绍：三年经验的后端开发，主要用 Go 和 PostgreSQL，面一家做跨境电商的海外公司。给出英文正文、中文对照和发音提示，全文按一分钟 130 个词控制。',
  },
  {
    id: 'wedding-speech',
    title: '三分钟的婚礼致辞',
    category: '写作',
    cover: 'report',
    prompt:
      '帮我写一份三分钟的婚礼致辞：是新郎认识十年的发小，想幽默但不冒犯，不讲低俗段子，结尾落在祝福上。给出完整讲稿、停顿提示，再给一个可以现场随口改的简版。',
  },
  {
    id: 'excel-weekly',
    title: '一张自动汇总的周表',
    category: '表格',
    cover: 'data',
    prompt:
      '帮我设计一套能自动汇总的周报表方案：每天记录各渠道的曝光、点击、花费和成交额，要能按周汇总并算出点击率、转化率和 ROI。给出表头结构、需要的公式（含条件求和和去重计数）、三步透视表做法，以及一行填好的示例数据。',
  },
  {
    id: 'rename-photos',
    title: '批量改名图片的脚本',
    category: '代码',
    cover: 'data',
    prompt:
      '帮我写一个批量重命名图片的 Python 脚本：按拍摄日期改成 2026-11-13_001.jpg 这种格式，递归处理子文件夹，遇到重名自动跳过，默认只打印预览、加参数才真正执行。给出完整代码、运行方法和三条使用注意。',
  },
  {
    id: 'reorder-sql',
    title: '算复购率的 SQL',
    category: '代码',
    cover: 'data',
    prompt:
      '帮我写一段算月度复购率的 SQL：表 orders 含 user_id、order_id、paid_at、amount，统计近 12 个月每月下单两次及以上的用户占比。给出完整查询、每个结果字段的含义，以及口径上最容易踩的两个坑。',
  },
  {
    id: 'budget-split',
    title: '月入一万五怎么分钱',
    category: '预算',
    cover: 'data',
    prompt:
      '帮我做一份月入 15000 元的预算分配方案：二线城市，房租加房贷共 4000 元，一个人生活，希望每月存下 3000 元。按比例给出各项额度、每月具体金额和一个记账模板，最后指出最容易超支的两项和控制办法。',
  },
];

export function chooseHomeRecommendations(): HomeRecommendation[] {
  // 每一类封面各取一条，保证三张卡片图文不重样；Fisher–Yates 随机决定左右顺序。
  const selected = (['report', 'travel', 'data'] as const).map(cover => {
    const options = HOME_RECOMMENDATIONS.filter(task => task.cover === cover);
    return options[Math.floor(Math.random() * options.length)];
  });
  for (let i = selected.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [selected[i], selected[j]] = [selected[j], selected[i]];
  }
  return selected;
}
export const LAUNCH_RECOMMENDATIONS = chooseHomeRecommendations();
