import { storage } from "@/utils/storage"

/** Persisted automatic-extraction dose, shared by the setup panel and scale card. */
export const doseStorageKey = "espr.extraction.dose.v1"
export const doseRange = { min: 1, max: 40 } as const
/** Live scale readings in this range can be tapped to become the dose. */
export const weightDoseRange = { min: 10, max: 22 } as const

export function isValidDose(grams: number) {
  return Number.isFinite(grams) && grams >= doseRange.min && grams <= doseRange.max
}

export function isWeightDose(grams: number) {
  return Number.isFinite(grams) && grams >= weightDoseRange.min && grams <= weightDoseRange.max
}

/** Saves a scale reading as the next automatic-extraction dose. */
export function setDoseGrams(grams: number) {
  if (!isValidDose(grams)) return false
  storage.set(doseStorageKey, grams.toFixed(1))
  return true
}
