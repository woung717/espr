import { render } from "@testing-library/react-native"

import { Text } from "./Text"
import { ThemeProvider } from "../theme/context"

const testText = "Test string"

describe("Text", () => {
  it("renders the provided text inside the theme provider", () => {
    const { getByText } = render(
      <ThemeProvider>
        <Text text={testText} />
      </ThemeProvider>,
    )
    expect(getByText(testText)).toBeDefined()
  })
})
