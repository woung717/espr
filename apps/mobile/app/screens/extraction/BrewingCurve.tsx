import { memo, useMemo, useState } from "react"
import { Modal, Pressable, StyleSheet, View } from "react-native"
import { Feather } from "@expo/vector-icons"
import { SafeAreaView } from "react-native-safe-area-context"

import { Text } from "@/components/Text"
import type { ExtractionSample } from "@/services/extraction/types"
import { useAppTheme } from "@/theme/context"

import {
  chartAxes,
  chartHitTest,
  chartSamples,
  chartTime,
  chartTimeline,
  type ChartFocus,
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
}

/** Dual-axis brewing plot with touch inspection and a responsive fullscreen layout. */
export const BrewingCurve = memo(function BrewingCurve(props: Props) {
  const { ink, styles } = useChartStyle()
  const [expanded, setExpanded] = useState(false)
  const origin = props.timeOriginMs === undefined ? 0 : props.timeOriginMs
  const plotProps = {
    samples: chartTimeline(props.samples, origin),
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
            <Text text="Brewing Data" style={styles.heading} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close graph"
              onPress={() => setExpanded(false)}
              style={styles.close}
            >
              <Feather name="x" color={ink.text} size={24} />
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
}: Props & { onExpand?(): void; tall?: boolean }) {
  const { ink, styles } = useChartStyle()
  const [width, setWidth] = useState(0)
  const [showYield, setShowYield] = useState(true)
  const [showFlow, setShowFlow] = useState(true)
  const [focus, setFocus] = useState<ChartFocus>()
  const [axesHeight, setAxesHeight] = useState(0)
  const axes = chartAxes(samples)
  const selected = chartSamples(samples)
  const height = tall ? Math.max(40, axesHeight - 40) : HEIGHT
  const last = selected.at(-1)
  const focused = focus && (focus.kind === "yield" ? showYield : showFlow) ? focus : undefined
  const focusX = focused ? (focused.elapsedMs / axes.durationMs) * width : 0
  const focusY = focused
    ? height *
      (1 -
        Math.max(
          0,
          focused.kind === "yield" ? focused.weightGrams : (focused.flowGramsPerSecond ?? 0),
        ) /
          (focused.kind === "yield" ? axes.weightMax : axes.flowMax))
    : 0
  const bubbleWidth = Math.min(142, width)
  const bubbleLeft = Math.max(0, Math.min(width - bubbleWidth, focusX - bubbleWidth / 2))
  const bubbleBelow = focusY < 92
  const bubbleTop = Math.max(2, Math.min(height - 78, bubbleBelow ? focusY + 12 : focusY - 90))
  const colorFor = (kind: "yield" | "flow") => ink[kind]
  const value = (point: ExtractionSample, kind: "yield" | "flow") =>
    kind === "yield" ? point.weightGrams : (point.reportedFlow ?? point.controlFlow ?? 0)
  const y = (point: ExtractionSample, kind: "yield" | "flow") =>
    height *
    (1 - Math.max(0, value(point, kind)) / (kind === "yield" ? axes.weightMax : axes.flowMax))
  const x = (point: ExtractionSample) => (point.elapsedMs / axes.durationMs) * width
  return (
    <View style={[styles.card, tall && styles.fullscreenCard]}>
      {!tall && <Text text="Brewing Data" style={styles.heading} />}
      <View style={styles.legend}>
        {(["yield", "flow"] as const).map((kind) => {
          const visible = kind === "yield" ? showYield : showFlow
          return (
            <Pressable
              key={kind}
              accessibilityRole="button"
              accessibilityLabel={kind === "yield" ? "Yield curve" : "Flow curve"}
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
                text={kind === "yield" ? "Yield" : "Flow (yield)"}
                size="xs"
                style={{ color: colorFor(kind) }}
              />
            </Pressable>
          )
        })}
        {onExpand && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Expand graph"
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
          <Text text="g" style={[styles.axisText, styles.unit]} />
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
            accessibilityLabel="Yield and Flow graph"
            onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
            style={[styles.plot, { height }]}
          >
            {[1, 2, 3, 4].map((i) => (
              <View key={i} style={[styles.grid, { top: (height * i) / 5 }]} />
            ))}
            <View accessibilityLabel="yield curve" pointerEvents="none" />
            <View accessibilityLabel="flow curve" pointerEvents="none" />
            {(["flow", "yield"] as const).map(
              (kind) =>
                (kind === "yield" ? showYield : showFlow) && (
                  <View key={kind} pointerEvents="none" style={styles.canvas}>
                    {width > 0 &&
                      selected.slice(1).map((point, i) => {
                        const prior = selected[i],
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
            {stopElapsedMs != null && (
              <View
                pointerEvents="none"
                style={[
                  styles.stop,
                  { left: Math.min(1, stopElapsedMs / axes.durationMs) * width },
                ]}
              />
            )}
            <Pressable
              accessibilityLabel="Inspect graph"
              onPress={(e) =>
                setFocus(
                  chartHitTest(
                    selected,
                    axes,
                    width,
                    height,
                    { x: e.nativeEvent.locationX, y: e.nativeEvent.locationY },
                    { yield: showYield, flow: showFlow },
                  ),
                )
              }
              style={styles.canvas}
            />
            {focused && width > 0 && (
              <View pointerEvents="none" style={styles.canvas}>
                <View style={[styles.cursor, { left: focusX }]} />
                <View
                  style={[
                    styles.focusPoint,
                    { left: focusX - 4, top: focusY - 4, backgroundColor: colorFor(focused.kind) },
                  ]}
                />
                <View
                  accessibilityLabel="Graph data tooltip"
                  style={[
                    styles.tooltip,
                    {
                      width: bubbleWidth,
                      left: bubbleLeft,
                      top: bubbleTop,
                      borderColor: colorFor(focused.kind),
                    },
                  ]}
                >
                  <Text text={chartTime(focused.elapsedMs)} style={styles.tooltipTime} />
                  <Text
                    text={`Yield  ${focused.weightGrams.toFixed(1)} g`}
                    style={[styles.tooltipValue, { color: ink.yield }]}
                  />
                  <Text
                    text={`Flow  ${focused.flowGramsPerSecond?.toFixed(1) ?? "—"} g/s`}
                    style={[styles.tooltipValue, { color: ink.flow }]}
                  />
                  <View
                    style={[
                      styles.tooltipPointer,
                      {
                        left: Math.max(10, Math.min(bubbleWidth - 18, focusX - bubbleLeft - 4)),
                        ...(bubbleBelow
                          ? { top: -5, borderTopWidth: 1, borderLeftWidth: 1 }
                          : { bottom: -5, borderBottomWidth: 1, borderRightWidth: 1 }),
                        borderColor: colorFor(focused.kind),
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
          <Text text="g/s" style={[styles.axisText, styles.unit]} />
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
