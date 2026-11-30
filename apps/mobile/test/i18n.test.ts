import { initializeI18n, isRTL, translationsFor } from "../app/i18n"
import en from "../app/i18n/en"
import ko from "../app/i18n/ko"

function flatten(value: object, prefix = ""): string[] {
  return Object.entries(value).flatMap(([key, entry]) => {
    const path = prefix ? `${prefix}.${key}` : key
    return entry && typeof entry === "object" ? flatten(entry, path) : [path]
  })
}

describe("i18n", () => {
  test("English and Korean label trees expose the same keys", () => {
    expect(flatten(ko).sort()).toEqual(flatten(en).sort())
  })

  test("every label is a non-empty string", () => {
    for (const [language, tree] of [
      ["en", en],
      ["ko", ko],
    ] as const) {
      for (const key of flatten(tree)) {
        const value = key
          .split(".")
          .reduce<unknown>((current, part) => (current as Record<string, unknown>)[part], tree)
        expect(`${language}.${key}: ${String(value)}`).not.toMatch(/: $/)
      }
    }
  })

  test("locale lookup chooses Korean only for Korean tags", () => {
    expect(translationsFor("ko-KR")).toBe(ko)
    expect(translationsFor("en-US")).toBe(en)
    expect(translationsFor(undefined)).toBe(en)
  })

  test("bootstrap resolves the device locale without enabling RTL for English", () => {
    initializeI18n()
    expect(isRTL()).toBe(false)
  })
})
