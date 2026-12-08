import { describe, expect, it } from 'vitest';
import { CHAIN_ID, configSafety, launch, wrappedNative } from './ammora';
import type { ALCConfigCatalogEntry } from './ammora';

function entry(overrides: Partial<ALCConfigCatalogEntry> = {}): ALCConfigCatalogEntry {
  return {
    configId: 10n,
    enabled: true,
    configHash: '0x1111111111111111111111111111111111111111111111111111111111111111',
    identity: null,
    curve: [],
    config: {
      quoteToken: wrappedNative,
      partnerRecipient: '0x1111111111111111111111111111111111111111',
      poolCreationFee: 0n,
      totalSupply: 1_000_000n,
      tokenDecimals: 18,
      migrationQuoteThreshold: 1_000_000_000_000_000n,
      migrationBaseThreshold: 0n,
    },
    ...overrides,
  } as ALCConfigCatalogEntry;
}

describe('Ammora deployment', () => {
  it('pins GIWA Sepolia and protocol v4', () => {
    expect(CHAIN_ID).toBe(91342);
    expect(launch.protocolVersion).toBe(4);
    expect(launch.factory).toBe('0x35353a2Dab7426EcCAe6f5FB267702a542ab68fA');
  });

  it('accepts a graduation-safe WETH config', () => {
    expect(configSafety(entry())).toEqual([]);
  });

  it('blocks quarantined Config 6', () => {
    expect(configSafety(entry({ configId: 6n }))).toContain('quarantined Config 6');
  });

  it('blocks nonzero base migration threshold', () => {
    const bad = entry();
    (bad.config as { migrationBaseThreshold: bigint }).migrationBaseThreshold = 1n;
    expect(configSafety(bad)).toContain('migrationBaseThreshold must be 0');
  });
});
