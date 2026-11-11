import type { BleManager, Device, Subscription } from 'react-native-ble-plx';
import { fromBase64, toBase64 } from './base64';
import {
  type DiscoveryHint,
  GATT_LEGACY,
  type GattProfile,
  gattForModel,
  identifyManufacturer,
  type ModelId,
  normalizeUuid,
  profile,
} from './models';
import type { BleTransport, Unsubscribe } from './transport';

export interface PlxOptions {
  writeMode?: 'auto' | 'withResponse' | 'withoutResponse';
  connectionTimeoutMs?: number;
  /** No CCCD completion Promise in ble-plx. Protocol initialization still confirms readiness. */
  notificationGraceMs?: number;
}
/** GATT adapter only. The host native layer owns OS pairing before protocol initialization. */
export class PlxTransport implements BleTransport {
  readonly model: ModelId;
  private readonly gatt: GattProfile;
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
  constructor(
    private readonly manager: BleManager,
    readonly deviceId: string,
    model: ModelId,
    private readonly options: PlxOptions = {},
  ) {
    this.options = { ...options };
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
      const write = chars.find((c) => normalizeUuid(c.uuid) === this.gatt.write);
      const notify = chars.find((c) => normalizeUuid(c.uuid) === this.gatt.notify);
      if (
        !write ||
        !notify ||
        (this.model === 'OLD_DOUBLE' ? !notify.isIndicatable : !notify.isNotifiable)
      ) {
        throw new Error('Required model GATT characteristics unavailable');
      }
      const mode = this.options.writeMode ?? 'auto';
      this.mode =
        mode === 'auto'
          ? write.isWritableWithResponse
            ? 'withResponse'
            : 'withoutResponse'
          : mode;
      if (
        (this.mode === 'withResponse' && !write.isWritableWithResponse) ||
        (this.mode === 'withoutResponse' && !write.isWritableWithoutResponse)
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
      this.model === 'OLD_DOUBLE' ? 'indication' : 'notification',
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
  async read(service: string, characteristic: string): Promise<Uint8Array> {
    const generation = this.generation;
    const device = this.check(generation);
    const result = await device.readCharacteristicForService(service, characteristic);
    this.check(generation);
    if (result.value == null) {
      throw new Error('Empty characteristic value');
    }
    return fromBase64(result.value);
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
export function identifyAdvertisement(
  manufacturerData: string | null,
  serviceUUIDs: string[] | null,
): DiscoveryHint | undefined {
  if (manufacturerData) {
    const bytes = fromBase64(manufacturerData);
    if (bytes.length >= 2 && bytes[0] === 255 && bytes[1] === 255) {
      const hint = identifyManufacturer(bytes.subarray(2));
      if (hint) {
        return hint;
      }
    }
  }
  if (serviceUUIDs?.some((uuid) => normalizeUuid(uuid) === GATT_LEGACY.service)) {
    return { model: 'OLD_DOUBLE', source: 'legacy-service', confirmed: false };
  }
  // FFF0 alone is intentionally insufficient: HappyGo uses exactly the same service.
  return undefined;
}
/** Shared BLE manager supports one scan at a time; host arbitrates HappyGo/TIMEMORE scanning. */
export function scanBlackMirror(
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
        const hint = identifyAdvertisement(device.manufacturerData, device.serviceUUIDs);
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
