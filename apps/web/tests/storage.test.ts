import { describe, expect, it } from 'vitest';
import {
  estimateR2StorageCost,
  formatStorageSize,
  formatUsdMonthly,
  R2_FREE_STORAGE_GB,
} from '../src/client/lib/format';

describe('Cloudflare R2 storage & cost estimator', () => {
  it('stays at $0 inside the 10 GB free tier', () => {
    const empty = estimateR2StorageCost(0);
    expect(empty.totalGb).toBe(0);
    expect(empty.billableGb).toBe(0);
    expect(empty.monthlyUsd).toBe(0);
    expect(empty.freeTierUsedPct).toBe(0);

    const exact = estimateR2StorageCost(R2_FREE_STORAGE_GB * 1_000_000_000);
    expect(exact.totalGb).toBe(10);
    expect(exact.billableGb).toBe(0);
    expect(exact.monthlyUsd).toBe(0);
    expect(exact.freeTierUsedPct).toBe(100);
  });

  it('bills $0.015/GB-month above the 10 GB free tier', () => {
    const est = estimateR2StorageCost(110 * 1_000_000_000);
    expect(est.totalGb).toBe(110);
    expect(est.billableGb).toBe(100);
    expect(est.monthlyUsd).toBeCloseTo(1.5, 6);
    expect(est.freeTierUsedPct).toBe(100);
  });

  it('formats decimal storage sizes and monthly USD cleanly in FR and EN', () => {
    expect(formatStorageSize(0, 'en')).toBe('0\u00A0MB');
    expect(formatStorageSize(0, 'fr')).toBe('0\u00A0Mo');
    expect(formatStorageSize(2_500_000_000, 'en')).toBe('2.5\u00A0GB');
    expect(formatStorageSize(2_500_000_000, 'fr')).toBe('2,5\u00A0Go');
    expect(formatUsdMonthly(1.5, 'en')).toBe('$1.50 / mo');
    expect(formatUsdMonthly(1.5, 'fr')).toContain('1,50');
    expect(formatUsdMonthly(1.5, 'fr')).toContain('/ mois');
  });
});
