import { BlackMirrorDriver, type BleTransport, type LegacySensor, type ModelId } from '../src';

/** Supply a native transport whose open() completes OS pairing and notification readiness. */
export async function connectScale(
  transport: BleTransport,
  model: ModelId,
  legacySensor?: LegacySensor,
): Promise<{ driver: BlackMirrorDriver; close: () => Promise<void> }> {
  const driver = new BlackMirrorDriver(transport, model, { legacySensor });
  const unsubscribe = driver.onEvent((event) => {
    if (event.type === 'measurement') {
      console.log(event.sample);
    }
    if (event.type === 'error') {
      console.error(event.error);
    }
  });
  try {
    await driver.connect();
    await driver.initialize();
    return {
      driver,
      close: async () => {
        unsubscribe();
        await driver.disconnect();
      },
    };
  } catch (error) {
    unsubscribe();
    await driver.disconnect().catch(() => {});
    throw error;
  }
}
