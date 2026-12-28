import { describe, expect, it } from 'vitest';
import {
  CHAIN_ID,
  OWNER_FEE_BPS,
  TEMPLATE_CONFIG_HASH,
  TEMPLATE_CONFIG_ID,
  deriveOwnConfig,
  launch,
  parseAmount,
  parseSlippageBps,
  templateSafety,
  validateLaunchInputs,
  wrappedNative,
  type AmmoraV4ConfigSnapshot,
} from './ammora';

// Fixture mirrors the live V4 template Config #10 read from GIWA Sepolia
// (registry 0x6d043014972b87406C4757a5f2d655A24e0b0aF9) on 8 Dec 2026.
function snapshot(
  overrides: Partial<AmmoraV4ConfigSnapshot> = {},
): AmmoraV4ConfigSnapshot {
  return {
    configId: TEMPLATE_CONFIG_ID,
    configHash: TEMPLATE_CONFIG_HASH as `0x${string}`,
    enabled: true,
    feePolicy: launch.feePolicy,
    feePolicyVersion: '0x0000000000000000000000000000000000000000000000000000000000000000',
    asOfBlock: 43386408n,
    identity: {
      owner: '0x13cD27a6E337097dB858C9C4FA472FbAd2F2c637',
      feeClaimer: '0x13cD27a6E337097dB858C9C4FA472FbAd2F2c637',
      createdAtBlock: 0n,
    },
    segments: [
      {
        lowerSqrtPrice: 18446744073709551616n,
        upperSqrtPrice: 36893488147419103232n,
        liquidity: 18446744073709551616000000000000000n,
      },
    ],
    config: {
      quoteToken: wrappedNative,
      partnerRecipient: '0x13cD27a6E337097dB858C9C4FA472FbAd2F2c637',
      poolCreationFee: 0n,
      totalSupply: 2000000000000000n,
      tokenDecimals: 9,
      startSqrtPrice: 18446744073709551616n,
      cliffFeeBps: 125,
      creatorShareOfNonProtocolBps: 8000,
      feeNumberOfPeriods: 0,
      feePeriodFrequency: 0,
      feeReductionFactorBps: 0,
      feeSchedulerMode: 0,
      rateLimiterEnabled: false,
      rateLimiterFeeIncrementBps: 0,
      rateLimiterDuration: 0,
      rateLimiterReferenceAmount: 0n,
      dynamicFeeEnabled: false,
      maxVolatilityAccumulator: 0,
      variableFeeControl: 0,
      dynamicFeeBinStepBps: 0,
      dynamicFeeFilterPeriod: 0,
      dynamicFeeDecayPeriod: 0,
      dynamicFeeReductionFactorBps: 0,
      dynamicFeeBinStepQ64: 0n,
      collectFeeMode: 0,
      enableFirstSwapWithMinFee: false,
      migrationQuoteThreshold: 500000000000000n,
      migrationBaseThreshold: 0n,
      leftoverReceiver: '0x0000000000000000000000000000000000000000',
      migrationQuoteFeeBps: 0,
      creatorMigrationFeeShareBps: 0,
      postMigrationFeeBps: 100,
      postMigrationCompoundingFeeBps: 0,
      postMigrationCollectFeeMode: 0,
      migrationMode: 0,
      postMigrationSqrtMinPrice: 18446744073709551616n,
      postMigrationSqrtMaxPrice: 73786976294838206464n,
      postMigrationLiquidity: 3689348814741910323200000000000000n,
      liquidityDistribution: {
        partner: '0x0000000000000000000000000000000000000000',
        partnerUnlockedBps: 0,
        partnerPermanentLockedBps: 0,
        creatorPermanentLockedBps: 1000,
        partnerVesting: {
          allocationBps: 0,
          bpsPerPeriod: 0,
          numberOfPeriods: 0,
          periodFrequency: 0,
          cliffDuration: 0,
        },
        creatorVesting: {
          allocationBps: 0,
          bpsPerPeriod: 0,
          numberOfPeriods: 0,
          periodFrequency: 0,
          cliffDuration: 0,
        },
      },
      lockedBaseVesting: {
        cliffUnlockAmount: 0n,
        amountPerPeriod: 0n,
        numberOfPeriods: 0,
        frequency: 0n,
        cliffDuration: 0n,
      },
      postMigrationFeeNumberOfPeriods: 0,
      postMigrationFeePeriodFrequency: 0,
      postMigrationFeeReductionFactorBps: 0,
      postMigrationFeeSchedulerMode: 0,
      activationDelay: 0,
      activationType: 0,
    },
    ...overrides,
  } as AmmoraV4ConfigSnapshot;
}

