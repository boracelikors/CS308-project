import { useEffect, useState, useSyncExternalStore } from 'react'
import { createAgentConsole } from './agentConsole.js'
import * as api from './supportApi.js'

// Connects while the page is open. Returns [state, agentConsole].
export function useAgentConsole() {
  const [agentConsole] = useState(() => createAgentConsole({ api, openSocket: api.openSupportSocket }))
  const state = useSyncExternalStore(agentConsole.subscribe, agentConsole.getState)

  useEffect(() => {
    agentConsole.start()
    window.addEventListener('online', agentConsole.wake)
    return () => {
      window.removeEventListener('online', agentConsole.wake)
      agentConsole.stop()
    }
  }, [agentConsole])

  return [state, agentConsole]
}
