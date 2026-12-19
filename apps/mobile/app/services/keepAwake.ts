import { useEffect } from "react"
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake"

import type { DeviceRecord, SessionSnapshot } from "./devices/types"
import type { ExtractionSummary } from "./extraction/types"

export const ACTIVE_WORK_KEEP_AWAKE_TAG = "espr-active-work"
export const AUTOMATIC_REQUEST_KEEP_AWAKE_TAG = "espr-automatic-request"

export function extractionKeepAwakeActive(summary?: ExtractionSummary | null) {
  return !!summary && !["completed", "fault"].includes(summary.phase)
}

/**
 * Manual machine work keeps the screen awake from the first command until the operation and any
 * preheat restore finish. A disconnected uncertainty lock does not hold the screen awake forever.
 */
export function machineKeepAwakeActive(devices: readonly DeviceRecord[]) {
  return devices.some((device) => {
    if (device.category !== "machine") return false
    if (device.preheating === true) return true
    if (device.commandPending === true && device.state === "ready") return true
    if (
      device.operation === "starting" ||
      device.operation === "running" ||
      device.operation === "stopping"
    )
      return true
    return device.operation === "checkDevice" && device.state === "ready"
  })
}

export function activeWorkKeepAwakeActive(
  state: Pick<SessionSnapshot, "automaticExtraction" | "devices">,
) {
  return (
    extractionKeepAwakeActive(state.automaticExtraction) || machineKeepAwakeActive(state.devices)
  )
}

function useKeepAwakeTag(active: boolean, foreground: boolean, tag: string) {
  useEffect(() => {
    if (!active || !foreground) return
    let cancelled = false
    void (async () => {
      try {
        await activateKeepAwakeAsync(tag)
        if (cancelled) await deactivateKeepAwake(tag)
      } catch {
        /* Keep-awake is best effort. */
      }
    })()
    return () => {
      cancelled = true
      void deactivateKeepAwake(tag).catch(() => {})
    }
  }, [active, foreground, tag])
}

/** Keep the phone screen awake while active extraction or machine work runs in the foreground. */
export function useActiveWorkKeepAwake(active: boolean, foreground: boolean) {
  useKeepAwakeTag(active, foreground, ACTIVE_WORK_KEEP_AWAKE_TAG)
}

/** Cover the automatic start request and cooldown before the native shot snapshot exists. */
export function useAutomaticRequestKeepAwake(active: boolean) {
  useKeepAwakeTag(active, true, AUTOMATIC_REQUEST_KEEP_AWAKE_TAG)
}
