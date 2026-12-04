import { useAuth } from "@/hooks/use-auth"
import { UserAvatar } from "@/components/user-avatar"
import {
  maskEmail,
  maskName,
  useIdentityPreference,
} from "./identity-preference"

export function WorkspaceIdentity({ sidebar = false }: { sidebar?: boolean }) {
  const { user } = useAuth()
  const [hidden] = useIdentityPreference()
  if (!user) return null
  const name = user.name && (hidden ? maskName(user.name) : user.name)
  const email = user.email && (hidden ? maskEmail(user.email) : user.email)
  const identity = (
    <div className="grid min-w-0 flex-1 text-xs">
      <span className="truncate font-medium" title={name || email}>
        {name || email}
      </span>
      {name && email && (
        <span className="truncate text-muted-foreground" title={email}>
          {email}
        </span>
      )}
    </div>
  )
  if (!sidebar) return identity
  return (
    <div className="dw-sidebar-identity">
      <UserAvatar src={hidden ? undefined : user.avatar_url} className="dw-sidebar-avatar" />
      {identity}
    </div>
  )
}
