import type { DeviceChannel } from "./device-connection"

export type ComposerChoice = { mode: string; expertId: string }
export type ComposerConfig = ComposerChoice & { revision?: number; pendingExpertSwitch?: boolean }
export function observedConfig(
  session: Record<string, unknown>
): ComposerConfig {
  const rev = session.configurationRevision
  return {
    ...(session.pendingExpertSwitch ? { pendingExpertSwitch: true } : {}),
    mode: typeof session.mode === "string" ? session.mode : "",
    expertId: typeof session.expertId === "string" ? session.expertId : "",
    revision:
      typeof rev === "number" && Number.isSafeInteger(rev) && rev >= 0
        ? rev
        : undefined,
  }
}
export async function configureComposer(
  ch: DeviceChannel,
  sessionId: string,
  revision: number,
  change: { mode: string } | { expertId: string }
) {
  if (!ch.canWrite || !Number.isSafeInteger(revision) || revision < 0)
    throw new Error("当前无法更改会话设置。")
  const permission = "mode" in change
  if (permission && !["auto", "bypassPermissions"].includes(change.mode))
    throw new Error("不支持的执行权限。")
  await ch.request(
    permission ? "session/set_mode" : "_monkeyai/session/expert/set",
    {
      sessionId,
      ...(permission ? { modeId: change.mode } : change),
      _meta: { expectedRevision: revision },
    }
  )
}
