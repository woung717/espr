import { SCALE_MODEL_IDS as BLACKMIRROR_MODEL_IDS } from "@espr/blackmirror-ble"
import {
  MODEL_IDS as BOOKOO_MODEL_IDS,
  MODELS as BOOKOO_PROFILES,
  type ScaleModelId as BookooModelId,
} from "@espr/bookoo-ble"
import {
  MODEL_IDS as FELICITA_MODEL_IDS,
  MODELS as FELICITA_PROFILES,
  type ScaleModelId as FelicitaModelId,
} from "@espr/felicita-ble"
import { MODEL_IDS as HAPPYGO_MODEL_IDS, type MachineModelId } from "@espr/happygo-ble"

export const MACHINE_MODELS = HAPPYGO_MODEL_IDS
export const BLACKMIRROR_SCALE_MODELS = BLACKMIRROR_MODEL_IDS
export const BOOKOO_MODELS = BOOKOO_MODEL_IDS
export const FELICITA_MODELS = FELICITA_MODEL_IDS
export const SCALE_MODELS = [
  ...BLACKMIRROR_MODEL_IDS,
  ...BOOKOO_MODEL_IDS,
  ...FELICITA_MODEL_IDS,
] as const
export type BlackMirrorScaleModelId = (typeof BLACKMIRROR_MODEL_IDS)[number]
export type ScaleModelId = (typeof SCALE_MODELS)[number]
export type DeviceModel = MachineModelId | ScaleModelId

export function isBlackMirrorScaleModel(model: string): model is BlackMirrorScaleModelId {
  return (BLACKMIRROR_MODEL_IDS as readonly string[]).includes(model)
}

export function isBookooModel(model: string): model is BookooModelId {
  return (BOOKOO_MODEL_IDS as readonly string[]).includes(model)
}

export function isFelicitaModel(model: string): model is FelicitaModelId {
  return (FELICITA_MODEL_IDS as readonly string[]).includes(model)
}

export function scaleRequiresBond(model: DeviceModel): boolean {
  return isBlackMirrorScaleModel(model) && model !== "OLD_DOUBLE"
}

/** Human-readable model names used where the protocol cannot identify the model. */
export function scaleModelLabel(model: DeviceModel): string {
  if (isFelicitaModel(model)) return FELICITA_PROFILES[model].displayName
  if (isBookooModel(model)) return BOOKOO_PROFILES[model].displayName
  return model
}
