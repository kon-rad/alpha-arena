import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readLegacyNominatimState } from './nominatimLegacyState.js';

test('legacy transfer preserves strongest pause and conservatively counts unfinished dispatches', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nominatim-transfer-'));
  try {
    const file = join(dir, 'state.json');
    writeFileSync(
      file,
      JSON.stringify({
        day: '2026-12-07',
        count: 7,
        pausedUntil: 100,
        nextStartAt: 200,
      }),
    );
    writeFileSync(file + '.pause.500.12.123', '');
    writeFileSync(file + '.dispatch.since-300.12.123', '');
    const state = readLegacyNominatimState(
      file,
      Date.parse('2026-12-08T00:00:00Z'),
    );
    assert.deepEqual(state, {
      day: '2026-12-08',
      count: 8,
      pausedUntil: 500,
      nextStartAt: 200,
      dispatchToken: 'legacy-transfer',
      dispatchSince: 300,
    });
    writeFileSync(file + '.pause.invalid.12', '');
    assert.throws(() => readLegacyNominatimState(file), /pause marker/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
