import type { BleManager, Device, Subscription } from 'react-native-ble-plx';
import { fromBase64, toBase64 } from './base64';
import { type DiscoveryHint, identifyAdvertisement } from './models';
import type { BleTransport, Unsubscribe } from './transport';
export const GATT = Object.freeze({
  service: '0000fff0-0000-1000-8000-00805f9b34fb',
  notify: '0000fff1-0000-1000-8000-00805f9b34fb',
  write: '0000fff2-0000-1000-8000-00805f9b34fb',
});
export interface PlxOptions {
  writeMode?: 'withResponse' | 'withoutResponse' | 'auto';
  connectionTimeoutMs?: number;
  /** monitorCharacteristic has no CCCD-ready Promise. Grace interval is not proof of readiness. */
  notificationGraceMs?: number;
}
/** Manager is injected: the host app owns permissions, adapter state and manager lifecycle. */
export class PlxTransport implements BleTransport {
  private device?: Device;
  private monitoring?: Subscription;
  private disconnecting?: Subscription;
  private writeMode: 'withResponse' | 'withoutResponse' = 'withResponse';
  private ready: Promise<void> = Promise.resolve();
  private onError?: (error: Error) => void;
  private subscribed = false;
  private opening = false;
  private generation = 0;
  private subscriptionGeneration = 0;
  private nativeError?: Error;
  constructor(
    private readonly manager: BleManager,
    readonly deviceId: string,
    private readonly options: PlxOptions = {},
  ) {
    this.options = { ...options };
    if (
      options.notificationGraceMs !== undefined &&
      (!Number.isFinite(options.notificationGraceMs) || options.notificationGraceMs < 0)
    ) {
      throw new RangeError('Invalid notificationGraceMs');
    }
  }
  private check(generation: number): Device {
    if (this.nativeError) {
      throw this.nativeError;
    }
    if (!this.device || generation !== this.generation) {
      throw new Error('Transport session ended');
    }
    return this.device;
  }
  private nativeFailure(error: Error, generation: number): void {
    if (generation !== this.generation) {
      return;
    }
    this.nativeError = error;
    this.onError?.(error);
  }
  async open(): Promise<void> {
    if (this.device || this.opening) {
      throw new Error('Transport already open');
    }
    this.opening = true;
    this.nativeError = undefined;
    const generation = ++this.generation;
    try {
      this.device = await this.manager.connectToDevice(this.deviceId, {
        timeout: this.options.connectionTimeoutMs ?? 10000,
      });
      if (generation !== this.generation) {
        throw new Error('Connection cancelled');
      }
      this.disconnecting = this.manager.onDeviceDisconnected(this.deviceId, (error) => {
        this.nativeFailure(error ?? new Error('Device disconnected'), generation);
      });
      const discovered = await this.device.discoverAllServicesAndCharacteristics();
      this.check(generation);
      this.device = discovered;
      const chars = await discovered.characteristicsForService(GATT.service);
      this.check(generation);
      const write = chars.find((c) => c.uuid.toLowerCase() === GATT.write);
      const notify = chars.find((c) => c.uuid.toLowerCase() === GATT.notify);
      if (!write || !notify || (!notify.isNotifiable && !notify.isIndicatable)) {
        throw new Error('Required FFF0/FFF1/FFF2 characteristics unavailable');
      }
      const mode = this.options.writeMode ?? 'auto';
      if (mode !== 'auto' && mode !== 'withResponse' && mode !== 'withoutResponse') {
        throw new TypeError('Invalid writeMode');
      }
      this.writeMode =
        mode === 'auto'
          ? write.isWritableWithResponse
            ? 'withResponse'
            : 'withoutResponse'
          : mode;
      if (
        (this.writeMode === 'withResponse' && !write.isWritableWithResponse) ||
        (this.writeMode === 'withoutResponse' && !write.isWritableWithoutResponse)
      ) {
        throw new Error('Requested write mode unsupported');
      }
    } catch (error) {
      await this.close().catch(() => {});
      throw error;
    } finally {
      this.opening = false;
    }
  }
  subscribe(onData: (data: Uint8Array) => void, onError: (error: Error) => void): Unsubscribe {
    const generation = this.generation;
    const device = this.check(generation);
    if (this.subscribed) {
      throw new Error('Only one notification subscriber is supported');
    }
    this.subscribed = true;
    this.onError = onError;
    const subscriptionGeneration = ++this.subscriptionGeneration;
    this.ready = new Promise((resolve) =>
      setTimeout(resolve, this.options.notificationGraceMs ?? 300),
    );
    const monitoring = device.monitorCharacteristicForService(
      GATT.service,
      GATT.notify,
      (error, characteristic) => {
        if (
          !this.subscribed ||
          generation !== this.generation ||
          subscriptionGeneration !== this.subscriptionGeneration
        ) {
          return;
        }
        if (error) {
          this.nativeFailure(error, generation);
          return;
        }
        if (characteristic?.value != null) {
          try {
            onData(fromBase64(characteristic.value));
          } catch (error) {
            this.nativeFailure(
              error instanceof Error ? error : new Error(String(error)),
              generation,
            );
          }
        }
      },
    );
    if (generation !== this.generation || !this.subscribed || this.nativeError) {
      monitoring.remove();
    } else {
      this.monitoring = monitoring;
    }
    return () => {
      monitoring.remove();
      if (this.monitoring === monitoring) {
        ++this.subscriptionGeneration;
        this.onError = undefined;
        this.monitoring = undefined;
        this.subscribed = false;
      }
    };
  }
  async write(data: Uint8Array): Promise<void> {
    const generation = this.generation;
    this.check(generation);
    if (!this.subscribed) {
      throw new Error('Transport notifications not active');
    }
    // Normal commands in this package are <= 12 bytes, below the default 20-byte ATT payload.
    const snapshot = data.slice();
    await this.ready;
    const device = this.check(generation);
    if (!this.subscribed) {
      throw new Error('Transport closed');
    }
    const mtu = Number.isFinite(device.mtu) ? device.mtu : 23;
    if (snapshot.length > Math.max(20, mtu - 3)) {
      throw new RangeError('Normal frame exceeds negotiated ATT payload');
    }
    if (this.writeMode === 'withResponse') {
      await device.writeCharacteristicWithResponseForService(
        GATT.service,
        GATT.write,
        toBase64(snapshot),
      );
    } else {
      await device.writeCharacteristicWithoutResponseForService(
        GATT.service,
        GATT.write,
        toBase64(snapshot),
      );
    }
    this.check(generation);
  }
  async close(): Promise<void> {
    ++this.generation;
    ++this.subscriptionGeneration;
    this.onError = undefined;
    this.monitoring?.remove();
    this.monitoring = undefined;
    this.disconnecting?.remove();
    this.disconnecting = undefined;
    this.subscribed = false;
    const device = this.device;
    this.device = undefined;
    if (device) {
      await this.manager.cancelDeviceConnection(this.deviceId);
    }
  }
}
export interface ScanResult {
  device: Device;
  hint: DiscoveryHint;
}
/** Foreground scan, explicit cancellation, no connect or control side effects. One scan per manager. */
export function scanHappyGo(
  manager: BleManager,
  onResult: (result: ScanResult) => void,
  onError: (error: Error) => void,
  durationMs = 10000,
): Unsubscribe {
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    throw new RangeError('Invalid scan duration');
  }
  let stopped = false;
  const stop = () => {
    if (!stopped) {
      stopped = true;
      clearTimeout(timer);
      void manager.stopDeviceScan().catch(onError);
    }
  };
  const timer = setTimeout(stop, durationMs);
  void manager
    .startDeviceScan(null, { allowDuplicates: false }, (error, device) => {
      if (stopped) {
        return;
      }
      if (error) {
        stop();
        onError(error);
        return;
      }
      if (!device) {
        return;
      }
      const hint = identifyAdvertisement(device.localName ?? device.name);
      if (hint) {
        onResult({ device, hint });
      }
    })
    .catch((error) => {
      stop();
      onError(error);
    });
  return stop;
}
