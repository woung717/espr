import type { BleManager, Device, Subscription } from 'react-native-ble-plx';
import { fromBase64, toBase64 } from './base64';
import {
  DEFAULT_MODEL,
  type DiscoveryHint,
  type GattProfile,
  gattForModel,
  identifyAdvertisement,
  type ModelId,
  normalizeUuid,
  profile,
} from './models';
import type { BleTransport, Unsubscribe } from './transport';

export { identifyAdvertisement };
export interface PlxOptions {
  writeMode?: 'auto' | 'withResponse' | 'withoutResponse';
  connectionTimeoutMs?: number;
  /** No CCCD completion Promise in ble-plx. initialize() still waits for one valid frame. */
  notificationGraceMs?: number;
}
/** GATT adapter only. FFE1 is both the notification and command-write characteristic. */
export class PlxTransport implements BleTransport {
  readonly model: ModelId;
  private readonly gatt: GattProfile;
  private readonly options: PlxOptions;
  private device?: Device;
  private monitoring?: Subscription;
  private disconnecting?: Subscription;
  private onError?: (error: Error) => void;
  private subscribed = false;
  private opening = false;
  private generation = 0;
  private subscriptionGeneration = 0;
  private nativeError?: Error;
  private mode: 'withResponse' | 'withoutResponse' = 'withResponse';
  private ready: Promise<void> = Promise.resolve();
  constructor(manager: BleManager, deviceId: string, model?: ModelId, options?: PlxOptions);
  constructor(manager: BleManager, deviceId: string, options?: PlxOptions);
  constructor(
    private readonly manager: BleManager,
    readonly deviceId: string,
    modelOrOptions: ModelId | PlxOptions = DEFAULT_MODEL,
    maybeOptions: PlxOptions = {},
  ) {
    const model = typeof modelOrOptions === 'string' ? modelOrOptions : DEFAULT_MODEL;
    const rawOptions = typeof modelOrOptions === 'string' ? maybeOptions : modelOrOptions;
    if (rawOptions === null || typeof rawOptions !== 'object') {
      throw new TypeError('Invalid PlxTransport options');
    }
    const options = { ...rawOptions };
    this.model = profile(model).id;
    this.gatt = gattForModel(model);
    if (!deviceId) {
      throw new TypeError('Missing device ID');
    }
    for (const [name, value] of [
      ['connectionTimeoutMs', options.connectionTimeoutMs],
      ['notificationGraceMs', options.notificationGraceMs],
    ] as const) {
      if (
        value !== undefined &&
        (!Number.isFinite(value) || value < (name === 'notificationGraceMs' ? 0 : 1))
      ) {
        throw new RangeError(`Invalid ${name}`);
      }
    }
    if (
      options.writeMode !== undefined &&
      !['auto', 'withResponse', 'withoutResponse'].includes(options.writeMode)
    ) {
      throw new TypeError('Invalid writeMode');
    }
    this.options = options;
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
      throw new Error('Transport already opening/open');
    }
    this.opening = true;
    this.nativeError = undefined;
    const generation = ++this.generation;
    try {
      const device = await this.manager.connectToDevice(this.deviceId, {
        timeout: this.options.connectionTimeoutMs ?? 10000,
      });
      this.device = device;
      if (generation !== this.generation) {
        throw new Error('Connection cancelled');
      }
      this.disconnecting = this.manager.onDeviceDisconnected(this.deviceId, (error) => {
        this.nativeFailure(error ?? new Error('Device disconnected'), generation);
      });
      const discovered = await device.discoverAllServicesAndCharacteristics();
      this.check(generation);
      this.device = discovered;
      const chars = await discovered.characteristicsForService(this.gatt.service);
      this.check(generation);
      const writeUuid = normalizeUuid(this.gatt.write);
      const notifyUuid = normalizeUuid(this.gatt.notify);
      const characteristic = chars.find((c) => {
        const uuid = normalizeUuid(c.uuid);
        return (
          uuid === writeUuid &&
          uuid === notifyUuid &&
          c.isNotifiable &&
          (c.isWritableWithResponse || c.isWritableWithoutResponse)
        );
      });
      if (!characteristic) {
        throw new Error('Required Felicita GATT characteristic (FFE1 notify+write) unavailable');
      }
      const mode = this.options.writeMode ?? 'auto';
      this.mode =
        mode === 'auto'
          ? characteristic.isWritableWithResponse
            ? 'withResponse'
            : 'withoutResponse'
          : mode;
      if (
        (this.mode === 'withResponse' && !characteristic.isWritableWithResponse) ||
        (this.mode === 'withoutResponse' && !characteristic.isWritableWithoutResponse)
      ) {
        throw new Error('Requested GATT write mode unsupported');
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
      throw new Error('Only one subscriber per transport');
    }
    this.subscribed = true;
    this.onError = onError;
    const subscriptionGeneration = ++this.subscriptionGeneration;
    this.ready = new Promise((resolve) =>
      setTimeout(resolve, this.options.notificationGraceMs ?? 300),
    );
    const monitoring = device.monitorCharacteristicForService(
      this.gatt.service,
      this.gatt.notify,
      (error, value) => {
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
        if (value?.value != null) {
          try {
            onData(fromBase64(value.value));
          } catch (error) {
            this.nativeFailure(
              error instanceof Error ? error : new Error(String(error)),
              generation,
            );
          }
        }
      },
      undefined,
      'notification',
    );
    // Handle a synchronous notification failure which triggered close/unsubscribe.
    if (generation !== this.generation || !this.subscribed || this.nativeError) {
      monitoring.remove();
    } else {
      this.monitoring = monitoring;
    }
    return () => {
      monitoring.remove();
      if (this.monitoring === monitoring) {
        ++this.subscriptionGeneration;
        this.monitoring = undefined;
        this.subscribed = false;
        this.onError = undefined;
      }
    };
  }
  async write(data: Uint8Array): Promise<void> {
    const generation = this.generation;
    this.check(generation);
    if (!this.subscribed) {
      throw new Error('Notifications not registered');
    }
    const snapshot = data.slice();
    await this.ready;
    const device = this.check(generation);
    if (!this.subscribed) {
      throw new Error('Notifications removed');
    }
    const mtu = Number.isFinite(device.mtu) ? device.mtu : 23;
    if (!snapshot.length || snapshot.length > Math.max(20, mtu - 3)) {
      throw new RangeError(
        'Command exceeds negotiated ATT payload; automatic fragmentation is not supported',
      );
    }
    if (this.mode === 'withResponse') {
      await device.writeCharacteristicWithResponseForService(
        this.gatt.service,
        this.gatt.write,
        toBase64(snapshot),
      );
    } else {
      await device.writeCharacteristicWithoutResponseForService(
        this.gatt.service,
        this.gatt.write,
        toBase64(snapshot),
      );
    }
    this.check(generation);
  }
  async close(): Promise<void> {
    ++this.generation;
    ++this.subscriptionGeneration;
    this.onError = undefined;
    this.subscribed = false;
    this.monitoring?.remove();
    this.monitoring = undefined;
    this.disconnecting?.remove();
    this.disconnecting = undefined;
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
/** Shared BLE manager supports one scan at a time; host arbitrates scale scanning. */
export function scanFelicita(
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
    if (stopped) {
      return;
    }
    stopped = true;
    clearTimeout(timer);
    void manager.stopDeviceScan().catch(onError);
  };
  const timer = setTimeout(stop, durationMs);
  void manager
    .startDeviceScan(null, { allowDuplicates: true }, (error, device) => {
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
      try {
        const hint = identifyAdvertisement(device.name || device.localName, device.serviceUUIDs);
        if (hint) {
          onResult({ device, hint });
        }
      } catch (error) {
        onError(error instanceof Error ? error : new Error(String(error)));
      }
    })
    .catch((error) => {
      stop();
      onError(error);
    });
  return stop;
}
