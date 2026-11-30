import { useEffect, useRef, useState } from "react"

import { sessionErrorCode } from "@/services/SessionFailure"

import type { EquipmentTranslations } from "./equipment/ControlParts"

/** Shared command error, pending and transient-toast state for device controls. */
export function useEquipmentActions(t: EquipmentTranslations) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()
  const [toast, setToast] = useState<string>()
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current)
    },
    [],
  )
  async function act(action: () => Promise<void>) {
    setError(undefined)
    setPending(true)
    try {
      await action()
      return true
    } catch (reason) {
      const code = sessionErrorCode(reason)
      setError(
        code === "invalidSetting" ? t.invalid : code === "stopUnconfirmed" ? t.check : t.error,
      )
      return false
    } finally {
      setPending(false)
    }
  }
  function notify(message: string) {
    setToast(message)
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(undefined), 2200)
  }
  async function save(action: () => Promise<void>, detail?: string) {
    if (!(await act(action))) return false
    notify(detail ? `${t.saved} · ${detail}` : t.saved)
    return true
  }
  return { pending, error, setError, toast, notify, act, save }
}
