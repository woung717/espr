import type { ReactNode } from "react"
import { StyleSheet, View } from "react-native"

/** Web fallback: gesture handler root views are native-only. */
export function GestureRoot({ children }: { children: ReactNode }) {
  return <View style={styles.root}>{children}</View>
}

const styles = StyleSheet.create({
  root: { flex: 1 },
})
