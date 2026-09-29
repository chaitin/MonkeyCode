import { MONKEYAI_METHODS as M, type FeedbackResult, type FeedbackSubmitRequest } from '@monkeyai/protocol'
import { connect } from '@/services/acp'

/** 图片以 dataUrl 交给运行时，由运行时解码后经 OAuth 上传；版本与平台由运行时补上。 */
export async function submitFeedback(input: FeedbackSubmitRequest): Promise<FeedbackResult> {
  const client = await connect()
  return client.request(M.feedbackSubmit.name, input)
}
