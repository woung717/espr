import { I18nManager } from "react-native"
import * as Localization from "expo-localization"

import en, { Translations } from "./en"
import ko from "./ko"

export type { Translations }

const resources = { en, ko }
const supportedTags = Object.keys(resources)

function pickSupportedLocale(): Localization.Locale | undefined {
  return Localization.getLocales().find((locale) =>
    supportedTags.includes(locale.languageTag.split("-")[0]),
  )
}

let rtl = false

/** Resolve the device locale once during app bootstrap and configure native RTL support. */
export function initializeI18n() {
  rtl = pickSupportedLocale()?.textDirection === "rtl"
  I18nManager.allowRTL(rtl)
}

/** Whether the current app locale is right-to-left. */
export const isRTL = () => rtl

/** Returns the typed label tree for a language tag. */
export const translationsFor = (language: string | null | undefined): Translations => {
  const primaryTag = language?.split("-")[0]
  return primaryTag === "ko" ? ko : en
}
