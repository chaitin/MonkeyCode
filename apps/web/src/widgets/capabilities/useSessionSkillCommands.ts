import { useEffect, useState } from 'react'
import type { SkillCommand } from '@monkeyai/protocol'
import { useSettings } from '@/features/settings/store'
import { useAuth } from '@/entities/account/store'
import { errorMessage } from '@/shared/errors'

const EMPTY: SkillCommand[] = []

/** Refresh from the engine after resource changes; stale replies cannot cross session/account boundaries. */
export function useSessionSkillCommands(sessionId: string, ready: boolean) {
  const accountId = useAuth(s => s.account?.id)
  const get = useSettings(s => s.getSkillCommands)
  const resources = useSettings(s => s.sessionResources[sessionId])
  const revision = `${accountId}:${resources?.instance}:${resources?.snapshot?.state_version}:${resources?.preferencesRevision}`
  const [value, setValue] = useState<{ sessionId: string; revision: string; commands: SkillCommand[]; error?: string } | null>(null)
  useEffect(() => {
    if (!ready) return
    let active = true
    void get(sessionId).then(commands => { if (active) setValue({ sessionId, revision, commands }) })
      .catch(error => { if (active) setValue({ sessionId, revision, commands: [], error: errorMessage(error) }) })
    return () => { active = false }
  }, [sessionId, ready, revision, get])
  const current = ready && value?.sessionId === sessionId && value.revision === revision ? value : null
  return { commands: current?.commands ?? EMPTY, loading: ready && !current, error: current?.error }
}
