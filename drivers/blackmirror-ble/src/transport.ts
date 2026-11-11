import type { ModelId } from './models';
export type Unsubscribe = () => void;
/** One transport instance per connected device. Native transport owns GATT completion. */
export interface BleTransport {
  readonly model?: ModelId;
  open(): Promise<void>;
  close(): Promise<void>;
  write(data: Uint8Array): Promise<void>;
  /** Standard Device Information reads for legacy TES08 initialization. */
  read?(service: string, characteristic: string): Promise<Uint8Array>;
  subscribe(onData: (data: Uint8Array) => void, onError: (error: Error) => void): Unsubscribe;
}
