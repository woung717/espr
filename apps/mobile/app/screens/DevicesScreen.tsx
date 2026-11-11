import { memo, useCallback, useEffect, useMemo, useState } from "react"
import { Linking, Pressable, ScrollView, StyleSheet, View } from "react-native"
import { getLocales } from "expo-localization"
import { useMMKVString } from "react-native-mmkv"
import { SafeAreaView } from "react-native-safe-area-context"

import { Button } from "@/components/Button"
import { Text } from "@/components/Text"
import { sessionErrorCode } from "@/services/devices/SessionFailure"
import { useAppTheme } from "@/theme/context"
import { requestPermissions } from "@/utils/requestBluetoothPermissions"
import { storage } from "@/utils/storage"

import { EquipmentControls } from "./EquipmentControls"
import {
  deviceSession,
  MACHINE_MODELS,
  SCALE_MODELS,
  type DeviceModel,
  type DeviceRecord,
  type DeviceSession,
  type SessionSnapshot,
} from "../../modules/device-session"

const en = {
  title: "Your coffee, connected.",
  register: "Connect your equipment",
  home: "Your brew station",
  intro: "Register an espresso machine or scale to get started.",
  machine: "Espresso machine",
  scale: "Scale",
  add: "Add a device",
  scan: "Find nearby devices",
  scanning: "Searching…",
  stopScan: "Stop searching",
  none: "No devices found yet. Turn on your equipment, keep it nearby, and try again.",
  select: "Confirm the model printed on your equipment.",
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
  native: "Install the iOS or Android development build to use Bluetooth.",
  back: "Back to home",
  language: "Language",
  theme: "Appearance",
  system: "System",
  light: "Light",
  dark: "Dark",
  firmware: "Firmware",
  hardware: "Hardware",
  temperature: "Temperature",
  weight: "Weight",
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
    modelMismatch:
      "The device does not match the selected model. Check the product model and retry.",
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
  add: "기기 추가",
  scan: "주변 기기 검색",
  scanning: "검색 중…",
  stopScan: "검색 중지",
  none: "아직 발견한 기기가 없습니다. 기기 전원을 켜고 가까이에서 다시 검색하세요.",
  select: "제품에 표시된 모델을 확인하세요.",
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
  native: "Bluetooth를 사용하려면 iOS 또는 Android 개발 빌드를 설치하세요.",
  back: "홈으로 돌아가기",
  language: "언어",
  theme: "테마",
  system: "기기 설정",
  light: "라이트",
  dark: "다크",
  firmware: "펌웨어",
  hardware: "하드웨어",
  temperature: "온도",
  weight: "무게",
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
    modelMismatch: "선택한 모델과 실제 기기가 다릅니다. 제품 모델을 확인하고 다시 시도하세요.",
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
}: {
  device: DeviceRecord
  session: DeviceSession | null
  busy: boolean
  t: typeof en
  locked: boolean
  onConnect: (device: DeviceRecord) => void
}) {
  const { colors } = useAppTheme().theme
  const textStyle = { color: colors.text }
  return (
    <View style={[styles.card, { borderColor: colors.border }]}>
      <Text
        text={`${device.category === "machine" ? t.machine : t.scale} · ${device.model}`}
        preset="bold"
        style={textStyle}
      />
      <Text text={device.name} style={textStyle} />
      <Text
        text={t[device.state]}
        style={{ color: device.state === "ready" ? colors.tint : colors.textDim }}
      />
      {device.state === "ready" ? (
        <>
          {device.temperature != null && (
            <Text
              text={`${t.temperature}  ${device.temperatureUnit === "fahrenheit" ? Number((device.temperature * 1.8 + 32).toFixed(1)) : device.temperature} °${device.temperatureUnit === "fahrenheit" ? "F" : "C"}`}
              preset="heading"
              style={textStyle}
            />
          )}
          {device.weightGrams != null && (
            <Text
              text={`${t.weight}  ${device.weightGrams.toFixed(1)} g`}
              preset="heading"
              style={textStyle}
            />
          )}
          {device.category === "scale" && device.weightGrams == null && (
            <Text text={t.waiting} style={textStyle} />
          )}
          {device.battery != null && (
            <Text text={`${t.battery}  ${device.battery}%`} style={textStyle} />
          )}
          {(device.charging || device.full) && (
            <Text text={device.full ? t.charged : t.charging} style={textStyle} />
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
          {device.firmware && <Text text={`${t.firmware}  ${device.firmware}`} style={textStyle} />}
          {device.hardware && <Text text={`${t.hardware}  ${device.hardware}`} style={textStyle} />}
        </>
      ) : (
        <Button text={t.connect} disabled={busy || !session} onPress={() => onConnect(device)} />
      )}
      {session && (
        <EquipmentControls device={device} session={session} korean={t === ko} locked={locked} />
      )}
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
  const [adding, setAdding] = useState(false)
  const [selection, setSelection] = useState<Record<string, DeviceModel>>({})
  const [actionError, setActionError] = useState<string>()
  const [requesting, setRequesting] = useState(false)
  const saved = state.devices.filter((device) => device.registered)
  const busy =
    requesting ||
    state.devices.some((device) => ["connecting", "pairing", "verifying"].includes(device.state))
  const registerPage = saved.length === 0 || adding
  const error = actionError ?? state.error
  const message = error
    ? (t.errors[error as keyof typeof t.errors] ?? t.errors.unexpected)
    : undefined
  const { colors } = theme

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
    return () => {
      active = false
      subscription.remove()
    }
  }, [session])

  const act = useCallback(async (operation: () => Promise<void>) => {
    setActionError(undefined)
    setRequesting(true)
    try {
      await operation()
    } catch (error) {
      setActionError(sessionErrorCode(error))
    } finally {
      setRequesting(false)
    }
  }, [])
  const connect = useCallback(
    (device: DeviceRecord) => {
      void act(async () => {
        await session?.selectDevice(device.id, device.model)
      })
    },
    [act, session],
  )
  const scan = () =>
    act(async () => {
      if (!(await requestPermissions())) {
        setActionError("unauthorized")
        return
      }
      await session?.scan()
    })
  const textStyle = { color: colors.text }

  return (
    <SafeAreaView style={[styles.fill, { backgroundColor: colors.background }]}>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Text text="espr" preset="heading" style={textStyle} />
          <Text text={t.title} style={{ color: colors.textDim }} />
        </View>
        <View style={styles.row}>
          <Button
            text={`${t.language}: ${language === "ko" ? "한국어" : language === "en" ? "English" : t.system}`}
            onPress={() =>
              setLanguage(language === undefined ? "ko" : language === "ko" ? "en" : undefined)
            }
          />
          <Button
            text={`${t.theme}: ${themePreference === undefined ? t.system : themeContext === "dark" ? t.dark : t.light}`}
            onPress={() => {
              const next =
                themePreference === undefined
                  ? "light"
                  : themePreference === "light"
                    ? "dark"
                    : undefined
              setThemeContextOverride(next)
            }}
          />
        </View>
        <Text text={registerPage ? t.register : t.home} preset="subheading" style={textStyle} />
        {!session && (
          <Text text={t.native} accessibilityRole="alert" style={{ color: colors.error }} />
        )}
        {message && (
          <View style={[styles.card, { backgroundColor: colors.errorBackground }]}>
            <Text text={message} accessibilityRole="alert" style={{ color: colors.error }} />
            {error === "unauthorized" && (
              <Button
                text={t.settings}
                onPress={() => {
                  void Linking.openSettings()
                }}
              />
            )}
          </View>
        )}
        {saved.map((device) => (
          <RegisteredCard
            key={device.id}
            device={device}
            session={session}
            busy={busy}
            t={t}
            onConnect={connect}
            locked={saved.some(
              (item) =>
                item.category === "machine" && !!item.operation && item.operation !== "idle",
            )}
          />
        ))}
        {!registerPage && (
          <>
            {(["machine", "scale"] as const)
              .filter((category) => !saved.some((device) => device.category === category))
              .map((category) => (
                <Text
                  key={category}
                  text={`${t[category]} · ${t.missing}`}
                  style={{ color: colors.textDim }}
                />
              ))}
            <Button text={t.add} onPress={() => setAdding(true)} />
          </>
        )}
        {registerPage && (
          <>
            {saved.length === 0 && <Text text={t.intro} style={{ color: colors.textDim }} />}
            <Button
              text={state.scanning ? t.stopScan : t.scan}
              disabled={!session || busy}
              onPress={
                state.scanning
                  ? () =>
                      act(async () => {
                        await session?.stopScan()
                      })
                  : scan
              }
            />
            {state.scanning && (
              <Text text={t.scanning} accessibilityRole="progressbar" style={textStyle} />
            )}
            {(["machine", "scale"] as const).map((category) => {
              const categoryModels = category === "machine" ? MACHINE_MODELS : SCALE_MODELS
              const joining = state.devices.filter(
                (device) =>
                  !device.registered &&
                  !["failed", "disconnected"].includes(device.state) &&
                  (categoryModels as readonly string[]).includes(device.model),
              )
              const cards = state.candidates.filter(
                (candidate) =>
                  !saved.some((device) => device.id === candidate.id) &&
                  candidate.models.some((model) =>
                    (categoryModels as readonly string[]).includes(model),
                  ),
              )
              return (
                <View key={category} style={styles.section}>
                  <Text text={t[category]} preset="subheading" style={textStyle} />
                  {joining.map((device) => (
                    <Text
                      key={device.id}
                      text={`${device.model} · ${t[device.state]}`}
                      style={textStyle}
                    />
                  ))}
                  {cards.map((candidate) => {
                    const options = candidate.models.filter((model) =>
                      (categoryModels as readonly string[]).includes(model),
                    )
                    const chosen = options.includes(selection[candidate.id])
                      ? selection[candidate.id]
                      : options[0]
                    return (
                      <View
                        key={candidate.id}
                        style={[styles.card, { borderColor: colors.border }]}
                      >
                        <Text text={candidate.name} preset="bold" style={textStyle} />
                        <Text text={`${candidate.rssi} dBm`} style={{ color: colors.textDim }} />
                        <Text text={t.select} style={textStyle} />
                        <View style={styles.row}>
                          {options.map((option) => (
                            <Pressable
                              key={option}
                              accessibilityRole="radio"
                              accessibilityState={{ checked: chosen === option }}
                              accessibilityLabel={option}
                              disabled={busy}
                              onPress={() =>
                                setSelection((current) => ({ ...current, [candidate.id]: option }))
                              }
                              style={[
                                styles.model,
                                { borderColor: chosen === option ? colors.tint : colors.border },
                              ]}
                            >
                              <Text text={option} style={textStyle} />
                            </Pressable>
                          ))}
                        </View>
                        <Button
                          text={t.save}
                          disabled={busy || !chosen || !session}
                          onPress={() =>
                            act(async () => {
                              await session?.selectDevice(candidate.id, chosen)
                            })
                          }
                        />
                      </View>
                    )
                  })}
                  {!state.scanning && joining.length === 0 && cards.length === 0 && (
                    <Text text={t.none} style={{ color: colors.textDim }} />
                  )}
                </View>
              )
            })}
            {saved.length > 0 && <Button text={t.back} onPress={() => setAdding(false)} />}
          </>
        )}
      </ScrollView>
    </SafeAreaView>
  )
}
const styles = StyleSheet.create({
  card: { borderRadius: 18, borderWidth: 1, gap: 12, padding: 20 },
  content: { gap: 20, padding: 24, paddingBottom: 56 },
  fill: { flex: 1 },
  header: { gap: 8, marginTop: 20 },
  model: { borderRadius: 10, borderWidth: 2, paddingHorizontal: 14, paddingVertical: 10 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  section: { gap: 12 },
})
