// Host React Native app example. Permissions and PoweredOn must be established first.

import type { BleManager } from 'react-native-ble-plx';
import { type DriverEvent, HappyGoDriver, type ModelId } from '../src';
import { PlxTransport } from '../src/ble-plx';

export async function createHappyGoSession(
  manager: BleManager,
  deviceId: string,
  model: ModelId,
  onEvent: (event: DriverEvent) => void,
) {
  const driver = new HappyGoDriver(new PlxTransport(manager, deviceId), model);
  const unsubscribe = driver.onEvent(onEvent);
  try {
    await driver.connect();
    await driver.initialize();
    return {
      driver,
      dispose: async () => {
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
// e.g. a user action: await session.driver.setTemperature(60, 'celsius');
// e.g. PCM user start action: await session.driver.setWork(true, 'hotExtraction');
// On screen/session cleanup: await session.dispose();
