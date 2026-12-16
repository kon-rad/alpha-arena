const pairs = { XXBTZUSD: 'BTC', XETHZUSD: 'ETH', SOLUSD: 'SOL' };
const quoteFormat = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 2,
});

function positive(value) {
  return (
    (typeof value === 'number' || typeof value === 'string') &&
    Number.isFinite(Number(value)) &&
    Number(value) > 0
  );
}

const crypto = {
  url: 'https://api.kraken.com/0/public/Ticker?pair=XBTUSD,ETHUSD,SOLUSD',
  rows(data) {
    if (!data.result || data.error?.length) throw Error('Kraken unavailable');
    const items = [];
    for (const [code, symbol] of Object.entries(pairs)) {
      const record = data.result[code];
      const price = record?.c?.[0];
      if (!positive(price)) continue;
      const change = positive(record.o) ? (price / record.o - 1) * 100 : null;
      items.push({
        id: symbol,
        label: symbol + '/USD',
        value: quoteFormat.format(price),
        change,
        source: 'Kraken',
        url:
          'https://www.kraken.com/prices/' +
          { BTC: 'bitcoin', ETH: 'ethereum', SOL: 'solana' }[symbol],
      });
    }
    if (!items.length) throw Error('No valid Kraken quotes');
    return { items };
  },
};

const ai = {
  url: 'https://hn.algolia.com/api/v1/search_by_date?tags=story&query=artificial%20intelligence&hitsPerPage=12',
  rows(data) {
    if (!Array.isArray(data.hits)) throw Error('Headline feed unavailable');
    return {
      items: data.hits
        .filter(
          (hit) =>
            /^\d+$/.test(hit.objectID) &&
            typeof hit.title === 'string' &&
            hit.title.trim() &&
            Number.isFinite(Date.parse(hit.created_at)),
        )
        .map((hit) => ({
          id: hit.objectID,
          label: hit.title.trim(),
          source: 'Hacker News',
          date: hit.created_at,
          url: 'https://news.ycombinator.com/item?id=' + hit.objectID,
        })),
    };
  },
};

const fx = {
  url: 'https://api.frankfurter.dev/v1/latest?base=EUR&symbols=USD,GBP,JPY,CHF',
  rows(data) {
    if (data.base !== 'EUR' || !/^\d{4}-\d{2}-\d{2}$/.test(data.date))
      throw Error('Invalid FX data');
    const items = ['USD', 'GBP', 'JPY', 'CHF']
      .filter((code) => positive(data.rates?.[code]))
      .map((code) => ({
        id: code,
        label: 'EUR/' + code,
        value: Number(data.rates[code]).toFixed(4),
        source: 'Frankfurter',
        date: data.date,
        url: 'https://frankfurter.dev/',
      }));
    if (!items.length) throw Error('No valid FX rates');
    return { items };
  },
};
const stockSymbols = ['SPY', 'QQQ', 'NVDA', 'AAPL', 'MSFT', 'TSLA', 'PLTR'];
const stocks = {
  url:
    'https://query1.finance.yahoo.com/v8/finance/spark?symbols=' +
    stockSymbols.join(',') +
    '&range=1d&interval=1d',
  rows(data) {
    if (!data || typeof data !== 'object') throw Error('Stocks feed unavailable');
    const items = [];
    for (const symbol of stockSymbols) {
      const record = data[symbol];
      if (!record) continue;
      const closeArr = Array.isArray(record.close) ? record.close : [];
      const price =
        positive(record.fulldayPrice)
          ? Number(record.fulldayPrice)
          : positive(closeArr[closeArr.length - 1])
            ? Number(closeArr[closeArr.length - 1])
            : null;
      if (!positive(price)) continue;
      const change = Number.isFinite(Number(record.fulldayChangePercent))
        ? Number(record.fulldayChangePercent)
        : positive(record.chartPreviousClose)
          ? (price / Number(record.chartPreviousClose) - 1) * 100
          : null;
      items.push({
        id: symbol,
        label: symbol,
        value: quoteFormat.format(price),
        change,
        source: 'Yahoo Finance',
        url: 'https://finance.yahoo.com/quote/' + encodeURIComponent(symbol),
      });
    }
    if (!items.length) throw Error('No valid stock quotes');
    return { items };
  },
};

export const tickerSources = new Map([
  ['stocks', stocks],
  ['crypto', crypto],
  ['ai', ai],
  ['fx', fx],
]);
