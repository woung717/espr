import { setBackgroundColorAsync } from "expo-system-ui"

import type { Theme } from "./types"

/** Match the native window background to the active theme. */
export const setImperativeTheming = (theme: Theme) => {
  void setBackgroundColorAsync(theme.colors.background).catch(() => {
    /* The native window color is decorative; a failure must not break theming. */
  })
}
