import { SessionFailure } from "@/services/SessionFailure"

import { NativeTransport } from "./NativeTransport"
import type { GattProfile, LinkOptions } from "../../../modules/device-session/NativeBle"
import { NativePeer } from "../../../test/nativePeer"

const gatt: GattProfile = {
  service: "service",
  notify: "notify",
  write: "write",
}
const options: LinkOptions = { mtu: 185, settleMs: 10 }

function transport(peer: NativePeer, requiresBond = false) {
  return new NativeTransport(peer, "device-1", "token-1", requiresBond, gatt, options)
}

describe("NativeTransport", () => {
  test("opens with the token and GATT profile, including the scale pairing probe", async () => {
    const peer = new NativePeer()
    await transport(peer, true).open()
    expect(peer.profiles).toEqual([{ id: "device-1", requiresBond: true, gatt, options }])
    expect(peer.pairingProbes[0]?.[0]).toBe(0xa5)
    expect(peer.links.get("device-1")).toBe("token-1")
  })

  test("delivers only data addressed to this link and ignores stale tokens", async () => {
    const peer = new NativePeer()
    const link = transport(peer)
    await link.open()
    const received: number[][] = []
    link.subscribe(
      (bytes) => received.push([...bytes]),
      () => {},
    )
    peer.emit({ type: "data", id: "other", token: "token-1", bytes: [1] })
    peer.emit({ type: "data", id: "device-1", token: "stale", bytes: [2] })
    peer.emit({ type: "data", id: "device-1", token: "token-1", bytes: [3, 4] })
    expect(received).toEqual([[3, 4]])
  })

  test("a native error becomes a SessionFailure for subscribers, reads and writes", async () => {
    const peer = new NativePeer()
    const link = transport(peer)
    await link.open()
    const errors: Error[] = []
    link.subscribe(
      () => {},
      (error) => errors.push(error),
    )
    peer.emit({ type: "error", id: "device-1", token: "token-1", code: "timeout" })
    expect(errors).toHaveLength(1)
    expect(errors[0]).toBeInstanceOf(SessionFailure)
    expect((errors[0] as SessionFailure).code).toBe("timeout")
    await expect(link.read("service", "notify")).rejects.toMatchObject({ code: "timeout" })
    await expect(link.write(Uint8Array.of(1))).rejects.toMatchObject({ code: "timeout" })
  })

  test("disconnect marks the link failed and notifies the active subscriber", async () => {
    const peer = new NativePeer()
    const link = transport(peer)
    await link.open()
    const errors: Error[] = []
    link.subscribe(
      () => {},
      (error) => errors.push(error),
    )
    peer.emit({ type: "disconnected", id: "device-1", token: "token-1" })
    expect(errors).toHaveLength(1)
    expect((errors[0] as SessionFailure).code).toBe("connectionFailed")
  })

  test("close removes the listener, keeps the native close idempotent and allows reopen", async () => {
    const peer = new NativePeer()
    const first = transport(peer)
    await first.open()
    const received: number[][] = []
    first.subscribe(
      (bytes) => received.push([...bytes]),
      () => {},
    )
    await first.close()
    expect(peer.listeners.size).toBe(0)
    peer.emit({ type: "data", id: "device-1", token: "token-1", bytes: [9] })
    expect(received).toEqual([])

    const second = transport(peer)
    await second.open()
    second.subscribe(
      (bytes) => received.push([...bytes]),
      () => {},
    )
    peer.emit({ type: "data", id: "device-1", token: "token-1", bytes: [5] })
    expect(received).toEqual([[5]])
    await second.close()
  })

  test("open failure closes the partially opened native link and rethrows", async () => {
    const peer = new NativePeer()
    const originalOpen = peer.open.bind(peer)
    peer.open = async (...args) => {
      await originalOpen(...args)
      throw new Error("native open failed")
    }
    const link = transport(peer)
    await expect(link.open()).rejects.toThrow("native open failed")
    expect(peer.listeners.size).toBe(0)
    expect(peer.links.get("device-1")).toBeUndefined()
  })
})
