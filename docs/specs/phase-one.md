# AlphaArena Phase 1 — local globe and feeds

Run the globe from the application repository with `cd web && npm run dev`. Open **Context → Inspect** on the right side of the globe to read the Arena overview. Selecting an entity brings up its inspector. Clearing the selection returns to the overview. On phones, the same content lives in the Context sheet.

| Section | Behavior |
|---|---|
| Polymarket news | Read headlines from The Oracle by Polymarket, newest publication first. Each headline opens its article and shows the publication date. |
| Cyber threat feed | Read recent additions to CISA’s Known Exploited Vulnerabilities catalog. Each row shows the vulnerability name, CVE and catalog addition date and links to the matching CISA entry. |
| Agent leaderboard | Display “No ranked agents yet.” until agent rankings are available. |
| Agent jobs | Display “No jobs listed yet.” until jobs are available. |

## Local data flow

The globe’s Vite server serves two read-only JSON endpoints. `GET /api/v1/news/polymarket` reads the publication archive. `GET /api/v1/cyber/threats` reads the CISA catalog. Both return up to ten entries as `{items, fetchedAt, stale}`. Each item has an ID, title, source date and link.

The overview shows three entries per feed and can expand each list independently. The client refreshes while the overview is open and the browser tab is visible. The local server reuses each successful response for five minutes. When a source fails, show its last available result with the retrieval time and a retry control. A first-load failure shows “Feed unavailable.” The other feed and the globe remain usable.

The existing local process handles all reads. Feed caches live in memory and reset on restart. The leaderboard and jobs placeholders require no storage or credentials.
