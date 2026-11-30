import { memo, useMemo, useState } from "react"
import { Modal, Pressable, StyleSheet, View } from "react-native"
import { Feather } from "@expo/vector-icons"
import { SafeAreaView } from "react-native-safe-area-context"

import { Text } from "@/components/Text"
import { translationsFor } from "@/i18n"
import type { ExtractionSample } from "@/services/extraction/types"
import { useAppTheme } from "@/theme/context"

import {
  chartAxes,
  chartFocusAt,
  chartSamples,
  chartTime,
  chartTimeline,
  type ChartFocus,
  type CurveKind,
} from "./chartGeometry"

function useChartStyle() {
  const { colors } = useAppTheme().theme
  return useMemo(() => {
    const ink = {
      background: colors.surface,
      white: colors.text,
      marker: colors.textDim,
      grid: colors.border,
      text: colors.textDim,
      tooltip: colors.surfaceMuted,
      yield: colors.chartYield,
      flow: colors.chartFlow,
    }
    return { ink, styles: createStyles(ink) }
  }, [colors])
}
const HEIGHT = 160
interface Props {
  samples: ExtractionSample[]
  stopElapsedMs?: number
  timeOriginMs?: number | null
  korean?: boolean
}

/** Dual-axis brewing plot with touch inspection and a responsive fullscreen layout. */
export const BrewingCurve = memo(function BrewingCurve(props: Props) {
  const { styles } = useChartStyle()
  const labels = translationsFor(props.korean ? "ko" : "en").brewingCurve
  const [expanded, setExpanded] = useState(false)
  const origin = props.timeOriginMs === undefined ? 0 : props.timeOriginMs
  const plotProps = {
    samples: chartTimeline(props.samples, origin),
    korean: props.korean,
    stopElapsedMs:
      origin == null || props.stopElapsedMs == null
        ? undefined
        : Math.max(0, props.stopElapsedMs - origin),
  }
  return (
    <>
      <Plot {...plotProps} onExpand={() => setExpanded(true)} />
      <Modal
        visible={expanded}
        animationType="fade"
        supportedOrientations={[
          "portrait",
          "portrait-upside-down",
          "landscape",
          "landscape-left",
          "landscape-right",
        ]}
        onRequestClose={() => setExpanded(false)}
      >
        <SafeAreaView style={styles.fullscreen}>
          <View style={styles.fullscreenHeader}>
            <Text text={labels.title} preset="bold" style={styles.heading} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={labels.closeAccessibility}
              onPress={() => setExpanded(false)}
              style={styles.close}
            >
              <Text text={labels.close} size="xs" style={styles.closeText} />
            </Pressable>
          </View>
          <Plot {...plotProps} tall />
        </SafeAreaView>
      </Modal>
    </>
  )
})
function Plot({
  samples,
  stopElapsedMs,
  onExpand,
  tall = false,
  korean = false,
}: Props & { onExpand?(): void; tall?: boolean }) {
  const { ink, styles } = useChartStyle()
  const labels = translationsFor(korean ? "ko" : "en").brewingCurve
  const [width, setWidth] = useState(0)
  const [showYield, setShowYield] = useState(true)
  const [showFlow, setShowFlow] = useState(true)
  const [focus, setFocus] = useState<ChartFocus>()
  const [axesHeight, setAxesHeight] = useState(0)
  const [bubbleHeight, setBubbleHeight] = useState(78)
  const axes = useMemo(() => chartAxes(samples), [samples])
  const selected = useMemo(() => chartSamples(samples), [samples])
  const height = tall ? Math.max(40, axesHeight - 40) : HEIGHT
  const focused = focus && (showYield || showFlow) ? focus : undefined
  const focusX = focused ? Math.min(1, Math.max(0, focused.elapsedMs / axes.durationMs)) * width : 0
  const focusY = (kind: CurveKind) =>
    focused
      ? height *
        (1 -
          Math.max(0, kind === "yield" ? focused.weightGrams : (focused.flowGramsPerSecond ?? 0)) /
            (kind === "yield" ? axes.weightMax : axes.flowMax))
      : 0
  const focusedPoints = focused
    ? (["yield", "flow"] as const)
        .filter((kind) => (kind === "yield" ? showYield : showFlow))
        .map((kind) => ({ kind, top: focusY(kind) }))
    : []
  const higherPoint = focusedPoints.length
    ? focusedPoints.reduce((higher, point) => (point.top < higher.top ? point : higher))
    : undefined
  const bubbleWidth = Math.min(142, width)
  const bubbleLeft = Math.max(0, Math.min(width - bubbleWidth, focusX - bubbleWidth / 2))
  const bubbleTop = higherPoint ? Math.max(2 - bubbleHeight, higherPoint.top - bubbleHeight - 8) : 0
  const colorFor = (kind: CurveKind) => ink[kind]
  const inspect = (x: number) =>
    setFocus((current) => {
      const next = chartFocusAt(selected, axes, width, x, {
        yield: showYield,
        flow: showFlow,
      })
      return current && next && current.elapsedMs === next.elapsedMs ? current : next
    })
  return (
    <View style={[styles.card, tall && styles.fullscreenCard]}>
      {!tall && <Text text={labels.title} preset="bold" style={styles.heading} />}
      <View style={styles.legend}>
        {(["yield", "flow"] as const).map((kind) => {
          const visible = kind === "yield" ? showYield : showFlow
          return (
            <Pressable
              key={kind}
              accessibilityRole="button"
              accessibilityLabel={kind === "yield" ? labels.yieldCurve : labels.flowCurve}
              accessibilityState={{ selected: visible }}
              onPress={() => (kind === "yield" ? setShowYield(!showYield) : setShowFlow(!showFlow))}
              style={[
                styles.pill,
                {
                  borderColor: colorFor(kind),
                  backgroundColor: visible ? `${colorFor(kind)}55` : ink.background,
                },
              ]}
            >
              <Text
                text={kind === "yield" ? labels.yield : labels.flow}
                size="xs"
                style={{ color: colorFor(kind) }}
              />
            </Pressable>
          )
        })}
        {onExpand && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={labels.expand}
            onPress={onExpand}
            style={styles.expand}
          >
            <Feather name="maximize" size={18} color={ink.text} />
          </Pressable>
        )}
      </View>
      <View
        style={[styles.axes, tall && styles.fullscreenAxes]}
        onLayout={(e) => setAxesHeight(e.nativeEvent.layout.height)}
      >
        <View style={[styles.axisLabels, { height }]}>
          <Text text={labels.grams} style={[styles.axisText, styles.unit]} />
          {[1, 2, 3, 4].map((i) => (
            <Text
              key={i}
              text={String(Number(((axes.weightMax * i) / 5).toFixed(1)))}
              style={[styles.axisText, { top: height * (1 - i / 5) - 8 }]}
            />
          ))}
        </View>
        <View style={styles.middle}>
          <View
            accessible
            accessibilityLabel={labels.graph}
            onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
            style={[styles.plot, { height }]}
          >
            {[1, 2, 3, 4].map((i) => (
              <View key={i} style={[styles.grid, { top: (height * i) / 5 }]} />
            ))}
            <View accessibilityLabel={labels.yieldCurveMarker} pointerEvents="none" />
            <View accessibilityLabel={labels.flowCurveMarker} pointerEvents="none" />
            <CurveLines
              samples={selected}
              width={width}
              height={height}
              axes={axes}
              showYield={showYield}
              showFlow={showFlow}
            />
            {stopElapsedMs != null && (
              <View
                pointerEvents="none"
                style={[
                  styles.stop,
                  { left: Math.min(1, stopElapsedMs / axes.durationMs) * width },
                ]}
              />
            )}
            <View
              accessible
              accessibilityLabel={labels.inspect}
              onStartShouldSetResponder={() => true}
              onResponderGrant={(e) => inspect(e.nativeEvent.locationX)}
              onResponderMove={(e) => inspect(e.nativeEvent.locationX)}
              onResponderTerminationRequest={() => false}
              style={styles.canvas}
            />
            {focused && width > 0 && higherPoint && (
              <View pointerEvents="none" style={styles.canvas}>
                <View style={[styles.cursor, { left: focusX }]} />
                {focusedPoints.map(({ kind, top }) => (
                  <View
                    key={kind}
                    testID={`chart-focus-${kind}`}
                    style={[
                      styles.focusPoint,
                      { left: focusX - 4, top: top - 4, backgroundColor: colorFor(kind) },
                    ]}
                  />
                ))}
                <View
                  accessibilityLabel={labels.tooltip}
                  onLayout={(e) => setBubbleHeight(e.nativeEvent.layout.height)}
                  style={[
                    styles.tooltip,
                    {
                      width: bubbleWidth,
                      left: bubbleLeft,
                      top: bubbleTop,
                      borderColor: ink.text,
                    },
                  ]}
                >
                  <Text text={chartTime(focused.elapsedMs)} style={styles.tooltipTime} />
                  <Text
                    text={`${labels.yield}  ${focused.weightGrams.toFixed(1)} ${labels.grams}`}
                    style={[styles.tooltipValue, { color: ink.yield }]}
                  />
                  <Text
                    text={`${labels.flowShort}  ${focused.flowGramsPerSecond?.toFixed(1) ?? "—"} ${labels.flowUnit}`}
                    style={[styles.tooltipValue, { color: ink.flow }]}
                  />
                  <View
                    style={[
                      styles.tooltipPointer,
                      {
                        left: Math.max(10, Math.min(bubbleWidth - 18, focusX - bubbleLeft - 4)),
                        borderColor: ink.text,
                      },
                    ]}
                  />
                </View>
              </View>
            )}
          </View>
          <View style={styles.times}>
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <Text key={i} text={chartTime((axes.durationMs * i) / 5)} style={styles.timeText} />
            ))}
          </View>
        </View>
        <View style={[styles.axisLabels, { height }]}>
          <Text text={labels.flowUnit} style={[styles.axisText, styles.unit]} />
          {[1, 2, 3, 4].map((i) => (
            <Text
              key={i}
              text={String(Number(((axes.flowMax * i) / 5).toFixed(1)))}
              style={[styles.axisText, { top: height * (1 - i / 5) - 8 }]}
            />
          ))}
        </View>
      </View>
    </View>
  )
}
const CurveLines = memo(function CurveLines({
  samples,
  width,
  height,
  axes,
  showYield,
  showFlow,
}: {
  samples: ExtractionSample[]
  width: number
  height: number
  axes: ReturnType<typeof chartAxes>
  showYield: boolean
  showFlow: boolean
}) {
  const { ink, styles } = useChartStyle()
  const last = samples.at(-1)
  const colorFor = (kind: CurveKind) => ink[kind]
  const value = (point: ExtractionSample, kind: CurveKind) =>
    kind === "yield" ? point.weightGrams : (point.reportedFlow ?? point.controlFlow ?? 0)
  const y = (point: ExtractionSample, kind: CurveKind) =>
    height *
    (1 - Math.max(0, value(point, kind)) / (kind === "yield" ? axes.weightMax : axes.flowMax))
  const x = (point: ExtractionSample) => (point.elapsedMs / axes.durationMs) * width
  return (
    <>
      {(["flow", "yield"] as const).map(
        (kind) =>
          (kind === "yield" ? showYield : showFlow) && (
            <View key={kind} pointerEvents="none" style={styles.canvas}>
              {width > 0 &&
                samples.slice(1).map((point, i) => {
                  const prior = samples[i],
                    x1 = x(prior),
                    x2 = x(point),
                    y1 = y(prior, kind),
                    y2 = y(point, kind)
                  const length = Math.hypot(x2 - x1, y2 - y1)
                  return (
                    <View
                      key={i}
                      style={[
                        styles.line,
                        {
                          left: (x1 + x2 - length) / 2,
                          top: (y1 + y2) / 2 - 0.5,
                          width: length + 0.5,
                          backgroundColor: colorFor(kind),
                          transform: [{ rotate: `${Math.atan2(y2 - y1, x2 - x1)}rad` }],
                        },
                      ]}
                    />
                  )
                })}
              {last && width > 0 && (
                <View
                  style={[
                    styles.endpointGlow,
                    {
                      left: x(last) - 5,
                      top: y(last, kind) - 5,
                      backgroundColor: `${colorFor(kind)}44`,
                    },
                  ]}
                >
                  <View style={[styles.endpoint, { backgroundColor: colorFor(kind) }]} />
                </View>
              )}
            </View>
          ),
      )}
    </>
  )
})
const createStyles = (
  ink: Record<
    "background" | "white" | "marker" | "grid" | "text" | "tooltip" | "yield" | "flow",
    string
  >,
) => {
  const styles = StyleSheet.create({
    axes: { flexDirection: "row", paddingTop: 16 },
    axisLabels: { width: 28 },
    axisText: {
      color: ink.text,
      fontSize: 11,
      lineHeight: 16,
      position: "absolute",
      textAlign: "center",
      width: "100%",
    },
    canvas: { ...StyleSheet.absoluteFillObject },
    card: { backgroundColor: ink.background, borderRadius: 16, gap: 12, padding: 12 },
    close: { alignSelf: "flex-end", padding: 16 },
    closeText: { color: ink.text },
    cursor: {
      borderColor: ink.text,
      borderLeftWidth: 1,
      borderStyle: "dashed",
      bottom: 0,
      position: "absolute",
      top: 0,
    },
    endpoint: { borderRadius: 4, height: 6, width: 6 },
    endpointGlow: {
      alignItems: "center",
      borderRadius: 5,
      height: 10,
      justifyContent: "center",
      position: "absolute",
      width: 10,
    },
    expand: { marginLeft: "auto", padding: 4 },
    focusPoint: {
      borderColor: ink.white,
      borderRadius: 4,
      borderWidth: 1,
      height: 8,
      position: "absolute",
      width: 8,
    },
    fullscreen: { backgroundColor: ink.background, flex: 1, padding: 12 },
    fullscreenAxes: { flex: 1 },
    fullscreenCard: { flex: 1 },
    fullscreenHeader: {
      alignItems: "center",
      flexDirection: "row",
      justifyContent: "space-between",
    },
    grid: { backgroundColor: ink.grid, height: 0.5, left: 0, position: "absolute", right: 0 },
    heading: { color: ink.white, fontSize: 15 },
    legend: { alignItems: "center", flexDirection: "row", gap: 8 },
    line: { borderRadius: 1, height: 1, position: "absolute" },
    middle: { flex: 1 },
    pill: { borderRadius: 20, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 2 },
    plot: { borderColor: ink.grid, borderWidth: 1 },
    stop: {
      borderColor: ink.marker,
      borderLeftWidth: 1,
      borderStyle: "dashed",
      bottom: 0,
      position: "absolute",
      top: 0,
    },
    timeText: { color: ink.text, fontSize: 10, lineHeight: 16 },
    times: {
      flexDirection: "row",
      justifyContent: "space-between",
      marginHorizontal: -14,
      paddingTop: 4,
    },
    tooltip: {
      backgroundColor: ink.tooltip,
      borderRadius: 8,
      borderWidth: 1,
      gap: 2,
      paddingHorizontal: 10,
      paddingVertical: 6,
      position: "absolute",
    },
    tooltipPointer: {
      backgroundColor: ink.tooltip,
      borderBottomWidth: 1,
      borderRightWidth: 1,
      bottom: -5,
      height: 8,
      position: "absolute",
      transform: [{ rotate: "45deg" }],
      width: 8,
    },
    tooltipTime: { color: ink.white, fontSize: 10, lineHeight: 14 },
    tooltipValue: { fontSize: 11, lineHeight: 16 },
    unit: { top: -8 },
  })
  return styles
}
