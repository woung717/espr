import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { StyleSheet, View } from "react-native"
import { BlurTargetView, BlurView } from "expo-blur"

type ModalBackdropContextValue = {
  show: () => void
  hide: () => void
  /** Scales the blur with the sheet's drag progress: 1 is fully open, 0 is off-screen. */
  setBlurProgress: (progress: number) => void
}

const noop = () => {}

export const BLUR_INTENSITY = 20

const ModalBackdropContext = createContext<ModalBackdropContextValue>({
  show: noop,
  hide: noop,
  setBlurProgress: noop,
})

export function useModalBackdrop() {
  return useContext(ModalBackdropContext)
}

/**
 * Blurs the app while a sheet is open. Rendering the blur in the app window
 * (rather than inside the transparent Modal window) keeps it working on both
 * iOS and Android, including Android's separate Modal surface.
 */
export function ModalBackdropProvider({ children }: { children: ReactNode }) {
  const [active, setActive] = useState(0)
  const [intensity, setIntensity] = useState(BLUR_INTENSITY)
  const target = useRef<View | null>(null)
  const show = useCallback(() => {
    setActive((count) => count + 1)
    setIntensity(BLUR_INTENSITY)
  }, [])
  const hide = useCallback(() => {
    setActive((count) => Math.max(0, count - 1))
    setIntensity(BLUR_INTENSITY)
  }, [])
  // Round to whole intensities so a drag only re-renders the blur a handful of times.
  const setBlurProgress = useCallback((progress: number) => {
    const clamped = Math.min(1, Math.max(0, progress))
    setIntensity(Math.round(BLUR_INTENSITY * clamped))
  }, [])
  const value = useMemo<ModalBackdropContextValue>(
    () => ({ hide, setBlurProgress, show }),
    [hide, setBlurProgress, show],
  )
  return (
    <ModalBackdropContext.Provider value={value}>
      <View style={styles.fill}>
        <BlurTargetView ref={target} style={styles.fill}>
          {children}
        </BlurTargetView>
        {active > 0 && (
          <BlurView
            blurMethod="dimezisBlurViewSdk31Plus"
            blurTarget={target}
            intensity={intensity}
            pointerEvents="none"
            style={StyleSheet.absoluteFill}
            tint="default"
          />
        )}
      </View>
    </ModalBackdropContext.Provider>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
})