describe('Ammora deployment', () => {
  it('pins GIWA Sepolia and protocol v4', () => {
    expect(CHAIN_ID).toBe(91342);
    expect(launch.protocolVersion).toBe(4);
    expect(launch.factory).toBe('0x35353a2Dab7426EcCAe6f5FB267702a542ab68fA');
    expect(launch.configRegistry).toBe('0x6d043014972b87406C4757a5f2d655A24e0b0aF9');
  });

  it('accepts the pinned V4 template config', () => {
    expect(templateSafety(snapshot())).toEqual([]);
  });

  it('blocks quarantined Config 6', () => {
    expect(templateSafety(snapshot({ configId: 6n }))).toContain('quarantined Config 6');
  });

  it('blocks a changed template hash', () => {
    const bad = snapshot({
      configHash: '0x1111111111111111111111111111111111111111111111111111111111111111',
    });
    expect(templateSafety(bad)).toContain('template hash changed');
  });

  it('blocks nonzero base migration threshold', () => {
    const bad = snapshot();
    (bad.config as { migrationBaseThreshold: bigint }).migrationBaseThreshold = 1n;
    expect(templateSafety(bad)).toContain('migrationBaseThreshold must be 0');
  });

  it('derives own config with wallet as fee/LP/leftover recipient', () => {
    const owner = '0x4b5b9477544486c4e875f0bf9c9945b9b717d7be' as const;
    const config = deriveOwnConfig(snapshot(), owner);
    expect(config.partnerRecipient).toBe(owner);
    expect(config.leftoverReceiver).toBe(owner);
    expect(config.liquidityDistribution.partner).toBe(owner);
    expect(OWNER_FEE_BPS).toBe(150);
    expect(config.cliffFeeBps).toBe(150);
    // Other economics inherited unchanged from the template.
    expect(config.totalSupply).toBe(2000000000000000n);
    expect(config.migrationQuoteThreshold).toBe(500000000000000n);
    expect(config.migrationBaseThreshold).toBe(0n);
    expect(config.poolCreationFee).toBe(0n);
  });
});

describe('parseSlippageBps (audit 19 Dec 2026)', () => {
  it('accepts integer bps in range', () => {
    expect(parseSlippageBps('0')).toBe(0);
    expect(parseSlippageBps('100')).toBe(100);
    expect(parseSlippageBps('5000')).toBe(5_000);
  });
  it('rejects NaN, negative, fractional and over-100% slippage', () => {
    for (const bad of ['abc', '', '-1', '1.5', '5001', '10000', 'Infinity']) {
      expect(() => parseSlippageBps(bad)).toThrow();
    }
  });
});

describe('parseAmount (audit 21 Dec 2026)', () => {
  it('scales at token decimals', () => {
    expect(parseAmount('0.001', 18)).toBe(1000000000000000n);
    expect(parseAmount('1.5', 9)).toBe(1500000000n);
    expect(parseAmount(' .5 ', 18)).toBe(500000000000000000n);
  });
  it('rejects zero, negative, exponent and silent truncation', () => {
    for (const bad of ['0', '0.0', '-1', '1e3', '', 'abc', '1,000']) {
      expect(() => parseAmount(bad, 18)).toThrow();
    }
    // parseUnits would truncate these to 0 / exactly 1 at 9 decimals.
    expect(() => parseAmount('0.0000000001', 9)).toThrow();
    expect(() => parseAmount('1.0000000001', 9)).toThrow();
  });
});

describe('audit 28 Dec 2026 hardening', () => {
  it('rejects scientific/hex slippage and implausible amounts', () => {
    for (const bad of ['1e3', '0x10', '+100', '10.0']) {
      expect(() => parseSlippageBps(bad)).toThrow();
    }
    expect(() => parseAmount('9'.repeat(81), 18)).toThrow();
  });
  it('validates launch inputs', () => {
    expect(
      validateLaunchInputs({ name: ' Oracle ', symbol: 'orc', metadataURI: 'ipfs://abc', creatorMetadataURI: '' }),
    ).toEqual({ name: 'Oracle', symbol: 'ORC', metadataURI: 'ipfs://abc', creatorMetadataURI: '' });
    expect(() => validateLaunchInputs({ name: 'a\nb', symbol: 'ORC', metadataURI: '', creatorMetadataURI: '' })).toThrow();
    expect(() => validateLaunchInputs({ name: 'A', symbol: 'ORC', metadataURI: 'https://x y', creatorMetadataURI: '' })).toThrow();
    expect(() => validateLaunchInputs({ name: 'A', symbol: 'ORC!', metadataURI: '', creatorMetadataURI: '' })).toThrow();
  });
  it('blocks a template with a foreign fee policy', () => {
    const bad = snapshot();
    (bad as { feePolicy: string }).feePolicy = '0x0000000000000000000000000000000000000001';
    expect(templateSafety(bad)).toContain('fee policy is not the pinned deployment policy');
  });
});
