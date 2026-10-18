/**
 * [INPUT]: 依赖反馈协议及控制端账号请求入口。
 * [OUTPUT]: 提供 submitFeedback，提交当前客户端的反馈和截图。
 * [POS]: 账号业务；执行设备切换不改变提交身份或客户端版本来源。
 * [PROTOCOL]: 变更时更新此头部，然后检查 guidelines.md
 */
import { MONKEYAI_METHODS as M, type FeedbackResult, type FeedbackSubmitRequest } from '@monkeyai/protocol'
import { requestAccount } from '@/services/account'

/** 图片以 dataUrl 交给运行时，由运行时解码后经 OAuth 上传；版本与平台由运行时补上。 */
export async function submitFeedback(input: FeedbackSubmitRequest): Promise<FeedbackResult> {
  return requestAccount(M.feedbackSubmit.name, input)
}
