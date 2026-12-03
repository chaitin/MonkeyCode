import { useEffect } from "react"
import { CLIENT_ENTRY_URL } from "@/lib/routes"

export function ClientEntryRedirect() {
  useEffect(() => {
    window.location.replace(CLIENT_ENTRY_URL)
  }, [])
  return null
}
