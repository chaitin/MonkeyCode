import { createElement } from "react"
import { LocalizedMessage } from "@/components/localized-message"
import type { ToastInput } from "@/components/motion/animated-toast-stack"
import { uiError } from "./ui-message"
import { ApiError } from "./api"

export function requestErrorToast(
  error: unknown,
  retry?: ToastInput["action"]
): ToastInput {
  return {
    status: "error",
    title: error instanceof Error
      ? createElement(LocalizedMessage, { message: uiError(error, "webUi.requestFailed") })
      : String(error),
    action: error instanceof ApiError && error.status === 403 ? undefined : retry,
  }
}
