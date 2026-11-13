import "./utils/gestureHandler"
import { useEffect } from "react"
import { useFonts } from "expo-font"
import * as SplashScreen from "expo-splash-screen"
import { initialWindowMetrics, SafeAreaProvider } from "react-native-safe-area-context"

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
    <SafeAreaProvider initialMetrics={initialWindowMetrics}>
      <ThemeProvider>
        <DevicesScreen />
      </ThemeProvider>
    </SafeAreaProvider>
  )
}
