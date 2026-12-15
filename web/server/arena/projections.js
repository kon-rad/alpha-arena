import { feeds } from '../providers/arena.js';
import { createStreamStore } from './streams/streamStore.js';

/**
 * Compatibility bridge over `arena_streams` (`createStreamStore`) preserving
 * the original `projections()` contract used by `api.js` and `arena.js`.
 */
export function projections(url = process.env.DATABASE_URL, options = {}) {
  const store = createStreamStore({ url, ...options });
  const feedIds = [...feeds.keys()];

  return {
    store,
    prepare: () => store.prepare(),
    async write(source, result) {
      await store.writeSnapshot(source, result);
    },
    async failed(source, reason = 'Feed unavailable') {
      await store.recordFailure(source, reason);
    },
    async read(source, snapshotKey = 'default') {
      const snapshot = await store.readSnapshot(source, snapshotKey);
      if (!snapshot) throw new Error('Feed unavailable');
      return snapshot;
    },
    async record(source, id) {
      return store.readEntity(source, id);
    },
    async health() {
      return store.health({ streamIds: feedIds });
    },
    allHealth: () => store.health(),
    queryEntities: (params) => store.queryEntities(params),
    queryHistory: (params) => store.queryHistory(params),
    storageStats: () => store.storageStats(),
    ready: () => store.ready(),
    close: () => store.close(),
  };
}
