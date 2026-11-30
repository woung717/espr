import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  Alert,
  AppState,
  Linking,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from "react-native"
import { getLocales } from "expo-localization"
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons"
import { useMMKVString } from "react-native-mmkv"
import { SafeAreaView } from "react-native-safe-area-context"

import { AppSheet } from "@/components/AppSheet"
import { Button } from "@/components/Button"
import { DeviceImage } from "@/components/DeviceImage"
import { TemperatureGauge } from "@/components/TemperatureGauge"
import { Text } from "@/components/Text"
import type { Translations } from "@/i18n"
import { translationsFor } from "@/i18n"
import { sessionErrorCode } from "@/services/devices/SessionFailure"
import { useAppTheme } from "@/theme/context"
import { requestPermissions } from "@/utils/requestBluetoothPermissions"
import { storage } from "@/utils/storage"

import { DeviceCardMenu } from "./DeviceCardMenu"
import { EquipmentControls } from "./EquipmentControls"
import { RegistrationModal } from "./RegistrationModal"
import {
  deviceSession,
  type DeviceRecord,
  type DeviceSession,
  type SessionSnapshot,
} from "../../../modules/device-session"
import { AutomaticExtractionPanel } from "../extraction/AutomaticExtractionPanel"

const batteryIcons = [
  "battery-outline",
  "battery-10",
  "battery-20",
  "battery-30",
  "battery-40",
  "battery-50",
  "battery-60",
  "battery-70",
  "battery-80",
  "battery-90",
  "battery",
] as const
const chargingBatteryIcons = [
  "battery-charging-outline",
  "battery-charging-10",
  "battery-charging-20",
  "battery-charging-30",
  "battery-charging-40",
  "battery-charging-50",
  "battery-charging-60",
  "battery-charging-70",
  "battery-charging-80",
  "battery-charging-90",
  "battery-charging-100",
] as const
function batteryIcon(percent: number | null | undefined, charging: boolean) {
  if (percent == null || !Number.isFinite(percent))
    return charging ? "battery-charging-outline" : "battery-unknown"
  const level = Math.max(0, Math.min(10, Math.round(percent / 10)))
  return (charging ? chargingBatteryIcons : batteryIcons)[level]
}

const empty: SessionSnapshot = {
  devMode: false,
  scanning: false,
  bluetoothState: "unknown",
  candidates: [],
  devices: [],
}

