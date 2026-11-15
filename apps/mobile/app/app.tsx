import "./utils/gestureHandler"
import { useEffect } from "react"
import { useFonts } from "expo-font"
import * as SplashScreen from "expo-splash-screen"
import { initialWindowMetrics, SafeAreaProvider } from "react-native-safe-area-context"

import { GestureRoot } from "./components/GestureRoot"
import { ModalBackdropProvider } from "./components/ModalBackdrop"
import { DevicesScreen } from "./screens/devices/DevicesScreen"
import { ThemeProvider } from "./theme/context"
import { customFontsToLoad } from "./theme/typography"

export function App() {
  const [loaded, error] = useFonts(customFontsToLoad)
  useEffect(() => {
    if (loaded || error) void SplashScreen.hideAsync()
  }, [loaded, error])
  if (!loaded && !error) return null
  return (
    <GestureRoot>
      <SafeAreaProvider initialMetrics={initialWindowMetrics}>
        <ThemeProvider>
          <ModalBackdropProvider>
            <DevicesScreen />
          </ModalBackdropProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureRoot>
  )
}
