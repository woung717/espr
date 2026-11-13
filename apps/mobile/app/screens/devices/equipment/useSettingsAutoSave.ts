import { useCallback, useEffect, useRef, useState } from "react"

/** Save immutable edit snapshots in order, discarding unsent edits after a failure. */
export function useSettingsAutoSave(
  save: (action: () => Promise<void>, detail?: string) => Promise<boolean>,
) {
  const latestSave = useRef(save)
  latestSave.current = save
  const queued = useRef<Array<{ action: () => Promise<void>; detail: string }>>([])
  const running = useRef(false)
  const mounted = useRef(true)
  const [isSaving, setIsSaving] = useState(false)
  useEffect(() => {
    mounted.current = true
    const actions = queued.current
    return () => {
      mounted.current = false
      actions.length = 0
    }
  }, [])
  const autoSave = useCallback((action: () => Promise<void>, detail: string) => {
    queued.current.push({ action, detail })
    if (running.current) return
    running.current = true
    setIsSaving(true)
    void (async () => {
      try {
        while (mounted.current && queued.current.length) {
          const next = queued.current.shift()!
          if (!(await latestSave.current(next.action, next.detail))) {
            queued.current.length = 0
            break
          }
        }
      } catch {
        queued.current.length = 0
      } finally {
        running.current = false
        if (mounted.current) setIsSaving(false)
      }
    })()
  }, [])
  return { autoSave, isSaving }
}
