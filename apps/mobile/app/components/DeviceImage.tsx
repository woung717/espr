import { Image, type ImageSourcePropType, StyleSheet, View } from "react-native"

import type { DeviceModel } from "@/services/devices/types"
import { useAppTheme } from "@/theme/context"

const artwork: Record<DeviceModel, ImageSourcePropType> = {
  PCM03: require("../../assets/devices/happygo-pcm03.png"),
  PCM03S: require("../../assets/devices/happygo-pcm03.png"),
  PCM03SPRO: require("../../assets/devices/happygo-pcm03.png"),
  PCM03SMAX: require("../../assets/devices/happygo-pcm03.png"),
  PCM03SMAXP: require("../../assets/devices/happygo-pcm03.png"),
  OLD_DOUBLE: require("../../assets/devices/blackmirror-double.png"),
  DOT: require("../../assets/devices/blackmirror-dot.png"),
  BASIC3: require("../../assets/devices/blackmirror-basic3.png"),
  ESPRO: require("../../assets/devices/blackmirror-espro.png"),
  BOOKOO_THEMIS_ULTRA: require("../../assets/devices/bookoo-themis-ultra.png"),
  BOOKOO_THEMIS_MINI: require("../../assets/devices/bookoo-themis-mini.png"),
  FELICITA_ARC: require("../../assets/devices/felicita-arc.png"),
  FELICITA_PARALLEL: require("../../assets/devices/felicita-parallel.png"),
  FELICITA_INCLINE: require("../../assets/devices/felicita-incline.png"),
}

// Original files include transparent layout margins; frame the product in the UI.
const framing: Partial<
  Record<
    DeviceModel,
    {
      width: number
      height: number
      x: number
      y: number
      productWidth: number
      productHeight: number
    }
  >
> = {
  DOT: { width: 1125, height: 900, x: 447, y: 569, productWidth: 231, productHeight: 114 },
  OLD_DOUBLE: { width: 1125, height: 900, x: 303, y: 181, productWidth: 492, productHeight: 554 },
  BASIC3: { width: 1125, height: 900, x: 375, y: 243, productWidth: 374, productHeight: 441 },
  ESPRO: { width: 990, height: 570, x: 203, y: 39, productWidth: 561, productHeight: 480 },
  BOOKOO_THEMIS_ULTRA: {
    width: 768,
    height: 691,
    x: 24,
    y: 24,
    productWidth: 720,
    productHeight: 643,
  },
  BOOKOO_THEMIS_MINI: {
    width: 688,
    height: 688,
    x: 24,
    y: 24,
    productWidth: 640,
    productHeight: 640,
  },
  FELICITA_ARC: { width: 768, height: 438, x: 24, y: 24, productWidth: 720, productHeight: 390 },
  FELICITA_PARALLEL: {
    width: 768,
    height: 415,
    x: 24,
    y: 24,
    productWidth: 720,
    productHeight: 367,
  },
  FELICITA_INCLINE: {
    width: 768,
    height: 425,
    x: 24,
    y: 24,
    productWidth: 720,
    productHeight: 377,
  },
}

/** Decorative product artwork; the adjacent device label provides its accessible name. */
export function DeviceImage({ model, size = 64 }: { model: DeviceModel; size?: number }) {
  const { colors } = useAppTheme().theme
  const frame = framing[model] ?? {
    width: 53,
    height: 136,
    x: 7,
    y: 5,
    productWidth: 39,
    productHeight: 124,
  }
  const scale = Math.min((size - 14) / frame.productWidth, (size - 14) / frame.productHeight)
  const imageStyle = {
    height: frame.height * scale,
    width: frame.width * scale,
    left: (size - frame.productWidth * scale) / 2 - frame.x * scale,
    top: (size - frame.productHeight * scale) / 2 - frame.y * scale,
  }
  return (
    <View
      style={[styles.frame, { backgroundColor: colors.deviceSurface, width: size, height: size }]}
    >
      <Image
        accessible={false}
        source={artwork[model]}
        resizeMode="contain"
        style={[styles.image, imageStyle]}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  frame: {
    alignItems: "center",
    borderRadius: 16,
    height: 64,
    justifyContent: "center",
    overflow: "hidden",
    width: 64,
  },
  image: { position: "absolute" },
})
