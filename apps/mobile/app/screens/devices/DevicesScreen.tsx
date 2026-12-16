import { memo, useCallback, useEffect, useRef, useState, type ReactNode } from "react"
import {
  Alert,
  Linking,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from "react-native"
import { temperatureDisplay, temperatureFromWire } from "@espr/happygo-ble"
import { Feather, MaterialCommunityIcons } from "@expo/vector-icons"

import { Button } from "@/components/Button"
import { DeviceImage } from "@/components/DeviceImage"
import { TemperatureGauge } from "@/components/TemperatureGauge"
import { Text } from "@/components/Text"
import type { Translations } from "@/i18n"
import type { DeviceRecord, DevicesScreenSession, SessionSnapshot } from "@/services/devices/types"
import { sessionErrorCode, type SessionErrorCode } from "@/services/SessionFailure"
import { useAppTheme } from "@/theme/context"
import { requestPermissions } from "@/utils/requestBluetoothPermissions"

import { DeviceCardMenu } from "./DeviceCardMenu"
import { EquipmentControls } from "./EquipmentControls"
import { RegistrationModal } from "./RegistrationModal"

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
  session: DevicesScreenSession | null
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
        : temperatureFromWire(targetWire, "celsius")
  const temperatureUnit = device.temperatureUnit === "fahrenheit" ? "F" : "C"
  const currentTemperature =
    device.temperature == null
      ? "—"
      : device.temperatureUnit === "fahrenheit"
        ? temperatureDisplay(device.temperature, "fahrenheit")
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

export function DevicesScreen({
  session,
  state,
  t,
  korean,
  onToast,
  header,
}: {
  session: DevicesScreenSession | null
  state: SessionSnapshot
  t: Translations["devices"]
  korean: boolean
  onToast: (message: string) => void
  header?: ReactNode
}) {
  const { colors } = useAppTheme().theme
  const [adding, setAdding] = useState<"machine" | "scale" | null>(null)
  const [actionError, setActionError] = useState<SessionErrorCode>()
  const searchGeneration = useRef(0)
  const [refreshing, setRefreshing] = useState(false)
  const saved = state.devices.filter((device) => device.registered)
  const categoryBusy = (category: "machine" | "scale") =>
    state.devices.some(
      (device) =>
        device.category === category &&
        ["connecting", "pairing", "verifying"].includes(device.state),
    )
  const registerPage = saved.length === 0
  const error = actionError ?? state.error
  const errorText = error ? t.errors[error] : undefined

  useEffect(() => {
    if (adding && state.devices.some((device) => device.registered && device.category === adding))
      setAdding(null)
  }, [adding, state.devices])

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
    <>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
        accessibilityElementsHidden={adding != null}
        importantForAccessibility={adding ? "no-hide-descendants" : "auto"}
        alwaysBounceVertical
        refreshControl={
          !registerPage && session ? (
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
        {header}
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
        {error && (
          <>
            <Text text={errorText} accessibilityRole="alert" style={{ color: colors.error }} />
            {error === "unauthorized" && (
              <Button
                text={t.settings}
                onPress={() => {
                  void Linking.openSettings()
                }}
              />
            )}
          </>
        )}
        {(["machine", "scale"] as const).flatMap((category) => {
          const devices = state.devices.filter(
            (device) =>
              device.category === category &&
              (device.registered || ["connecting", "pairing", "verifying"].includes(device.state)),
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
                <Text text={`${t[category]} · ${t.missing}`} style={{ color: colors.textDim }} />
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
              onToast={onToast}
              locked={
                (!!state.automaticExtraction &&
                  !["completed", "fault"].includes(state.automaticExtraction.phase)) ||
                saved.some(
                  (item) =>
                    item.category === "machine" && !!item.operation && item.operation !== "idle",
                )
              }
            />
          ))
        })}
      </ScrollView>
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
          onRegister={(id, model) =>
            void act(() => (model ? session.selectDevice(id, model) : session.selectDevice(id)))
          }
        />
      )}
    </>
  )
}
const styles = StyleSheet.create({
  battery: { alignItems: "center", flexDirection: "row", flexShrink: 0, gap: 4 },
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
  reading: { alignItems: "center", flexDirection: "row", gap: 8 },
  screenTitle: { fontSize: 22, letterSpacing: -0.6, lineHeight: 30 },
  section: { borderRadius: 20, borderStyle: "dashed", borderWidth: 1, gap: 14, padding: 18 },
  statusRow: { alignItems: "center", flexDirection: "row", flexWrap: "nowrap", gap: 6 },
  statusText: { flexShrink: 1 },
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
})
