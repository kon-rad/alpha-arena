import test from 'node:test';
import assert from 'node:assert/strict';
import {
  layerConfig,
  normalizeFeed,
  snapshot,
  eventStories,
} from './eventStories.js';
import postgres from 'postgres';
import { migrateAccounts } from '../../arena/migration/accountMigrations.js';
const config = {
  name: 'Cuba',
  query: 'Cuba',
  provider: 'news',
  cron: '*/15 * * * *',
  lat: 23,
  lon: -82,
};
const at = '2026-01-01T00:00:01.123Z';
const feed = {
  hits: [
    {
      created_at: at,
      title: 'News',
      url: 'https://example.org',
      objectID: '1',
    },
    { created_at: null },
  ],
};
const story = {
  name: 'Report',
  start: Date.parse(at) - 1000,
  end: Date.parse(at),
  ids: [],
};
test('UTC publication time is preserved and invalid records skipped', () => {
  const items = normalizeFeed(config, feed);
  assert.equal(items.length, 1);
  assert.equal(items[0].at, Date.parse(at));
  assert.equal(items[0].basis, 'published');
  assert.throws(() => layerConfig({ ...config, cron: '* * * * *' }));
  assert.throws(() => layerConfig({ ...config, lat: 91 }));
});
test('snapshot includes boundary, strips config and rejects unsafe media', () => {
  const layers = [{ ...config, items: normalizeFeed(config, feed) }];
  assert.equal(snapshot(story, layers).layers[0].query, undefined);
  assert.throws(() => snapshot({ ...story, end: story.end - 1 }, layers));
  assert.throws(() =>
    snapshot(
      {
        ...story,
        events: [
          { ...config, title: 'x', at: story.end, url: 'javascript:bad' },
        ],
      },
      [],
    ),
  );
});
test(
  'concurrent workers claim once, isolated owner and revocable snapshot',
  { skip: !process.env.FORGE_TEST_SOCKET },
  async () => {
    const sql = postgres({
      host: process.env.FORGE_TEST_SOCKET,
      port: 54837,
      database: 'postgres',
      onnotice() {},
    });
    try {
      await migrateAccounts(sql);
      let calls = 0;
      const db = eventStories(sql, async () => {
        calls++;
        return feed;
      });
      const id = await db.create('a', config);
      await Promise.all([db.tick(), db.tick()]);
      assert.equal(calls, 1);
      assert.equal((await db.list('b')).layers.length, 0);
      await assert.rejects(db.save('b', { ...story, ids: [id] }));
      const key = await db.save('a', { ...story, ids: [id] });
      await db.remove('a', 'layers', id);
      assert.equal((await db.view(key)).layers[0].items[0].at, story.end);
      await db.remove('b', 'stories', key);
      assert.ok(await db.view(key));
      await db.remove('a', 'stories', key);
      assert.equal(await db.view(key), null);
    } finally {
      await sql.end();
    }
  },
);
test('only public hashtag posts, with exact milliseconds and plain text', () => {
  const post = {
    created_at: at,
    content: '<p>One &amp; two</p>',
    url: 'https://mastodon.social/@example/1',
    id: '1',
    visibility: 'public',
  };
  const items = normalizeFeed({ ...config, provider: 'mastodon' }, [
    post,
    { ...post, visibility: 'private' },
  ]);
  assert.equal(items.length, 1);
  assert.equal(items[0].title, 'One & two');
  assert.equal(items[0].at, story.end);
});
test('correction moves a report to occurrence time while preserving original publication', () => {
  const items = normalizeFeed(config, feed);
  const corrected = snapshot(
    { ...story, corrections: [{ layer: 'abc', id: '1', at: story.start }] },
    [{ id: 'abc', name: 'News', items }],
  );
  assert.equal(corrected.layers[0].items[0].at, story.start);
  assert.equal(corrected.layers[0].items[0].publishedAt, story.end);
  assert.equal(items[0].at, story.end);
});
