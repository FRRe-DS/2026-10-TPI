import { isSimulatorEnabled } from './simulator.module';

describe('isSimulatorEnabled', () => {
  it('está apagado si no se define la variable', () => {
    expect(isSimulatorEnabled({})).toBe(false);
  });

  it('se enciende solo con M8_SIMULATOR_ENABLED=true', () => {
    expect(isSimulatorEnabled({ M8_SIMULATOR_ENABLED: 'true' })).toBe(true);
    expect(isSimulatorEnabled({ M8_SIMULATOR_ENABLED: ' TRUE ' })).toBe(true);
    expect(isSimulatorEnabled({ M8_SIMULATOR_ENABLED: '1' })).toBe(false);
    expect(isSimulatorEnabled({ M8_SIMULATOR_ENABLED: 'false' })).toBe(false);
  });

  it('nunca se enciende en producción', () => {
    expect(
      isSimulatorEnabled({ M8_SIMULATOR_ENABLED: 'true', NODE_ENV: 'production' }),
    ).toBe(false);
  });
});
