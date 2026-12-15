import { readFile } from 'node:fs/promises';

// The ledger publisher atomically replaces this trusted read model after verification.
export function scoreReader(file = process.env.ARENA_VERIFIED_SCORE_FILE) {
  let last;
  return async () => {
    if (file)
      try {
        const row = JSON.parse(await readFile(file, 'utf8'));
        if (
          !Number.isSafeInteger(row.usdMinor) ||
          !row.watermark ||
          !Number.isFinite(Date.parse(row.verifiedAt)) ||
          !['verified', 'stale'].includes(row.status) ||
          !Number.isSafeInteger(row.settledCount) ||
          row.settledCount < 0 ||
          (row.settledCount === 0 && row.usdMinor !== 0)
        )
          throw Error();
        last = {
          status: row.status,
          usdMinor: row.usdMinor,
          watermark: row.watermark,
          verifiedAt: row.verifiedAt,
          settledCount: row.settledCount,
        };
        return last;
      } catch {}
    return last
      ? { ...last, status: 'stale' }
      : {
          status: 'unavailable',
          usdMinor: null,
          verifiedAt: null,
          watermark: null,
          settledCount: null,
        };
  };
}
