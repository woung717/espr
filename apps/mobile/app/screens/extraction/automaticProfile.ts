import { useEffect, useRef } from "react"
import { temperatureFromWire } from "@espr/happygo-ble"

import type { AutomaticExtractionSession } from "@/services/devices/types"
import { DEV_DEFAULT_PROFILE } from "@/services/extraction/devSimulation"
import type { ExtractionProfile } from "@/services/extraction/types"

export interface RecipeValues {
  name?: string
  wire?: number
  temperature?: number
  unit: "celsius" | "fahrenheit"
  pressure?: number
  soaking?: number
  standstill?: number
  extraction?: number
}

export function profileValues(profile: ExtractionProfile): RecipeValues {
  return {
    name: profile.name,
    wire: profile.wire,
    temperature: temperatureFromWire(profile.wire, profile.unit),
    unit: profile.unit,
    pressure: profile.parameters.pressure,
    soaking: profile.parameters.soaking,
    standstill: profile.parameters.standstill,
    extraction: profile.parameters.extraction,
  }
}

/** Resolve the active/start recipes once so the panel does not repeat dev fallbacks. */
export function resolveAutomaticProfile({
  localProfile,
  storedProfile,
  currentProfile,
  devSimulation,
}: {
  localProfile?: ExtractionProfile | null
  storedProfile?: ExtractionProfile | null
  currentProfile?: ExtractionProfile | null
  devSimulation: boolean
}) {
  const fallback = devSimulation ? DEV_DEFAULT_PROFILE : undefined
  const activeProfile = localProfile ?? storedProfile ?? currentProfile ?? fallback
  return {
    activeProfile,
    // A non-dev start uses only a saved profile; dev builds can start from the
    // current machine settings or their built-in example.
    startProfile: devSimulation ? activeProfile : storedProfile,
  }
}

/** Ask the session to persist the current machine recipe once per connection. */
export function useEnsureAutomaticProfile({
  session,
  machineId,
  enabled,
  targetWire,
  currentWork,
  storedProfile,
  localProfile,
}: {
  session: AutomaticExtractionSession | null
  machineId?: string
  enabled: boolean
  targetWire: number | null | undefined
  currentWork: unknown
  storedProfile?: ExtractionProfile | null
  localProfile?: ExtractionProfile | null
}) {
  const ensured = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (
      !session ||
      !enabled ||
      !machineId ||
      storedProfile ||
      localProfile ||
      !currentWork ||
      targetWire == null ||
      ensured.current === machineId
    )
      return
    ensured.current = machineId
    void session.ensureAutomaticExtractionProfile(machineId).catch(() => {
      ensured.current = undefined
    })
  }, [currentWork, enabled, localProfile, machineId, session, storedProfile, targetWire])
}
