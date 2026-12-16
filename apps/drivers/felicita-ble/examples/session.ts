import {
  type BleTransport,
  DEFAULT_MODEL,
  FelicitaDriver,
  identifyAdvertisement,
  type ModelId,
} from '../src';

/** Discovery yields all compatible Felicita candidates; the host chooses which model to store. */
export function candidateModels(name: string | null | undefined): readonly ModelId[] {
  return identifyAdvertisement(name)?.models ?? [];
}

/** Supply a transport whose open() resolves when connection and notifications are ready. */
export async function connectFelicita(
  transport: BleTransport,
  model: ModelId = DEFAULT_MODEL,
): Promise<{ driver: FelicitaDriver; close: () => Promise<void> }> {
  const driver = new FelicitaDriver(transport, model);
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
// e.g. a user action: await session.driver.tare();
// e.g. a user action: await session.driver.toggleUnit();
// e.g. choose a candidate model: await connectFelicita(transport, 'FELICITA_INCLINE');
// On screen/session cleanup: await session.close();
