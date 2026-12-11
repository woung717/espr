import { storage } from "@/utils/storage"

/** Persisted automatic-extraction dose, shared by the setup panel and scale card. */
export const doseStorageKey = "espr.extraction.dose.v1"
export const doseRange = { min: 1, max: 40 } as const
/** The dose steppers move between neighbouring multiples of this step. */
export const doseStepGrams = 0.5
/** Live scale readings in this range can be tapped to become the dose. */
export const weightDoseRange = { min: 10, max: 22 } as const

export function isValidDose(grams: number) {
  return Number.isFinite(grams) && grams >= doseRange.min && grams <= doseRange.max
}

export function isWeightDose(grams: number) {
  return Number.isFinite(grams) && grams >= weightDoseRange.min && grams <= weightDoseRange.max
}

/**
 * Moves a dose to the next 0.5 g grid point in the delta direction instead of
 * offsetting the current value, so an off-grid typed value such as 18.3 steps
 * to 18.5 / 18.0 rather than 18.8 / 17.8.
 */
export function stepDose(value: string, delta: number) {
  const current = Number(value)
  const base = Number.isFinite(current) ? current : doseRange.min
  const units = base / doseStepGrams
  const stepped = (delta < 0 ? Math.ceil(units) - 1 : Math.floor(units) + 1) * doseStepGrams
  return Math.min(doseRange.max, Math.max(doseRange.min, stepped)).toFixed(1)
}

/** Saves a scale reading as the next automatic-extraction dose. */
export function setDoseGrams(grams: number) {
  if (!isValidDose(grams)) return false
  storage.set(doseStorageKey, grams.toFixed(1))
  return true
}
