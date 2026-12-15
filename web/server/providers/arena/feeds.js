const oracle = 'https://news.polymarket.com';
const cisa =
  'https://www.cisa.gov/known-exploited-vulnerabilities-catalog?search=';

export function ordered(items) {
  return [
    ...new Map(
      items
        .filter(
          (row) => row.id && row.title && Number.isFinite(Date.parse(row.date)),
        )
        .map((row) => [row.id, row]),
    ).values(),
  ].sort(
    (a, b) =>
      Date.parse(b.date) - Date.parse(a.date) || a.id.localeCompare(b.id),
  );
}

export const articles = {
  url: oracle + '/api/v1/archive?sort=new&limit=10',
  rows(posts) {
    const items = posts
      .filter((p) => p.id && p.slug)
      .map((p) => {
        const links = [];
        // Only an explicit market URL in publisher-supplied markup is evidence.
        for (const m of String(p.body_html || p.description || '').matchAll(
          /href=["'](https:\/\/(?:www\.)?polymarket\.com\/event\/[\w-]+(?:\/[\w-]+)?)(?:[?#][^"']*)?["']/gi,
        ))
          links.push(m[1]);
        return {
          id: String(p.id),
          title: p.title,
          date: p.post_date,
          url: oracle + '/p/' + encodeURIComponent(p.slug),
          source: 'The Oracle by Polymarket',
          type: 'Editorial article',
          links,
        };
      });
    const valid = ordered(items);
    if (posts.length && !valid.length) throw new Error('Unrecognized articles');
    return { items: valid.slice(0, 10) };
  },
};
export const advisories = {
  url: 'https://raw.githubusercontent.com/cisagov/kev-data/develop/known_exploited_vulnerabilities.json',
  rows(catalog) {
    const items = ordered(
      catalog.vulnerabilities.map((r) => ({
        id: r.cveID,
        title: r.vulnerabilityName,
        date: r.dateAdded,
        source: 'CISA KEV',
        severity: 'Unknown',
        product: [r.vendorProject, r.product].filter(Boolean).join(' · '),
        remediation: r.requiredAction,
        reference: r.notes?.match(/https:\/\/[^\s;]+/)?.[0] || null,
        publishedAt: null,
        dateLabel: 'Catalog addition',
        url: cisa + encodeURIComponent(r.cveID),
      })),
    );
    if (catalog.vulnerabilities.length && !items.length)
      throw new Error('Unrecognized catalog');
    return { items };
  },
};
export const github = {
  url: 'https://api.github.com/advisories?per_page=50&type=reviewed&sort=published&direction=desc',
  rows(rows) {
    return {
      items: ordered(
        rows.map((r) => ({
          id: r.ghsa_id,
          title: r.summary,
          date: r.published_at,
          source: 'GitHub Advisory Database',
          publishedAt: r.published_at,
          observedAt: r.updated_at,
          dateLabel: 'Published',
          severity: r.severity || 'Unknown',
          product: r.vulnerabilities
            ?.map((v) => v.package?.name)
            .filter(Boolean)
            .join(', '),
          reference: r.references?.find((s) =>
            /^https:\/\/github\.com\/[^/]+\/[^/]+\/security\/advisories\//.test(
              s,
            ),
          ),
          url: 'https://github.com/advisories/' + encodeURIComponent(r.ghsa_id),
        })),
      ),
    };
  },
};

// Published repository advisories are maintained by the Electron project.
export const electron = {
  url: 'https://api.github.com/repos/electron/electron/security-advisories?state=published&per_page=50',
  rows(rows) {
    const items = github.rows(rows).items.map((item) => {
      const permalink =
        'https://github.com/electron/electron/security/advisories/' +
        encodeURIComponent(item.id);
      return {
        ...item,
        product: item.product || 'Electron',
        source: 'Electron security advisories',
        url: permalink,
        reference: permalink,
      };
    });
    return { items };
  },
};
