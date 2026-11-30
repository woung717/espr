import { encodeFrame as scaleQuery } from "@espr/blackmirror-ble"
import type { BleTransport } from "@espr/happygo-ble"

import type { NativeBle, GattProfile, LinkOptions } from "../../../modules/device-session/NativeBle"
import { SessionFailure, nativeErrorCode } from "../SessionFailure"

/** One native GATT owner per device. Protocol queues and decoding stay in the driver packages. */
export class NativeTransport implements BleTransport {
  private remove?: () => void
  private data?: (bytes: Uint8Array) => void
  private error?: (error: Error) => void
  private failure?: Error
  private closing?: Promise<void>
  constructor(
    private readonly native: NativeBle,
    readonly id: string,
    readonly token: string,
    private readonly requiresBond: boolean,
    private readonly gatt: GattProfile,
    private readonly options: LinkOptions,
  ) {}
  async open() {
    this.failure = undefined
    this.closing = undefined
    const subscription = this.native.addListener("onEvent", (event) => {
      if (
        !("id" in event) ||
        event.id !== this.id ||
        !("token" in event) ||
        event.token !== this.token
      )
        return
      if (event.type === "data") this.data?.(Uint8Array.from(event.bytes))
      if (event.type === "error" || event.type === "disconnected") {
        this.failure = new SessionFailure(
          nativeErrorCode(event.type === "error" ? event.code : "connectionFailed"),
        )
        this.error?.(this.failure)
      }
    })
    this.remove = () => subscription.remove()
    try {
      await this.native.open(
        this.id,
        this.requiresBond,
        this.token,
        this.requiresBond ? Array.from(scaleQuery(2, 0x13)) : [],
        this.gatt,
        this.options,
      )
    } catch (error) {
      await this.close().catch(() => {
        /* Keep the original open failure; cleanup is best-effort. */
      })
      throw error
    }
    if (this.failure) throw this.failure
  }
  subscribe(data: (bytes: Uint8Array) => void, error: (reason: Error) => void) {
    this.data = data
    this.error = error
    if (this.failure) error(this.failure)
    return () => {
      this.data = undefined
      this.error = undefined
    }
  }
  async read(service: string, characteristic: string) {
    if (this.failure) throw this.failure
    return Uint8Array.from(await this.native.read(this.id, this.token, service, characteristic))
  }
  async write(bytes: Uint8Array) {
    if (this.failure) throw this.failure
    await this.native.write(this.id, this.token, Array.from(bytes))
  }
  async close() {
    this.remove?.()
    this.remove = undefined
    this.data = undefined
    this.error = undefined
    this.closing ??= this.native.close(this.id, this.token)
    try {
      await this.closing
    } catch (error) {
      this.closing = undefined
      throw error
    }
  }
}
