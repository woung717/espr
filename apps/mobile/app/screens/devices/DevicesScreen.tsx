import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react"
import {
  Alert,
  AppState,
  Linking,
  Modal,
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

import { Button } from "@/components/Button"
import { DeviceImage } from "@/components/DeviceImage"
import { Text } from "@/components/Text"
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

const en = {
  title: "Your coffee, connected.",
  register: "Connect your equipment",
  home: "Your brew station",
  intro: "Register an espresso machine or scale to get started.",
  machine: "Espresso machine",
  scale: "Scale",
  addMachine: "Add Espresso Machine",
  addScale: "Add Scale",
  scan: "Find nearby devices",
  scanning: "Searching…",
  stopScan: "Stop searching",
  none: "No devices found yet. Turn on your equipment, keep it nearby, and try again.",
  select: "The model will be detected after connecting.",
  save: "Connect and register",
  connect: "Connect",
  ready: "Connected",
  disconnected: "Disconnected",
  connecting: "Connecting…",
  pairing: "Complete system pairing…",
  verifying: "Checking model and settings…",
  failed: "Connection failed",
  waiting: "Waiting for device data",
  missing: "No device registered",
  notReady: "Bluetooth is not ready",
  settings: "Open settings",
  machineSettings: "Machine settings",
  appointment: "Time preset",
  menu: "Device menu",
  collapse: "Collapse card",
  expand: "Expand card",
  disconnect: "Disconnect",
  remove: "Unregister",
  cancel: "Cancel",
  close: "Close",
  native: "Install the iOS or Android development build to use Bluetooth.",
  back: "Back to home",
  language: "Language",
  theme: "Appearance",
  system: "System",
  light: "Light",
  dark: "Dark",
  temperature: "Temperature",
  currentTemperature: "Current temperature",
  targetTemperature: "Target temperature",
  weight: "Weight",
  timer: "Scale timer",
  appTimer: "App timer",
  battery: "Battery",
  charging: "Charging",
  charged: "Fully charged",
  state: "Device status",
  machineStates: [
    "Standby",
    "Heated extraction",
    "Extraction complete",
    "Extraction",
    "Extraction complete",
    "Hot water",
    "Hot water complete",
  ],
  machineErrors: [
    "Normal",
    "Dry heating",
    "Battery overheating",
    "Heating circuit fault",
    "Low battery during heating",
    "Low battery",
  ],
  overload: "Scale overload report",
  notAvailable: "Not available",
  errors: {
    operationActive: "Stop the machine and confirm its state before changing equipment.",
    stopUnconfirmed: "Stop is unconfirmed. Check the machine directly and reconnect.",
    operationUnconfirmed: "The machine has not confirmed the operation. Read its state.",
    invalidSetting: "Enter a valid value within the device range.",
    unauthorized: "Allow Bluetooth permissions in Settings, then try again.",
    poweredOff: "Turn on Bluetooth and try again.",
    unknown: "Bluetooth is initializing. Please try again.",
    unsupported: "Bluetooth LE is not supported on this device.",
    modelMismatch: "The device model could not be verified. Check the connection and retry.",
    pairingFailed: "Pairing did not complete. Confirm the system prompt and retry.",
    timeout: "The device did not respond in time. Keep it nearby and retry.",
    invalidData: "The device returned invalid information. Reconnect and retry.",
    unknownUnit: "The scale returned an unknown unit. Check the scale settings and retry.",
    gattUnavailable: "The required Bluetooth services are unavailable. Reconnect and retry.",
    storageFailed: "Device registration could not be saved. Please retry.",
    scanFailed: "Search failed. Check Bluetooth permissions and try again.",
    categoryBusy: "A device of this type is already connected.",
    alreadyRegistered: "This device is already connected.",
    deviceUnavailable: "The device is unavailable. Search again with the device nearby.",
    connectionFailed: "Connection failed. Close other apps using this device and retry.",
    unsupportedModel: "This model is not supported in the current app.",
    unexpected: "Something went wrong. Check Bluetooth and try again.",
  },
}
const ko: typeof en = {
  title: "하나로 연결하는 커피 시간",
  register: "기기를 연결하세요",
  home: "나의 추출 공간",
  intro: "에스프레소 머신이나 저울을 등록하고 시작하세요.",
  machine: "에스프레소 머신",
  scale: "저울",
  addMachine: "에스프레소 머신 추가",
  addScale: "저울 추가",
  scan: "주변 기기 검색",
  scanning: "검색 중…",
  stopScan: "검색 중지",
  none: "아직 발견한 기기가 없습니다. 기기 전원을 켜고 가까이에서 다시 검색하세요.",
  select: "연결 후 기기에서 모델을 자동으로 확인합니다.",
  save: "연결하고 등록",
  connect: "연결",
  ready: "연결됨",
  disconnected: "연결 끊김",
  connecting: "연결 중…",
  pairing: "시스템 페어링을 완료하세요…",
  verifying: "모델과 설정 확인 중…",
  failed: "연결 실패",
  waiting: "기기 데이터를 기다리는 중",
  missing: "등록된 기기 없음",
  notReady: "Bluetooth가 준비되지 않았습니다",
  settings: "설정 열기",
  machineSettings: "머신 설정",
  appointment: "예약",
  menu: "기기 메뉴",
  collapse: "카드 접기",
  expand: "카드 펼치기",
  disconnect: "연결 끊기",
  remove: "등록 해제",
  cancel: "취소",
  close: "닫기",
  native: "Bluetooth를 사용하려면 iOS 또는 Android 개발 빌드를 설치하세요.",
  back: "홈으로 돌아가기",
  language: "언어",
  theme: "테마",
  system: "기기 설정",
  light: "라이트",
  dark: "다크",
  temperature: "온도",
  currentTemperature: "현재 온도",
  targetTemperature: "목표 온도",
  weight: "무게",
  timer: "저울 타이머",
  appTimer: "앱 타이머",
  battery: "배터리",
  charging: "충전 중",
  charged: "충전 완료",
  state: "기기 상태",
  machineStates: [
    "대기",
    "가열 추출 중",
    "추출 완료",
    "추출 중",
    "추출 완료",
    "온수 작동 중",
    "온수 완료",
  ],
  machineErrors: [
    "정상",
    "물 부족 가열",
    "배터리 과열",
    "가열 회로 이상",
    "가열 중 배터리 부족",
    "배터리 부족",
  ],
  overload: "저울 과부하 보고",
  notAvailable: "정보 없음",
  errors: {
    operationActive: "머신을 정지하고 상태를 확인한 뒤 기기를 변경하세요.",
    stopUnconfirmed: "정지가 확인되지 않았습니다. 기기를 직접 확인하고 다시 연결하세요.",
    operationUnconfirmed: "기기가 작동을 확인하지 않았습니다. 상태를 다시 읽으세요.",
    invalidSetting: "기기 범위 안의 올바른 값을 입력하세요.",
    unauthorized: "설정에서 Bluetooth 권한을 허용한 뒤 다시 시도하세요.",
    poweredOff: "Bluetooth를 켜고 다시 시도하세요.",
    unknown: "Bluetooth를 준비하고 있습니다. 잠시 후 다시 시도하세요.",
    unsupported: "이 기기는 Bluetooth LE를 지원하지 않습니다.",
    modelMismatch: "기기 모델을 확인하지 못했습니다. 연결을 확인하고 다시 시도하세요.",
    pairingFailed: "페어링을 완료하지 못했습니다. 시스템 요청을 확인하고 다시 시도하세요.",
    timeout: "기기가 제시간에 응답하지 않았습니다. 가까이에서 다시 시도하세요.",
    invalidData: "기기 정보가 올바르지 않습니다. 다시 연결해 주세요.",
    unknownUnit: "저울 단위를 확인할 수 없습니다. 저울 설정을 확인하고 다시 시도하세요.",
    gattUnavailable: "필요한 Bluetooth 서비스를 찾지 못했습니다. 다시 연결하세요.",
    storageFailed: "등록 정보를 저장하지 못했습니다. 다시 시도하세요.",
    scanFailed: "검색에 실패했습니다. Bluetooth 권한을 확인하고 다시 시도하세요.",
    categoryBusy: "같은 종류의 기기가 이미 연결되어 있습니다.",
    alreadyRegistered: "이미 연결된 기기입니다.",
    deviceUnavailable: "기기를 찾을 수 없습니다. 가까이에서 다시 검색하세요.",
    connectionFailed: "연결에 실패했습니다. 이 기기를 사용하는 다른 앱을 닫고 다시 시도하세요.",
    unsupportedModel: "현재 앱에서 지원하지 않는 모델입니다.",
    unexpected: "문제가 발생했습니다. Bluetooth를 확인하고 다시 시도하세요.",
  },
}
const empty: SessionSnapshot = {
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
  onConnect,
  locked,
  onUnregister,
  onDisconnect,
}: {
  device: DeviceRecord
  session: DeviceSession | null
  busy: boolean
  t: typeof en
  locked: boolean
  onConnect: (device: DeviceRecord) => void
  onUnregister: (device: DeviceRecord) => void
  onDisconnect: (device: DeviceRecord) => void
}) {
  const { colors } = useAppTheme().theme
  const textStyle = { color: colors.text }
  const [collapsed, setCollapsed] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [temperatureOnly, setTemperatureOnly] = useState(false)
  const [appointmentOpen, setAppointmentOpen] = useState(false)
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
              style={{ color: device.state === "ready" ? colors.success : colors.textDim }}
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
                      label: t.appointment,
                      icon: "calendar" as const,
                      onPress: () => {
                        setSettingsOpen(false)
                        setAppointmentOpen(true)
                      },
                    },
                    {
                      label: t.machineSettings,
                      icon: "settings" as const,
                      onPress: () => {
                        setAppointmentOpen(false)
                        setTemperatureOnly(false)
                        setSettingsOpen(true)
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
                  <View
                    style={[
                      styles.temperatureVisual,
                      { borderColor: colors.machineBorder, borderTopColor: colors.chartYield },
                    ]}
                  >
                    <MaterialCommunityIcons
                      name="thermometer"
                      size={22}
                      color={colors.chartYield}
                    />
                  </View>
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
            {device.machineState != null && (
              <Text
                text={`${t.state}  ${t.machineStates[device.machineState] ?? t.notAvailable}`}
                style={textStyle}
              />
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
            korean={t === ko}
            locked={locked}
            settingsOpen={settingsOpen}
            temperatureOnly={temperatureOnly}
            appointmentOpen={appointmentOpen}
            onCloseSettings={() => setSettingsOpen(false)}
            onCloseAppointment={() => setAppointmentOpen(false)}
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
  const t = useMemo(
    () => ((language ?? getLocales()[0]?.languageCode) === "ko" ? ko : en),
    [language],
  )
  const [state, setState] = useState(empty)
  const [tab, setTab] = useState<"equipment" | "automatic">("equipment")
  const [adding, setAdding] = useState<"machine" | "scale" | null>(null)
  const [actionError, setActionError] = useState<string>()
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
            korean={t === ko}
            onConnect={() => setTab("equipment")}
          />
        ) : (
          <>
            <View style={styles.welcome}>
              <Text
                text={t.title}
                size="xxs"
                weight="bold"
                style={[styles.eyebrow, { color: colors.tint }]}
              />
              <Text
                text={registerPage ? t.register : t.home}
                style={[styles.screenTitle, textStyle]}
                weight="semiBold"
              />
            </View>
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
                  onConnect={connect}
                  onUnregister={unregister}
                  onDisconnect={disconnect}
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
            {saved.length === 0 && <Text text={t.intro} style={{ color: colors.textDim }} />}
          </>
        )}
      </ScrollView>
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
              text={
                value === "equipment"
                  ? t === ko
                    ? "기기"
                    : "Equipment"
                  : t === ko
                    ? "자동 추출"
                    : "Automatic extraction"
              }
              preset={tab === value ? "bold" : "default"}
            />
          </Pressable>
        ))}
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
      <Modal
        visible={languageOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setLanguageOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <Pressable
            accessible={false}
            onPress={() => setLanguageOpen(false)}
            style={[styles.modalScrim, { backgroundColor: colors.scrim }]}
          />
          <View
            style={[
              styles.modalPanel,
              { backgroundColor: colors.background, borderColor: colors.border },
            ]}
          >
            <View style={styles.modalHeader}>
              <Text text={t.language} preset="subheading" />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t.close}
                hitSlop={8}
                onPress={() => setLanguageOpen(false)}
                style={[styles.modalClose, { borderColor: colors.border }]}
              >
                <Feather name="x" size={22} color={colors.text} />
              </Pressable>
            </View>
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
                  style={[
                    styles.modalOption,
                    { borderColor: selected ? colors.tint : colors.border },
                  ]}
                >
                  <Text text={option.label} />
                  {selected && <Feather name="check" size={18} color={colors.tint} />}
                </Pressable>
              )
            })}
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  )
}
const styles = StyleSheet.create({
  battery: { alignItems: "center", flexDirection: "row", gap: 4 },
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
  cardTitle: { flex: 1, gap: 4, minHeight: 44 },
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
    gap: 20,
    maxWidth: 600,
    paddingBottom: 28,
    paddingHorizontal: 20,
    paddingTop: 12,
    width: "100%",
  },
  currentTemperature: { alignItems: "center", flex: 1, flexDirection: "row", gap: 10, minWidth: 0 },
  eyebrow: { letterSpacing: 1 },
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
  modalBackdrop: { flex: 1, justifyContent: "center", padding: 24 },
  modalClose: {
    alignItems: "center",
    borderRadius: 8,
    borderWidth: 1,
    height: 40,
    justifyContent: "center",
    width: 40,
  },
  modalHeader: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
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
  modalPanel: { borderRadius: 18, borderWidth: 1, gap: 12, padding: 20 },
  modalScrim: { ...StyleSheet.absoluteFillObject, opacity: 0.45 },
  reading: { alignItems: "center", flexDirection: "row", gap: 8 },
  screenTitle: { fontSize: 28, letterSpacing: -1, lineHeight: 38 },
  section: { borderRadius: 20, borderStyle: "dashed", borderWidth: 1, gap: 14, padding: 18 },
  statusRow: { alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: 8 },
  tab: { alignItems: "center", borderTopWidth: 2, flex: 1, gap: 2, paddingVertical: 5 },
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
  temperatureVisual: {
    alignItems: "center",
    borderRadius: 20,
    borderWidth: 2,
    height: 38,
    justifyContent: "center",
    width: 38,
  },
  welcome: { gap: 7, paddingTop: 8 },
})
