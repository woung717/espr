import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { AppState, Pressable, ScrollView, StyleSheet, View } from "react-native"
import { getLocales } from "expo-localization"
import { Feather } from "@expo/vector-icons"
import { useMMKVString } from "react-native-mmkv"
import { SafeAreaView } from "react-native-safe-area-context"

import { AppSheet } from "@/components/AppSheet"
import { Text } from "@/components/Text"
import { translationsFor } from "@/i18n"
import { deviceSession } from "@/services/devices/deviceSession"
import type { DeviceSession, SessionSnapshot } from "@/services/devices/types"
import { activeWorkKeepAwakeActive, useActiveWorkKeepAwake } from "@/services/keepAwake"
import { useAppTheme } from "@/theme/context"
import { storage } from "@/utils/storage"

import { DevicesScreen } from "./devices/DevicesScreen"
import { AutomaticExtractionPanel } from "./extraction/AutomaticExtractionPanel"

const empty: SessionSnapshot = {
  devMode: false,
  scanning: false,
  bluetoothState: "unknown",
  candidates: [],
  devices: [],
}

/** Application shell: session lifecycle, language/theme header, tabs and shared toast. */
export function AppShell({ session = deviceSession }: { session?: DeviceSession | null }) {
  const { theme, themeContext, setThemeContextOverride } = useAppTheme()
  const [language, setLanguage] = useMMKVString("espr.language", storage)
  const [themePreference] = useMMKVString("ignite.themeScheme", storage)
  const { t, korean } = useMemo(() => {
    const resolvedLanguage = language ?? getLocales()[0]?.languageCode
    return {
      t: translationsFor(resolvedLanguage).devices,
      korean: resolvedLanguage?.split("-")[0] === "ko",
    }
  }, [language])
  const [state, setState] = useState(empty)
  const [tab, setTab] = useState<"equipment" | "automatic">("equipment")
  const [toast, setToast] = useState<string>()
  const [languageOpen, setLanguageOpen] = useState(false)
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // BLE notifications can arrive while the app is hidden. Keep the latest snapshot
  // without re-rendering the full tree until the app is active again.
  const appActive = useRef(AppState.currentState === "active")
  const [foreground, setForeground] = useState(appActive.current)
  const latestState = useRef<SessionSnapshot>(empty)
  const { colors } = theme
  const hasConnectedDevice = state.devices.some(
    (device) => device.registered && device.state === "ready",
  )
  useActiveWorkKeepAwake(activeWorkKeepAwakeActive(state), foreground)

  useEffect(() => {
    if (!session) return
    let active = true
    let received = false
    const update = (next: SessionSnapshot) => {
      latestState.current = next
      if (active && appActive.current) setState(next)
    }
    const subscription = session.addListener((next) => {
      received = true
      update(next)
    })
    session
      .getState()
      .then((next) => {
        if (!received) update(next)
      })
      .catch(() => {})
    void session.resume().catch(() => {})
    const appState = AppState.addEventListener("change", (next) => {
      appActive.current = next === "active"
      setForeground(appActive.current)
      if (next !== "active") void session.suspendAutomaticExtraction().catch(() => {})
      if (next === "active") {
        setState(latestState.current)
        void session.resume().catch(() => {})
      }
    })
    return () => {
      active = false
      appState.remove()
      subscription.remove()
    }
  }, [session])

  useEffect(() => {
    if (!session || !hasConnectedDevice) return
    const timer = setInterval(() => {
      if (AppState.currentState === "active") void session.refreshBatteries().catch(() => {})
    }, 10000)
    return () => clearInterval(timer)
  }, [session, hasConnectedDevice])

  useEffect(
    () => () => {
      if (toastTimer.current) clearTimeout(toastTimer.current)
    },
    [],
  )
  const notifyToast = useCallback((message: string) => {
    setToast(message)
    if (toastTimer.current) clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(undefined), 2200)
  }, [])

  const textStyle = { color: colors.text }
  const header = (
    <View style={styles.headerRow}>
      <View style={styles.header}>
        <View style={[styles.brandMark, { backgroundColor: colors.machineSurface }]}>
          <Feather name="coffee" size={18} color={colors.machineText} />
        </View>
        <Text text="ESPR" weight="bold" style={[styles.brandText, textStyle]} />
        {state.devMode && (
          <View
            testID="dev-badge"
            style={[styles.devBadge, { backgroundColor: colors.tintInactive }]}
          >
            <Text text="Dev" size="xxs" weight="semiBold" style={{ color: colors.tint }} />
          </View>
        )}
      </View>
      <View style={styles.headerActions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t.language}
          hitSlop={8}
          onPress={() => setLanguageOpen(true)}
          style={[
            styles.iconButton,
            { backgroundColor: colors.surface, borderColor: colors.border },
          ]}
        >
          <Feather name="globe" size={20} color={colors.text} />
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${t.theme}: ${
            themePreference === undefined ? t.system : themeContext === "dark" ? t.dark : t.light
          }`}
          hitSlop={8}
          onPress={() => {
            const next =
              themePreference === undefined
                ? "light"
                : themePreference === "light"
                  ? "dark"
                  : undefined
            setThemeContextOverride(next)
          }}
          style={[
            styles.iconButton,
            { backgroundColor: colors.surface, borderColor: colors.border },
          ]}
        >
          <Feather
            name={
              themePreference === undefined
                ? "smartphone"
                : themeContext === "dark"
                  ? "moon"
                  : "sun"
            }
            size={20}
            color={colors.text}
          />
        </Pressable>
      </View>
    </View>
  )

  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: colors.background }]}>
      {tab === "automatic" ? (
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.content}
          alwaysBounceVertical
        >
          {header}
          <AutomaticExtractionPanel
            session={session}
            state={state}
            korean={korean}
            onConnect={() => setTab("equipment")}
            title={t.automaticTab}
            titleStyle={styles.screenTitle}
          />
        </ScrollView>
      ) : (
        <DevicesScreen
          session={session}
          state={state}
          t={t}
          korean={korean}
          onToast={notifyToast}
          header={header}
        />
      )}
      <View>
        <View
          accessibilityRole="tablist"
          style={[styles.tabs, { backgroundColor: colors.surface, borderTopColor: colors.border }]}
        >
          {(["equipment", "automatic"] as const).map((value) => (
            <Pressable
              key={value}
              accessibilityRole="tab"
              accessibilityState={{ selected: tab === value }}
              onPress={() => setTab(value)}
              style={[
                styles.tab,
                { borderTopColor: tab === value ? colors.tint : colors.transparent },
              ]}
            >
              <Feather
                name={value === "equipment" ? "coffee" : "activity"}
                size={18}
                color={tab === value ? colors.tint : colors.textDim}
              />
              <Text
                size="xxs"
                style={{ color: tab === value ? colors.tint : colors.textDim }}
                text={value === "equipment" ? t.equipmentTab : t.automaticTab}
                preset={tab === value ? "bold" : "default"}
              />
            </Pressable>
          ))}
        </View>
        {toast && (
          <View
            pointerEvents="none"
            style={[
              styles.toast,
              { backgroundColor: colors.tintInactive, borderColor: `${colors.tint}66` },
            ]}
          >
            <Text text={toast} accessibilityRole="alert" style={{ color: colors.tint }} />
          </View>
        )}
      </View>
      <AppSheet visible={languageOpen} title={t.language} onClose={() => setLanguageOpen(false)}>
        {[
          { value: undefined, label: t.system },
          { value: "ko", label: "한국어" },
          { value: "en", label: "English" },
        ].map((option) => {
          const selected = language === option.value
          return (
            <Pressable
              key={option.label}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected }}
              onPress={() => {
                setLanguage(option.value)
                setLanguageOpen(false)
              }}
              style={[styles.modalOption, { borderColor: selected ? colors.tint : colors.border }]}
            >
              <Text text={option.label} preset="bold" />
              {selected && <Feather name="check" size={18} color={colors.tint} />}
            </Pressable>
          )
        })}
      </AppSheet>
    </SafeAreaView>
  )
}

const styles = StyleSheet.create({
  brandMark: {
    alignItems: "center",
    borderRadius: 10,
    height: 32,
    justifyContent: "center",
    width: 32,
  },
  brandText: { fontSize: 15, letterSpacing: 3 },
  content: {
    alignSelf: "center",
    flexGrow: 1,
    gap: 14,
    maxWidth: 600,
    paddingBottom: 20,
    paddingHorizontal: 20,
    paddingTop: 4,
    width: "100%",
  },
  devBadge: {
    alignItems: "center",
    borderRadius: 6,
    justifyContent: "center",
    paddingHorizontal: 6,
    paddingVertical: 2,
  },
  fill: { flex: 1 },
  header: { alignItems: "center", flexDirection: "row", flexShrink: 1, gap: 9 },
  headerActions: { alignItems: "center", flexDirection: "row", gap: 8 },
  headerRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
  },
  iconButton: {
    alignItems: "center",
    borderRadius: 20,
    borderWidth: 1,
    height: 40,
    justifyContent: "center",
    width: 40,
  },
  modalOption: {
    alignItems: "center",
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
    padding: 16,
  },
  screenTitle: { fontSize: 22, letterSpacing: -0.6, lineHeight: 30 },
  tab: { alignItems: "center", borderTopWidth: 2, flex: 1, gap: 1, paddingVertical: 4 },
  tabs: { borderTopWidth: 1, flexDirection: "row", paddingHorizontal: 20 },
  toast: {
    alignItems: "center",
    borderRadius: 12,
    borderWidth: 1,
    bottom: "100%",
    left: 24,
    marginBottom: 12,
    opacity: 0.94,
    paddingHorizontal: 16,
    paddingVertical: 12,
    position: "absolute",
    right: 24,
  },
})
