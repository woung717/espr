import { act, fireEvent, render } from "@testing-library/react-native"

import { translationsFor } from "@/i18n"
import { ThemeProvider } from "@/theme/context"

import { MachinePresetList } from "./MachinePresetList"

const en = translationsFor("en").equipment

test("duplicate names render newest first and target their hidden IDs independently", async () => {
  const onApply = jest.fn()
  const onRemove = jest.fn()
  const base = {
    name: "Morning",
    unit: "celsius" as const,
    parameters: { pressure: 5, soaking: 2, standstill: 3 },
  }
  const presets = [
    { ...base, id: "older-id", createdAt: "2026-11-14T00:00:00.000Z", wire: 158 },
    { ...base, id: "newer-id", createdAt: "2026-11-15T00:00:00.000Z", wire: 176 },
  ]
  const view = render(
    <ThemeProvider>
      <MachinePresetList
        presets={presets}
        t={en}
        disabled={false}
        onApply={onApply}
        onRemove={onRemove}
      />
    </ThemeProvider>,
  )
  await act(async () => {
    await Promise.resolve()
  })
  const loadButtons = view.getAllByRole("button", { name: "Load preset: Morning" })
  fireEvent.press(loadButtons[0])
  fireEvent.press(loadButtons[1])
  expect(onApply.mock.calls).toEqual([["newer-id"], ["older-id"]])
  fireEvent.press(view.getAllByRole("button", { name: `${en.removePreset}: Morning` })[1])
  expect(onRemove).toHaveBeenCalledWith("older-id")
  expect(view.queryByText("older-id")).toBeNull()
  expect(view.queryByText("newer-id")).toBeNull()
  expect(presets[0].id).toBe("older-id")
})
