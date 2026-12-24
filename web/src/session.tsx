import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react'
import type { WorkspaceRole } from '../../shared/types.ts'
import { api } from './api.ts'

export interface User {
  id: string
  name: string
  email: string
  role: WorkspaceRole
  workspaceName: string
  isDemo: boolean
}

interface Session {
  user: User | null
  demoEnabled: boolean
  mailConfigured: boolean
}

interface SessionValue extends Session {
  ready: boolean
  refresh: () => Promise<void>
}

const Context = createContext<SessionValue | null>(null)

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const refresh = useCallback(async () => {
    setSession(await api.get<Session>('/session').catch(() => ({ user: null, demoEnabled: false, mailConfigured: false })))
  }, [])
  useEffect(() => {
    void refresh()
  }, [refresh])
  const value = session ?? { user: null, demoEnabled: false, mailConfigured: false }
  return <Context value={{ ...value, ready: session !== null, refresh }}>{children}</Context>
}

export function useSession() {
  return useContext(Context)!
}

/** For pages behind the sign-in, where a user is always there. */
export function useUser() {
  const user = useSession().user!
  return { ...user, canEdit: user.role !== 'viewer', isOwner: user.role === 'owner' }
}
