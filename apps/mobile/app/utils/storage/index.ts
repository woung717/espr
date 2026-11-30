import { MMKV } from "react-native-mmkv"

/** Process-wide synchronous storage handle. Hooks and services share this instance. */
export const storage = new MMKV()
