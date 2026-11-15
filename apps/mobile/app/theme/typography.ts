// TODO: write documentation about fonts and typography along with guides on how to add custom fonts in own
// markdown file and add links from here

import { Platform } from "react-native"
import { DMSans_300Light as dmSansLight } from "@expo-google-fonts/dm-sans/300Light"
import { DMSans_400Regular as dmSansRegular } from "@expo-google-fonts/dm-sans/400Regular"
import { DMSans_500Medium as dmSansMedium } from "@expo-google-fonts/dm-sans/500Medium"
import { DMSans_600SemiBold as dmSansSemiBold } from "@expo-google-fonts/dm-sans/600SemiBold"
import { DMSans_700Bold as dmSansBold } from "@expo-google-fonts/dm-sans/700Bold"

export const customFontsToLoad = {
  dmSansLight,
  dmSansRegular,
  dmSansMedium,
  dmSansSemiBold,
  dmSansBold,
}

const fonts = {
  dmSans: {
    // Cross-platform Google font.
    light: "dmSansLight",
    normal: "dmSansRegular",
    medium: "dmSansMedium",
    semiBold: "dmSansSemiBold",
    bold: "dmSansBold",
  },
  helveticaNeue: {
    // iOS only font.
    thin: "HelveticaNeue-Thin",
    light: "HelveticaNeue-Light",
    normal: "Helvetica Neue",
    medium: "HelveticaNeue-Medium",
  },
  courier: {
    // iOS only font.
    normal: "Courier",
  },
  sansSerif: {
    // Android only font.
    thin: "sans-serif-thin",
    light: "sans-serif-light",
    normal: "sans-serif",
    medium: "sans-serif-medium",
  },
  monospace: {
    // Android only font.
    normal: "monospace",
  },
}

export const typography = {
  /**
   * The fonts are available to use, but prefer using the semantic name.
   */
  fonts,
  /**
   * The primary font. Used in most places.
   */
  primary: fonts.dmSans,
  /**
   * An alternate font used for perhaps titles and stuff.
   */
  secondary: Platform.select({ ios: fonts.helveticaNeue, android: fonts.sansSerif }),
  /**
   * Lets get fancy with a monospace font!
   */
  code: Platform.select({ ios: fonts.courier, android: fonts.monospace }),
}
