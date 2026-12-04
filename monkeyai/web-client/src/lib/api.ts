import { LocalizedError } from "./ui-message.ts"

export class ApiError extends LocalizedError {
  status: number
  details: unknown

  constructor(status: number, message?: string, details?: unknown) {
    super(message === undefined ? "webUi.requestFailed" : undefined, message ?? "请求失败")
    this.status = status
    this.details = details
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    credentials: "include",
    ...init,
    headers: {
      ...(init?.body && !(init.body instanceof FormData)
        ? { "Content-Type": "application/json" }
        : {}),
      ...init?.headers,
    },
  })

  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    const message =
      payload?.error?.message ?? payload?.error_description
    throw new ApiError(response.status, message, payload?.error?.references)
  }
  if (response.status === 204) {
    return undefined as T
  }
  return response.json() as Promise<T>
}
