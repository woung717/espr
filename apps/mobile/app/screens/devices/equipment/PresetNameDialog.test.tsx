import { Modal } from "react-native"
import { fireEvent, render } from "@testing-library/react-native"

import { translationsFor } from "@/i18n"
import { ThemeProvider } from "@/theme/context"

import { PresetNameDialog } from "./PresetNameDialog"

const en = translationsFor("en").equipment

test("preset naming renders inside its existing sheet and submits a non-empty name once", () => {
  const save = jest.fn()
  const view = render(
    <ThemeProvider>
      <PresetNameDialog
        t={en}
        name="Morning"
        pending={false}
        onChange={jest.fn()}
        onCancel={jest.fn()}
        onSave={save}
      />
    </ThemeProvider>,
  )
  expect(view.UNSAFE_queryAllByType(Modal)).toHaveLength(0)
  fireEvent.press(view.getByRole("button", { name: "Save" }))
  expect(save).toHaveBeenCalledTimes(1)
})

test("preset naming disables a repeated save while persistence is pending", () => {
  const save = jest.fn()
  const view = render(
    <ThemeProvider>
      <PresetNameDialog
        t={en}
        name="Morning"
        pending
        onChange={jest.fn()}
        onCancel={jest.fn()}
        onSave={save}
      />
    </ThemeProvider>,
  )
  fireEvent.press(view.getByRole("button", { name: "Save" }))
  expect(save).not.toHaveBeenCalled()
})
