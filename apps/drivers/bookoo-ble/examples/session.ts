import { type BleTransport, BookooDriver, type DriverEvent, type ModelId } from '../src';

/**
 * Supply a native transport whose open() resolves only after GATT notifications are ready.
 * Ultra initialization verifies firmware via command 0x0A/response 0x0C; Mini waits for
 * the first valid 0x0B measurement frame as protocol evidence.
 */
export async function connectBookooScale(
  transport: BleTransport,
  model: ModelId = 'BOOKOO_THEMIS_ULTRA',
  onEvent?: (event: DriverEvent) => void,
): Promise<{ driver: BookooDriver; close: () => Promise<void> }> {
  const driver = new BookooDriver(transport, model);
  const unsubscribe = driver.onEvent((event) => {
    onEvent?.(event);
    if (event.type === 'measurement') {
      console.log(event.sample.weightGrams, event.sample.flowGramsPerSecond);
    }
    if (event.type === 'error') {
      console.error(event.error);
    }
  });
  try {
    await driver.connect();
    await driver.initialize({
      onIdentified: () => {
        console.log(`Identified ${model}`);
      },
    });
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
// e.g. a timer action: await session.driver.tareAndStartTimer();
// e.g. stopping the timer: await session.driver.pauseTimer();
// Ultra only: await session.driver.getFirmwareVersion(); await session.driver.setPowderWeight(18.2);
// On screen/session cleanup: await session.dispose();