/** Live readings card. Only this subtree re-renders when telemetry samples arrive. */
const RegisteredCard = memo(function RegisteredCard({
  device,
  session,
  busy,
  t,
  korean,
  onConnect,
  locked,
  onUnregister,
  onDisconnect,
  onToast,
}: {
  device: DeviceRecord
  session: DeviceSession | null
  busy: boolean
  t: Translations["devices"]
  korean: boolean
  locked: boolean
  onConnect: (device: DeviceRecord) => void
  onUnregister: (device: DeviceRecord) => void
  onDisconnect: (device: DeviceRecord) => void
  onToast: (message: string) => void
}) {
  const { colors } = useAppTheme().theme
  const textStyle = { color: colors.text }
  const [collapsed, setCollapsed] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [temperatureOnly, setTemperatureOnly] = useState(false)
  const [appointmentOpen, setAppointmentOpen] = useState(false)
  const [presetsOpen, setPresetsOpen] = useState(false)
  const targetWire = device.temperatureSettings?.presetWire
  const targetTemperature =
    targetWire == null
      ? null
      : device.temperatureUnit === "fahrenheit"
        ? targetWire
        : Math.round((targetWire - 32) / 1.8)
  const temperatureUnit = device.temperatureUnit === "fahrenheit" ? "F" : "C"
  const currentTemperature =
    device.temperature == null
      ? "—"
      : device.temperatureUnit === "fahrenheit"
        ? Number((device.temperature * 1.8 + 32).toFixed(1))
        : device.temperature
  const displayedTarget = device.category === "machine" ? targetTemperature : null
  const connecting = ["connecting", "pairing", "verifying"].includes(device.state)
  const settingsAvailable = device.category === "machine" && device.state === "ready"
  useEffect(() => {
    if (!settingsAvailable) {
      setSettingsOpen(false)
      setAppointmentOpen(false)
      setPresetsOpen(false)
    }
  }, [settingsAvailable])
  return (
    <View style={[styles.card, { borderColor: colors.border, backgroundColor: colors.surface }]}>
      <View style={styles.cardHeader}>
        <DeviceImage model={device.model} size={48} />
        <View style={styles.cardTitle}>
          <Text
            text={`${device.category === "machine" ? t.machine : t.scale} · ${device.model}`}
            preset="bold"
            style={textStyle}
          />
          <View style={styles.statusRow}>
            <Text
              text={connecting ? t.connecting : t[device.state]}
              numberOfLines={1}
              style={[
                styles.statusText,
                { color: device.state === "ready" ? colors.success : colors.textDim },
              ]}
            />
            {device.state === "ready" && (
              <View
                accessible
                accessibilityLabel={[
                  `${t.battery} ${device.battery != null ? `${device.battery}%` : t.notAvailable}`,
                  device.full ? t.charged : device.charging ? t.charging : null,
                ]
                  .filter(Boolean)
                  .join(", ")}
                style={styles.battery}
              >
                <MaterialCommunityIcons
                  name={batteryIcon(device.battery, !!device.charging && !device.full)}
                  size={18}
                  color={device.charging || device.full ? colors.tint : colors.textDim}
                />
                <Text
                  text={device.battery != null ? `${device.battery}%` : "—"}
                  size="xs"
                  style={textStyle}
                />
              </View>
            )}
          </View>
        </View>
        <View style={styles.cardHeaderActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${collapsed ? t.expand : t.collapse}: ${t[device.category]}`}
            accessibilityState={{ expanded: !collapsed }}
            onPress={() => setCollapsed((value) => !value)}
            style={[
              styles.collapseButton,
              { backgroundColor: colors.surfaceMuted, borderColor: colors.border },
            ]}
          >
            <Feather
              name={collapsed ? "chevron-down" : "chevron-up"}
              size={18}
              color={colors.textDim}
            />
          </Pressable>
          <DeviceCardMenu
            label={`${t.menu}: ${t[device.category]}`}
            items={[
              ...(settingsAvailable
                ? [
                    {
                      label: t.machineSettings,
                      icon: "settings" as const,
                      onPress: () => {
                        setAppointmentOpen(false)
                        setPresetsOpen(false)
                        setTemperatureOnly(false)
                        setSettingsOpen(true)
                      },
                    },
                    {
                      label: t.loadPreset,
                      icon: "folder" as const,
                      disabled: locked || busy || !!device.initializing || !!device.commandPending,
                      onPress: () => {
                        setSettingsOpen(false)
                        setAppointmentOpen(false)
                        setPresetsOpen(true)
                      },
                    },
                    {
                      label: t.appointment,
                      icon: "calendar" as const,
                      onPress: () => {
                        setSettingsOpen(false)
                        setPresetsOpen(false)
                        setAppointmentOpen(true)
                      },
                    },
                  ]
                : []),
              ...(device.state === "ready"
                ? [
                    {
                      label: t.disconnect,
                      icon: "bluetooth" as const,
                      disabled:
                        locked ||
                        busy ||
                        !!device.initializing ||
                        !!device.commandPending ||
                        !session,
                      onPress: () => onDisconnect(device),
                    },
                  ]
                : []),
              {
                label: t.remove,
                icon: "trash-2",
                destructive: true,
                disabled:
                  locked || busy || !!device.initializing || !!device.commandPending || !session,
                onPress: () =>
                  Alert.alert(t.remove, device.name, [
                    { text: t.cancel, style: "cancel" },
                    { text: t.remove, style: "destructive", onPress: () => onUnregister(device) },
                  ]),
              },
            ]}
          />
        </View>
      </View>
      <View
        accessibilityElementsHidden={collapsed}
        importantForAccessibility={collapsed ? "no-hide-descendants" : "auto"}
        style={[styles.cardBody, collapsed && styles.collapsed]}
      >
        {device.state === "ready" ? (
          <>
            {(device.category === "machine" ||
              device.temperature != null ||
              displayedTarget != null) && (
              <View
                style={[
                  styles.reading,
                  styles.temperaturePanel,
                  { backgroundColor: colors.machineSurface },
                ]}
              >
                <View style={styles.currentTemperature}>
                  <TemperatureGauge celsius={device.temperature} label={t.currentTemperature} />
                  <View style={styles.temperatureCopy}>
                    <Text
                      text={t.currentTemperature}
                      size="xxs"
                      style={{ color: colors.machineTextDim }}
                    />
                    <Text
                      text={`${currentTemperature} °${temperatureUnit}`}
                      preset="heading"
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.75}
                      style={[styles.temperatureValue, { color: colors.machineText }]}
                    />
                  </View>
                </View>
                {displayedTarget != null && (
                  <View style={styles.targetTemperature}>
                    <Text
                      text={t.targetTemperature}
                      size="xxs"
                      style={{ color: colors.machineTextDim }}
                    />
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`${t.targetTemperature} ${displayedTarget} °${temperatureUnit}`}
                      accessibilityState={{ disabled: !session }}
                      disabled={!session}
                      hitSlop={8}
                      onPress={() => {
                        setAppointmentOpen(false)
                        setTemperatureOnly(true)
                        setSettingsOpen(true)
                      }}
                      style={[
                        styles.targetTemperatureButton,
                        {
                          backgroundColor: colors.machineControl,
                          borderColor: colors.machineBorder,
                        },
                      ]}
                    >
                      <Text
                        text={`${displayedTarget} °${temperatureUnit}`}
                        size="sm"
                        weight="medium"
                        style={{ color: colors.machineText }}
                      />
                      <Feather name="edit-3" size={12} color={colors.machineTextDim} />
                    </Pressable>
                  </View>
                )}
              </View>
            )}
            {!!device.machineError && (
              <Text
                text={t.machineErrors[device.machineError] ?? t.notAvailable}
                style={{ color: colors.error }}
              />
            )}
            {!!device.overloadRaw && (
              <Text text={`${t.overload}: ${device.overloadRaw}`} style={{ color: colors.error }} />
            )}
          </>
        ) : !connecting ? (
          <Button text={t.connect} disabled={busy || !session} onPress={() => onConnect(device)} />
        ) : null}
        {session && !connecting && (
          <EquipmentControls
            device={device}
            session={session}
            korean={korean}
            locked={locked}
            settingsOpen={settingsOpen}
            temperatureOnly={temperatureOnly}
            appointmentOpen={appointmentOpen}
            onCloseSettings={() => setSettingsOpen(false)}
            onCloseAppointment={() => setAppointmentOpen(false)}
            presetsOpen={presetsOpen}
            onClosePresets={() => setPresetsOpen(false)}
            onToast={onToast}
          />
        )}
      </View>
    </View>
  )
})

export function DevicesScreen({ session = deviceSession }: { session?: DeviceSession | null }) {
  const { theme, themeContext, setThemeContextOverride } = useAppTheme()
  const [language, setLanguage] = useMMKVString("espr.language", storage)
  const [themePreference] = useMMKVString("ignite.themeScheme", storage)
  // Resolved once per language change: getLocales() is a synchronous native call
  // and this screen re-renders at the scale's measurement rate.
  const { t, korean } = useMemo(() => {
    const resolvedLanguage = language ?? getLocales()[0]?.languageCode
    return {
      t: translationsFor(resolvedLanguage).devices,
      korean: resolvedLanguage?.split("-")[0] === "ko",
    }
  }, [language])
  const [state, setState] = useState(empty)
  const [tab, setTab] = useState<"equipment" | "automatic">("equipment")
  const [adding, setAdding] = useState<"machine" | "scale" | null>(null)
  const [actionError, setActionError] = useState<string>()
  const [toast, setToast] = useState<string>()
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const searchGeneration = useRef(0)
  const [refreshing, setRefreshing] = useState(false)
  const [languageOpen, setLanguageOpen] = useState(false)
  const saved = state.devices.filter((device) => device.registered)
  const hasConnectedDevice = saved.some((device) => device.state === "ready")
  const categoryBusy = (category: "machine" | "scale") =>
    state.devices.some(
      (device) =>
        device.category === category &&
        ["connecting", "pairing", "verifying"].includes(device.state),
    )
  const registerPage = saved.length === 0
  const error = actionError ?? state.error
  const { colors } = theme

  useEffect(() => {
    if (adding && state.devices.some((device) => device.registered && device.category === adding))
      setAdding(null)
  }, [adding, state.devices])

  useEffect(() => {
    if (!session) return
    let active = true
    let received = false
    const subscription = session.addListener("onState", (next) => {
      received = true
      if (active) setState(next)
    })
    session
      .getState()
      .then((next) => {
        if (active && !received) setState(next)
      })
      .catch(() => {
        if (active) setActionError("unexpected")
      })
    void session.resume().catch(() => {
      if (active) setActionError("connectionFailed")
    })
    const appState = AppState.addEventListener("change", (next) => {
      if (next !== "active") void session.suspendAutomaticExtraction().catch(() => {})
      if (next === "active")
        void session.resume().catch(() => {
          if (active) setActionError("connectionFailed")
        })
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

  const act = useCallback(async (operation: () => Promise<void>) => {
    setActionError(undefined)
    try {
      await operation()
    } catch (error) {
      setActionError(sessionErrorCode(error))
    }
  }, [])
  const connect = useCallback(
    (device: DeviceRecord) => {
      void act(async () => {
        await session?.selectDevice(device.id)
      })
    },
    [act, session],
  )
  const disconnect = (device: DeviceRecord) => {
    void act(async () => {
      await session?.disconnectDevice(device.id)
    })
  }
  const unregister = useCallback(
    (device: DeviceRecord) => {
      void act(async () => {
        await session?.unregister(device.id)
      })
    },
    [act, session],
  )
  const scan = () => {
    const generation = ++searchGeneration.current
    return act(async () => {
      if (!(await requestPermissions())) {
        setActionError("unauthorized")
        return
      }
      if (generation !== searchGeneration.current) return
      await session?.scan()
      if (generation !== searchGeneration.current) await session?.stopScan()
    })
  }
  const reconnectEquipment = async () => {
    if (!session || refreshing) return
    setRefreshing(true)
    try {
      await act(() => session.reconnectSaved())
    } finally {
      setRefreshing(false)
    }
  }
  const textStyle = { color: colors.text }

  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: colors.background }]}>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
        accessibilityElementsHidden={adding != null}
        importantForAccessibility={adding ? "no-hide-descendants" : "auto"}
        alwaysBounceVertical
        refreshControl={
          tab === "equipment" && !registerPage && session ? (
            <RefreshControl
              refreshing={refreshing}
              enabled
              onRefresh={() => void reconnectEquipment()}
              tintColor={colors.text}
              colors={[colors.text]}
            />
          ) : undefined
        }
      >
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
                themePreference === undefined
                  ? t.system
                  : themeContext === "dark"
                    ? t.dark
                    : t.light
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
        {tab === "automatic" ? (
          <AutomaticExtractionPanel
            session={session}
            state={state}
            korean={korean}
            onConnect={() => setTab("equipment")}
            title={t.automaticTab}
            titleStyle={styles.screenTitle}
          />
        ) : (
          <>
            <Text
              testID="page-title"
              text={t.equipmentTab}
              style={[styles.screenTitle, textStyle]}
              weight="semiBold"
            />
            {registerPage && <Text text={t.intro} style={{ color: colors.textDim }} />}
            {!session && (
              <Text text={t.native} accessibilityRole="alert" style={{ color: colors.error }} />
            )}
            {error === "unauthorized" && (
              <Button
                text={t.settings}
                onPress={() => {
                  void Linking.openSettings()
                }}
              />
            )}
            {(["machine", "scale"] as const).flatMap((category) => {
              const devices = state.devices.filter(
                (device) =>
                  device.category === category &&
                  (device.registered ||
                    ["connecting", "pairing", "verifying"].includes(device.state)),
              )
              if (!devices.length)
                return [
                  <View
                    key={category}
                    style={[
                      styles.section,
                      { borderColor: colors.border, backgroundColor: colors.surface },
                    ]}
                  >
                    <View
                      style={[
                        styles.categoryIcon,
                        {
                          backgroundColor:
                            category === "machine" ? colors.tintInactive : colors.successBackground,
                        },
                      ]}
                    >
                      <MaterialCommunityIcons
                        name={category === "machine" ? "coffee-maker-outline" : "scale"}
                        size={26}
                        color={category === "machine" ? colors.tint : colors.success}
                      />
                    </View>
                    <Text
                      text={`${t[category]} · ${t.missing}`}
                      style={{ color: colors.textDim }}
                    />
                    <Button
                      text={category === "machine" ? t.addMachine : t.addScale}
                      disabled={!session || categoryBusy(category)}
                      onPress={() => setAdding(category)}
                    />
                  </View>,
                ]
              return devices.map((device) => (
                <RegisteredCard
                  key={device.id}
                  device={device}
                  session={session}
                  busy={["connecting", "pairing", "verifying"].includes(device.state)}
                  t={t}
                  korean={korean}
                  onConnect={connect}
                  onUnregister={unregister}
                  onDisconnect={disconnect}
                  onToast={notifyToast}
                  locked={
                    (!!state.automaticExtraction &&
                      !["completed", "fault"].includes(state.automaticExtraction.phase)) ||
                    saved.some(
                      (item) =>
                        item.category === "machine" &&
                        !!item.operation &&
                        item.operation !== "idle",
                    )
                  }
                />
              ))
            })}
          </>
        )}
      </ScrollView>
      <View>
        <View
          accessibilityElementsHidden={adding != null}
          importantForAccessibility={adding ? "no-hide-descendants" : "auto"}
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

      {adding && session && (
        <RegistrationModal
          category={adding}
          state={state}
          busy={categoryBusy(adding)}
          labels={t}
          onClose={() => {
            searchGeneration.current++
            setAdding(null)
            void session.stopScan().catch(() => {})
          }}
          onScan={scan}
          onRegister={(id) => void act(() => session.selectDevice(id))}
        />
      )}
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
  battery: { alignItems: "center", flexDirection: "row", flexShrink: 0, gap: 4 },
  brandMark: {
    alignItems: "center",
    borderRadius: 10,
    height: 32,
    justifyContent: "center",
    width: 32,
  },
  brandText: { fontSize: 15, letterSpacing: 3 },
  card: { borderRadius: 24, borderWidth: 1, gap: 16, padding: 18 },
  cardBody: { gap: 16 },
  cardHeader: {
    alignItems: "flex-start",
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
  },
  cardHeaderActions: { alignItems: "center", flexDirection: "row", gap: 2 },
  cardTitle: { flex: 1, gap: 4, minHeight: 44, minWidth: 0 },
  categoryIcon: {
    alignItems: "center",
    borderRadius: 15,
    height: 48,
    justifyContent: "center",
    width: 48,
  },
  collapseButton: {
    alignItems: "center",
    borderRadius: 12,
    borderWidth: 1,
    height: 36,
    justifyContent: "center",
    width: 36,
  },
  collapsed: { display: "none" },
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
  currentTemperature: { alignItems: "center", flex: 1, flexDirection: "row", gap: 10, minWidth: 0 },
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
  reading: { alignItems: "center", flexDirection: "row", gap: 8 },
  screenTitle: { fontSize: 22, letterSpacing: -0.6, lineHeight: 30 },
  section: { borderRadius: 20, borderStyle: "dashed", borderWidth: 1, gap: 14, padding: 18 },
  statusRow: { alignItems: "center", flexDirection: "row", flexWrap: "nowrap", gap: 6 },
  statusText: { flexShrink: 1 },
  tab: { alignItems: "center", borderTopWidth: 2, flex: 1, gap: 1, paddingVertical: 4 },
  tabs: { borderTopWidth: 1, flexDirection: "row", paddingHorizontal: 20 },
  targetTemperature: { alignItems: "flex-end", gap: 2 },
  targetTemperatureButton: {
    alignItems: "center",
    borderRadius: 10,
    borderWidth: 1,
    flexDirection: "row",
    gap: 6,
    minHeight: 36,
    paddingHorizontal: 10,
  },
  temperatureCopy: { flexShrink: 1, gap: 2 },
  temperaturePanel: {
    borderRadius: 18,
    gap: 12,
    justifyContent: "space-between",
    padding: 16,
  },
  temperatureValue: { fontSize: 30, letterSpacing: -1, lineHeight: 38 },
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
