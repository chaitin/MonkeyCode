/**
 * [INPUT]: 依赖 src/api/http 的 requestJson、src/auth/session 的账号与 token。
 * [OUTPUT]: 提供反馈提交接口与取值上限（分类、正文、满意度）。
 * [POS]: 反馈链路的协议层；界面只调 submitFeedback，不自己拼请求体。
 * [PROTOCOL]: 取值必须与服务端 POST /api/v1/feedback 一致，
 *             对齐 packages/protocol/src/feedback.ts 的 FEEDBACK_CATEGORIES 与上限。
 *             platform 只允许 desktop / mobile / web / other —— 传 'harmony'、'ios'
 *             这类系统名会被服务端拒绝，报「反馈分类或平台无效」。
 */

import { APP_VERSION } from '../build';
import { auth } from '../auth/session';
import { ApiError, joinUrl, requestJson } from './http';
import { accountIdentity } from './settings';

/** 与服务端一致的四类；顺序也是下拉菜单的顺序。 */
export const FEEDBACK_CATEGORIES = ['bug', 'feature', 'experience', 'other'] as const;
export type FeedbackCategory = (typeof FEEDBACK_CATEGORIES)[number];

/** 中文文案；键与服务端取值一一对应。 */
export const FEEDBACK_CATEGORY_LABELS: Record<FeedbackCategory, string> = {
  bug: '问题反馈',
  feature: '功能建议',
  experience: '使用体验',
  other: '其他',
};

/** 正文按码点计数，与服务端校验一致。 */
export const FEEDBACK_CONTENT_MAX = 5000;
export const FEEDBACK_RATING_MIN = 1;
export const FEEDBACK_RATING_MAX = 5;

/** 客户端平台取值。App 只会在手机上运行，因此固定 mobile。 */
export const FEEDBACK_PLATFORM = 'mobile';

export interface FeedbackDraft {
  category: FeedbackCategory;
  content: string;
  /** 1–5；未评分时不传 */
  rating?: number;
}

function assertAccount(key: string): void {
  const current = auth.current();
  if (!current) throw new Error('请先登录');
  const next = accountIdentity();
  if (next !== key)
    throw new ApiError('account_changed', 0, '账号已切换，请重试');
}

/**
 * 提交一条反馈。
 *
 * 正文与满意度都可选，但服务端要求至少有一项有内容——界面层已经拦过，
 * 这里再兜一次，避免发一次必然 400 的请求。
 */
export async function submitFeedback(
  draft: FeedbackDraft,
  idempotencyKey: string,
): Promise<void> {
  const session = auth.current();
  if (!session) throw new Error('请先登录');
  const key = accountIdentity();
  const token = await auth.accessToken();
  assertAccount(key);

  const text = draft.content.trim();
  if (!text && draft.rating === undefined) {
    throw new Error('请填写问题描述或打分');
  }
  if ([...text].length > FEEDBACK_CONTENT_MAX) {
    throw new Error(`问题描述最多 ${FEEDBACK_CONTENT_MAX} 字`);
  }
  const rating =
    draft.rating !== undefined &&
    Number.isInteger(draft.rating) &&
    draft.rating >= FEEDBACK_RATING_MIN &&
    draft.rating <= FEEDBACK_RATING_MAX
      ? draft.rating
      : undefined;

  const result = await requestJson<unknown>(
    joinUrl(session.serverUrl, '/api/v1/feedback'),
    {
      method: 'POST',
      token,
      noRedirect: true,
      headers: { 'Idempotency-Key': idempotencyKey },
      multipart: {
        category: draft.category,
        // platform 必须是协议里的客户端类型，不是系统名
        platform: FEEDBACK_PLATFORM,
        client_version: APP_VERSION,
        ...(text ? { content: text } : {}),
        ...(rating !== undefined ? { rating: String(rating) } : {}),
      },
    },
    'feedback',
  );
  assertAccount(key);
  if (!result || typeof result !== 'object') {
    throw new Error('未收到有效的反馈提交结果');
  }
}
