import type { ReactNode } from "react"
import { StyleSheet } from "react-native"
import { GestureHandlerRootView } from "react-native-gesture-handler"

/** Wraps the app and modal windows so GestureDetector can receive native gestures. */
export function GestureRoot({ children }: { children: ReactNode }) {
  return <GestureHandlerRootView style={styles.root}>{children}</GestureHandlerRootView>
}

const styles = StyleSheet.create({
  root: { flex: 1 },
})
