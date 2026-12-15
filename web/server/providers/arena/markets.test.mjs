import test from 'node:test';
import assert from 'node:assert/strict';
import { market, marketRequest, tagRequest, weatherMarketRequest } from './markets.js';

test('market metadata retains upstream tags, dates, images and outcome identifiers', () => {
  const row = market({ conditionId: '0x' + 'ab'.repeat(32), question: 'Will it?', closed: false,
    image: 'https://polymarket-upload.s3.us-east-2.amazonaws.com/a.png', endDate: '2027-01-01T00:00:00Z',
    tags: [{ id: '5', label: 'Politics', slug: 'politics' }], outcomes: '["Yes","No"]',
    positionIds: '["123","456"]', clobTokenIds: '["789","987"]', outcomePrices: '["0","0.5"]' });
  assert.equal(row.image, 'https://polymarket-upload.s3.us-east-2.amazonaws.com/a.png');
  assert.equal(row.tags[0].label, 'Politics');
  assert.equal(row.endDate, '2027-01-01T00:00:00Z');
  assert.equal(row.outcomes[0].id, '123');
  assert.equal(row.outcomes[0].price, 0);
  assert.equal(market({conditionId: row.id, question: 'x', closed: false, image: 'https://attacker.example/x'}).image, null);
});

test('weather discovery filters events, paginates and retains only open markets', () => {
  const source = weatherMarketRequest(new URLSearchParams('category=hurricanes&page=2'));
  const url = new URL(source.url);
  assert.equal(url.pathname, '/events');
  assert.equal(url.searchParams.get('tag_slug'), 'hurricanes');
  assert.equal(url.searchParams.get('offset'), '25');
  const row = { conditionId: '0x' + 'ab'.repeat(32), question: 'Storm?', closed: false, outcomes: '["Yes","No"]', outcomePrices: '["0",null]' };
  const result = source.rows([{ slug: 'storm', title: 'Storm', markets: [row, { ...row, closed: true }] }]);
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].outcomes[0].price, 0);
  assert.equal(result.items[0].outcomes[1].price, null);
  assert.equal(result.more, false);
  assert.equal(weatherMarketRequest(new URLSearchParams('category=sports')), null);
  assert.equal(weatherMarketRequest(new URLSearchParams('page=0')), null);
});

test('market filters validate ranges and preserve upstream pagination', () => {
  const source = marketRequest(null, new URLSearchParams('tag=5&end_after=2027-01-01&end_before=2027-01-31&page=2'));
  const url = new URL(source.url);
  assert.equal(url.searchParams.get('tag_id'), '5');
  assert.equal(url.searchParams.get('offset'), '25');
  assert.equal(url.searchParams.get('end_date_max'), '2027-01-31T23:59:59.999Z');
  assert.equal(marketRequest(null, new URLSearchParams('q=test&tag=5')), null);
  assert.equal(marketRequest(null, new URLSearchParams('end_after=2027-02-30')), null);
  assert.equal(marketRequest(null, new URLSearchParams('end_after=2027-03-01&end_before=2027-02-01')), null);
  assert.deepEqual(tagRequest().rows([{id: 1, label: 'World'}, {id: 'bad', label: 'Bad'}]).items, [{id:'1', label:'World', slug:null}]);
});
