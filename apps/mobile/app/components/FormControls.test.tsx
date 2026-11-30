import { fireEvent, render } from "@testing-library/react-native"

import { ThemeProvider } from "@/theme/context"

import { ControlChoices, ControlField } from "./FormControls"

function show(ui: React.ReactNode) {
  return render(<ThemeProvider>{ui}</ThemeProvider>)
}

describe("ControlField", () => {
  test("renders its label and value and forwards edits", () => {
    const onChange = jest.fn()
    const view = show(<ControlField label="Pressure" value="8" onChange={onChange} />)
    expect(view.getByText("Pressure")).toBeTruthy()
    fireEvent.changeText(view.getByDisplayValue("8"), "9")
    expect(onChange).toHaveBeenCalledWith("9")
  })

  test("disabled and numeric settings reach the field", () => {
    const view = show(
      <ControlField label="Pressure" value="8" onChange={() => {}} disabled numericInput={false} />,
    )
    const field = view.getByDisplayValue("8")
    expect(field).toBeDisabled()
    expect(field.props.keyboardType).toBe("default")
  })
})

describe("ControlChoices", () => {
  const values = ["Low", "Medium", "High"]

  test("reports the selected index and marks the active radio", () => {
    const onSelect = jest.fn()
    const view = show(
      <ControlChoices label="Pressure" values={values} selected={1} onSelect={onSelect} />,
    )
    expect(view.getByText("Pressure")).toBeTruthy()
    expect(view.getByLabelText("Medium").props.accessibilityState.checked).toBe(true)
    fireEvent.press(view.getByLabelText("High"))
    expect(onSelect).toHaveBeenCalledWith(2)
  })

  test("disabled choices are inert and announced as disabled", () => {
    const onSelect = jest.fn()
    const view = show(
      <ControlChoices label="Pressure" values={values} selected={0} onSelect={onSelect} disabled />,
    )
    expect(view.getByLabelText("Low")).toBeDisabled()
    fireEvent.press(view.getByLabelText("Low"))
    expect(onSelect).not.toHaveBeenCalled()
  })

  test("tones and emphasis apply without changing selection behavior", () => {
    const onSelect = jest.fn()
    const view = show(
      <ControlChoices
        label="Unit"
        values={["C", "F"]}
        selected={1}
        onSelect={onSelect}
        fill
        emphasizeSelectedText
        tones={[
          { color: "#111111", background: "#eeeeee" },
          { color: "#222222", background: "#dddddd" },
        ]}
      />,
    )
    expect(view.getByLabelText("F").props.accessibilityState.checked).toBe(true)
    fireEvent.press(view.getByLabelText("C"))
    expect(onSelect).toHaveBeenCalledWith(0)
  })
})
