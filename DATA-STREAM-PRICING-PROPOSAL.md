# AlphaArena data access: proposed USDC pricing

Draft for product and pricing validation · 8 December 2026. Prices are estimates, not current offers or verified provider costs. Every amount below is USDC for **30 days**, per wallet, for interactive viewing in AlphaArena. `0` means free in the proposed catalog. The charge is for hosting, organization, visualization and access to the service; it does not imply ownership of public data. A quoted amount is a commercial hypothesis, not proof of permission to sell the underlying source.

## Sources inspected and scope

Verified repository paths: `AGENTS.md`, `app/AVATAR-MARKETPLACE-PLAN.md`, `app/web/DATA_SOURCES.md`, `app/web/README.md`, `app/web/src/app/constructCatalog.js`, `app/web/src/app/catalog.js`, `app/web/src/data/layerState.js`, `app/web/src/data/localOnlyLayers.js`, `app/web/src/data/osmOverlays.js`, `app/web/src/data/infrastructure.js`, `app/web/src/ui/layerPanel.js`, `app/web/src/ui/contextLists.js`, `app/web/src/library/catalog.js`, `app/web/src/library/manifest.js`, and all 96 manifests under `app/web/src/library/entries/`. The built-in inventory below covers all 41 registered IDs: 38 user-facing layers and three internal/scene layers. Each of the 96 current library manifests is listed separately; this is a snapshot, not a promise that every endpoint is live or commercially usable.

## Assumptions and edge cases

- This is **one prepaid 30-day entitlement**, not a calendar month and not auto-renewal. It starts on confirmed settlement; expiry is 30 × 24 hours later. A renewal extends the later of the existing expiry and settlement time. Price is per wallet, one interactive user, with no API, bulk export, sublicensing, redistribution, guaranteed coverage or SLA. Display existing source credits. Taxes and transaction/network fees are additional and shown before payment. USDC uses a named supported chain and token contract at checkout; 1 USDC is treated as approximately $1 for planning, not as a guaranteed exchange rate.
- A subscriber gets the listed cleared components of a pack during the entitlement. Feed freshness, geography, provider downtime and imaging vintage vary; a source being off, unavailable or forbidden must be shown before purchase. Do not advertise a blocked component as included; publish the exact enabled list and its revision with the receipt. Source access can change mid-term; offer a fair pro-rata credit or refund for a material reduction and preserve mandatory attributions.
- **Review** means a price to test after checking the exact upstream licence, API/product terms, coverage and access costs; it does not mean approved. **Hold** means exclude from commercial sale and paid packs until the stated issue is resolved. **Free** means suggested zero-priced access, not exemption from the source's terms. Dataset pricing is a fallback if sold separately; the commercial recommendation is to start with bundles, not individually gate every public layer. Paid overlays are non-exclusive and users may still obtain open data from its original provider.
- Today's marketplace supports licensed snapshot purchases, not recurring data packs. Pack entitlements, 30-day expiry and renewals, source-level rights, settlement reconciliation, service limits and refunds are proposals requiring implementation; nothing here authorizes a change to existing access or turns on billing. Current users should not unexpectedly lose previously free access: introduce paid packs prospectively after entitlement support and a published transition.
- Prices are unvalidated hypotheses. Source costs, chain fees, payment conversion, cache/tile bandwidth, forecasts of usage and support costs have not been measured. Before launch establish provider agreements and unit economics; preserve gross margin after source, delivery, settlement, tax and support costs. Credits and revenue-share for third-party creators require separate negotiated terms.

## Recommended 30-day packs

Every pack includes only the eligible built-in rows marked with that pack and the eligible Data Library rows marked with the same pack below. Free rows are available without a paid pack. Any `Hold` row is excluded until cleared, even if it has a proposed pack name and price. A library pack manifest (kind `pack`) is a source integration, not this new paid bundle.

| Monthly pack | Price (USDC) | What the buyer gets once sources are cleared |
|---|---:|---|
| Mobility | 19 | Aircraft, transport, road flow, GNSS and bike network layers; coverage varies. |
| Maritime | 15 | Vessel, seamark and shipwreck context plus the Norway nautical chart library entry; terrestrial AIS is not a promise of global satellite coverage. |
| Space | 12 | Satellite positions, launch schedules and applicable space imagery. |
| Risk & Weather | 19 | Weather, hazard, fire, disaster and news layers, with regional coverage and source delays. |
| Imagery | 12 | The listed satellite, historic, aerial and map imagery library entries and Street Level access where licensed; dated imagery is not live. |
| Infrastructure | 12 | Infrastructure, airspace and industrial-site overlays, including the listed infrastructure library entries. |
| Environment | 12 | Air quality, wildlife, terrain, water and environmental facility entries. |
| Cameras & Audio | 15 | Eligible camera locations, feeds and radio discovery; camera availability and feed permissions vary. |
| All Access | 69 | All eligible rows in the eight packs above for one wallet. Excludes every Hold row, local-only inputs, internal layers and any feature not listed. |

Packs are alternatives; All Access costs 47 USDC less than buying all eight packs separately. Buying overlapping packs does not stack charges for the same source through an automatic purchase: show overlaps before checkout. No assumed quantity discount, geographic SLA, streaming video archive, premium commercial API, or enterprise use is included. Operator BYO keys do not substitute for AlphaArena's required service rights. Keep basic public and emergency information in the free tier where feasible.

### Price anchors, not supplier quotes

- [MarineTraffic individual plans](https://www.marinetraffic.com/en/online-services/plans/individuals) list desktop Basic at $10/month and Essential at $100/month with different coverage and features. AlphaArena's Maritime pack is a positioning hypothesis, not equivalent satellite coverage.
- The [US Flightradar24 App Store listing](https://apps.apple.com/us/app/flightradar24-flight-tracker/id382233851?platform=vision) lists Silver at $2.99/month and Gold at $7.99/month. Its [plan terms](https://www.flightradar24.com/premium?status=login) distinguish personal and commercial plans, and its API is separate. These are consumer retail comparators, not a resale licence or wholesale price.
- [MapTiler Cloud Flex](https://www.maptiler.com/cloud/pricing/) is $30/month with usage limits and overages. This is a map-service infrastructure comparator, not a supplier quote or a cost per AlphaArena subscriber.
- [OpenSky's terms](https://opensky-network.org/about/terms-of-use) require written licensing for commercial entities and operational use. [OSM's licence](https://www.openstreetmap.org/copyright) has attribution and applicable share-alike obligations. [GBIF](https://www.gbif.org/publishing-data) includes CC BY-NC records, so a mixed-licence layer cannot be assumed commercially cleared.

## Built-in layer price card

The amount is the proposed separate 30-day service price, in USDC. Each listed pack would include eligible rows at its single pack price, not the sum of row prices. Source descriptions are indicative; see `DATA_SOURCES.md` for all upstreams and attribution. `Review` is a launch gate for each paid row and its exact source; `Hold` is excluded from offers until the issue is resolved.

| Category | Layer (catalog ID) | USDC / 30 days | Pack | Status / source note |
|---|---|---:|---|---|
| Mobility | Flights (`flights`) | 7 | Mobility | Hold — primary OpenSky needs commercial and operational licence; review any fallback and enrichment. |
| Mobility | Military flights (`military`) | 5 | Mobility | Review — adsb.lol and enrichment terms; incomplete coverage. |
| Mobility | Local receiver (`local-adsb`) | 0 | Free | Free — user's own receiver; no hosted feed promised. |
| Mobility | Road traffic (`traffic`) | 5 | Mobility | Review — TomTom and OSM; individual vehicles are simulated, not live tracks. |
| Mobility | Transit (`transit`) | 5 | Mobility | Review each operator; only licensed cities included. |
| Mobility | Rail (`rail`) | 5 | Mobility | Review each operator; no timetable-simulated live-position claim. |
| Mobility | Bikeshare (`bikeshare`) | 3 | Mobility | Review individual GBFS operator terms and availability. |
| Mobility | GNSS integrity (`gnss-integrity`) | 5 | Mobility | Review upstream terms; anomalies are not proof of interference. |
| Maritime | Live vessels (`ais-live-vessels`) | 7 | Maritime | Hold — AISStream commercial use and redistribution require clarification or a licensed replacement. |
| Maritime | Sea marks (`sea-marks`) | 2 | Maritime | Review tile-service terms and OSM attribution. |
| Maritime | Shipwrecks (`shipwrecks`) | 2 | Maritime | Review upstream reuse and coverage. |
| Space | Satellites (`satellites`) | 6 | Space | Review CelesTrak, UCS enrichment and reuse terms; positions are propagated estimates. |
| Space | Rocket launches (`rocket-launches`) | 3 | Space | Review Launch Library 2 terms, quota and cache requirements. |
| Space | Recent imagery (`recent-imagery`) | 4 | Space | Review NASA GIBS products and coverage; imagery has acquisition dates. |
| Risk & Weather | Wind (`wind`) | 3 | Risk & Weather | Review NOAA/ECMWF terms and attribution; forecast, not observation. |
| Risk & Weather | Radar (`weather-radar`) | 2 | Risk & Weather | Review NOAA; radar coverage is regional. |
| Risk & Weather | Satellite clouds (`weather-satellite`) | 2 | Risk & Weather | Review NOAA and upstream imagery terms; cadence varies. |
| Risk & Weather | Lightning density (`weather-lightning`) | 3 | Risk & Weather | Review NOAA's derived density product terms; no raw lightning strikes. |
| Risk & Weather | Cyclones (`weather-cyclones`) | 0 | Free | Free — NOAA/NHC/CPHC and JTWC; public-safety information, not a replacement for official warnings. |
| Risk & Weather | Earthquakes (`earthquakes`) | 0 | Free | Free — USGS public information; retain attribution. |
| Risk & Weather | Active fires (`local-firms`) | 3 | Risk & Weather | Review NASA FIRMS API terms, quotas and key. |
| Risk & Weather | Fire perimeters (`fire-perimeters`) | 3 | Risk & Weather | Review WFIGS/NIFC coverage and terms. |
| Risk & Weather | News (`news`) | 5 | Risk & Weather | Hold — verify GDELT and each optional provider's display, reuse, image and commercial terms. |
| Risk & Weather | S2 GhostMaps (`s2-ghostmaps`) | 3 | Risk & Weather | Hold — verify provider reuse rights and availability before commercial access. |
| Imagery | Street Level (`street-level`) | 5 | Imagery | Review each provider and image licence; Google imagery and map restrictions apply. |
| Infrastructure | Mapped ALPR locations (`alpr-cameras`) | 3 | Infrastructure | Review OSM terms; mapped locations only, no plate reads or video. |
| Infrastructure | Mapped installations (`military-installations`) | 3 | Infrastructure | Review OSM, optional search provider and location coverage; not verified intelligence. |
| Infrastructure | Restricted airspace (`drone-airspace`) | 2 | Infrastructure | Review FAA source; informational, not flight planning. |
| Infrastructure | Datacenters (`local-datacenters`) | 2 | Infrastructure | Review snapshot licences and age. |
| Infrastructure | Dams (`local-dams`) | 2 | Infrastructure | Review snapshot licences and age. |
| Infrastructure | Submarine cables (`telegeography-submarine-cables`) | 4 | Infrastructure | Hold — bundled TeleGeography data is CC BY-NC-SA; remove or license commercially. |
| Environment | Air quality (`air-quality`) | 4 | Environment | Review OpenAQ data-publisher, API and model terms; station coverage varies. |
| Environment | Wildlife (`wildlife-sightings`) | 4 | Environment | Hold — verify each observation/photo licence, sensitive-location policy and commercial rights. |
| Environment | Ski pistes (`ski-pistes`) | 2 | Environment | Review OSM and tile-service terms. |
| Cameras & Audio | Cameras (`cctv`) | 6 | Cameras & Audio | Review individually; exclude opt-in, restricted or uncertain feeds until authorized. |
| Cameras & Audio | Radio (`radio`) | 3 | Cameras & Audio | Hold — confirm catalog and broadcaster streaming/retransmission rights. |
| Utilities | Directions (`directions`) | 0 | Free | Free — review public OSRM service usage policy and OSM obligations before production scaling. |
| Utilities | OSM Places (`osm-places`) | 0 | Free | Free — requires operator-configured Overpass; OSM terms and capacity apply. |

### Internal and scene-only catalog entries

`military-awareness` is a derived internal layer, and `bhote-koshi-2026` and `bhote-koshi-locator` are scene-only layers. Suggested standalone price: **0 USDC** each; no separate pack or independent data entitlement. They remain subject to the licences and accessibility of their contributing sources. Do not charge again for the same underlying data.

## Data Library: price every current entry

All prices are conditional separate 30-day service access; they are **not** a price for ownership of the underlying imagery or data. The 96 entries below are grouped by the proposed pack, then named exactly as the current manifest identifies them. `Review` requires rights and endpoint checks before inclusion. `Hold` is excluded from paid access and bundles pending clearance. An entry being marked `Review` is not legal approval. Entries marked as opt-in in their manifests remain unavailable until an operator enables them after review. Regional tiles and dated imagery are snapshots, not live streams; a stream pack includes the library entries as supporting layers, not as promised real-time feeds.

### Imagery

| Library entry and manifest ID | USDC / 30 days | Status |
|---|---:|---|
| Alaska Statewide Imagery (2023) (`ak-statewide-imagery`) | 2 | Review |
| Arizona Statewide Imagery (2017) (`az-statewide-imagery`) | 2 | Review; operator opt-in |
| Arkansas Statewide Imagery (2023) (`ar-statewide-imagery`) | 2 | Review |
| Bismarck–Mandan, North Dakota Aerial Photography (`bismarck-mandan-nd`) | 1 | Review; operator opt-in |
| Connecticut Statewide Imagery (2019) (`ct-statewide-imagery`) | 2 | Review; operator opt-in |
| Dakota County, Minnesota Air Photo (`dakota-county-mn`) | 1 | Review; operator opt-in |
| Delaware Statewide Imagery (2024) (`de-statewide-imagery`) | 2 | Hold — Source attribution says express consent required |
| Digitale Orthophotos NRW (DOP 10 cm) (`nrw-dop`) | 3 | Review |
| Digitales Orthophoto Bayern (DOP 40 cm, open) (`bayern-dop40`) | 3 | Review |
| District of Columbia Statewide Imagery (2025) (`dc-statewide-imagery`) | 2 | Review |
| Earth at night (NASA Black Marble 2016) (`nasa-black-marble`) | 3 | Review |
| Eesti ortofoto (Maa-amet) (`ee-maa-amet-ortofoto`) | 3 | Review |
| France aerial photos (IGN) (`ign-orthophotos-france`) | 3 | Review |
| Grand Forks, North Dakota Aerial Photography (`grand-forks-nd`) | 1 | Review; operator opt-in |
| Idaho Statewide Imagery (2023) (`id-statewide-imagery`) | 2 | Review |
| Illinois Statewide Imagery (`il-statewide-imagery`) | 2 | Review; operator opt-in |
| Indiana Statewide Imagery (2016) (`in-statewide-imagery`) | 2 | Review |
| Iowa Statewide Imagery (2023) (`ia-statewide-imagery`) | 2 | Review; operator opt-in |
| Japan aerial photos (GSI) (`gsi-japan-photo`) | 3 | Review |
| Japan standard map (GSI) (`gsi-japan-map`) | 3 | Review |
| Kansas Statewide Imagery (2021) (`ks-statewide-imagery`) | 2 | Review; operator opt-in |
| Kentucky Statewide Imagery (`ky-statewide-imagery`) | 2 | Review |
| Lake County, Indiana Aerial Imagery (`lake-county-in`) | 1 | Review; operator opt-in |
| Lawrence, Kansas Aerial Photos (`lawrence-ks`) | 1 | Review; operator opt-in |
| Lee County, Florida Aerial Imagery (`lee-county-fl`) | 1 | Review; operator opt-in |
| Loudoun County, Virginia Imagery (`loudoun-county-va`) | 1 | Review; operator opt-in |
| Louisville / LOJIC, Kentucky Imagery (`louisville-lojic-ky`) | 1 | Review; operator opt-in |
| Maine Statewide Imagery (`me-statewide-imagery`) | 2 | Review; operator opt-in |
| MARIS Imagery, Mississippi (`maris-ms`) | 1 | Review; operator opt-in |
| Maryland Statewide Imagery (`md-statewide-imagery`) | 2 | Review; operator opt-in |
| Massachusetts Statewide Imagery (`ma-statewide-imagery`) | 2 | Review; operator opt-in |
| Michigan Statewide Imagery (2024) (`mi-statewide-imagery`) | 2 | Review; operator opt-in |
| Mississippi Statewide Imagery (`ms-statewide-imagery`) | 2 | Review; operator opt-in |
| Montana Statewide Imagery (2023) (`mt-statewide-imagery`) | 2 | Review |
| Mountain Village, Colorado Orthoimagery (`mountain-village-co`) | 1 | Review; operator opt-in |
| NAIP — National Agriculture Imagery Program (`naip`) | 3 | Review |
| New Hampshire Statewide Imagery (2022) (`nh-statewide-imagery`) | 2 | Review; operator opt-in |
| New Jersey Statewide Imagery (2015) (`nj-statewide-imagery`) | 2 | Review; operator opt-in |
| New Orleans Regional Planning Commission Imagery (`new-orleans-rpc-la`) | 1 | Review; operator opt-in |
| New York Statewide Imagery (2019) (`ny-statewide-imagery`) | 2 | Review |
| North Carolina Statewide Imagery (2023) (`nc-statewide-imagery`) | 2 | Review |
| North Central Texas (NCTCOG) Ortho (`nctcog-tx`) | 1 | Review; operator opt-in |
| North Dakota Statewide Imagery (2013) (`nd-statewide-imagery`) | 2 | Review; operator opt-in |
| Northwest Arkansas (Benton & Washington County) Imagery (`nwa-benton-washington-ar`) | 1 | Review; operator opt-in |
| Norway topographic map (Kartverket) (`kartverket-topo`) | 3 | Review |
| Norway topographic map, greyscale (Kartverket) (`kartverket-topo-grey`) | 3 | Review |
| Norway topographic raster map (Kartverket) (`kartverket-toporaster`) | 3 | Review |
| NSW Imagery (Six Maps) (`nsw-imagery`) | 3 | Review |
| Oakland County, Michigan Ortho Imagery (`oakland-county-mi`) | 1 | Review; operator opt-in |
| Ohio Statewide Imagery (`oh-statewide-imagery`) | 2 | Review |
| Oregon Statewide Imagery (2000) (`or-statewide-imagery`) | 2 | Review |
| Orthophotos de Wallonie (`wallonie-ortho`) | 3 | Review |
| Ortofotomapa Polski (GUGiK) (`pl-ortofotomapa`) | 3 | Review |
| Ortofotos de Portugal Continental (DGT) (`pt-dgt-ortos`) | 3 | Review |
| Pennsylvania Statewide Imagery (`pa-statewide-imagery`) | 2 | Review |
| PNOA Máxima Actualidad (`pnoa-ma`) | 3 | Review |
| Portland Metro (RLIS), Oregon Aerial Photos (`portland-metro-or`) | 1 | Review; operator opt-in |
| Rhode Island Statewide Imagery (2019) (`ri-statewide-imagery`) | 2 | Review; operator opt-in |
| Switzerland aerial photos (SWISSIMAGE 10 cm) (`swisstopo-swissimage`) | 3 | Review |
| Texas Statewide Imagery (2022) (`tx-statewide-imagery`) | 2 | Review |
| TopPlusOpen basemap (BKG) (`bkg-topplus-open`) | 3 | Review |
| Union County, Ohio Aerial Imagery (`union-county-oh`) | 1 | Review; operator opt-in |
| US topographic map (USGS) (`usgs-topo`) | 3 | Review |
| Vermont Statewide Imagery (`vt-statewide-imagery`) | 2 | Review |
| Virginia Statewide Imagery (`va-statewide-imagery`) | 2 | Review; operator opt-in |
| West Virginia Statewide Imagery (`wv-statewide-imagery`) | 2 | Review; operator opt-in |
| Wisconsin Statewide Imagery (2020) (`wi-statewide-imagery`) | 2 | Review; operator opt-in |

### Infrastructure

| Library entry and manifest ID | USDC / 30 days | Status |
|---|---:|---|
| Global power plants (WRI) (`wri-global-power-plants`) | 2 | Review |
| Home energy ratings, England and Wales (EPC) (`epc-england-wales`) | 3 | Review |
| Maritime chokepoints (IMF PortWatch) (`imf-portwatch-chokepoints`) | 2 | Hold — Reuse terms under review |
| Norway cadastral map (Kartverket) (`kartverket-cadastre`) | 2 | Review |
| Norway counties and municipalities (Kartverket) (`kartverket-admin-units`) | 2 | Review |
| US bridges and their condition (NBI) (`ntad-national-bridges`) | 2 | Review |
| US building footprints (FEMA USA Structures) (`fema-usa-structures`) | 3 | Review |
| US power plants, 100 MW and up (EIA) (`eia-power-plants`) | 2 | Review |

### Environment

| Library entry and manifest ID | USDC / 30 days | Status |
|---|---:|---|
| Biodiversity records (GBIF) (`gbif-occurrence-density`) | 3 | Hold — Mixed licences include noncommercial records |
| Geologic map (Macrostrat) (`macrostrat-geology`) | 2 | Review |
| Global terrain shaded relief (Mapterhorn) (`mapterhorn-terrain`) | 2 | Review |
| Holocene volcanoes (Smithsonian GVP) (`gvp-holocene-volcanoes`) | 2 | Hold — Noncommercial terms |
| Norway hillshade (Kartverket) (`kartverket-hillshade`) | 2 | Review |
| Norway sea depths (Kartverket) (`kartverket-depth`) | 2 | Review |
| Norway terrain relief (Kartverket DTM) (`kartverket-terrain-relief`) | 2 | Review |
| Superfund sites (US EPA) (`epa-superfund-sites`) | 2 | Review |
| Surface water occurrence (JRC) (`jrc-surface-water`) | 2 | Review |
| Toxic release facilities (US EPA TRI) (`epa-toxic-release-facilities`) | 2 | Review |
| US rivers and lakes (USGS) (`usgs-hydrography`) | 2 | Review |
| US tide stations (NOAA CO-OPS) (`noaa-tide-stations`) | 2 | Review |

### Risk & Weather

| Library entry and manifest ID | USDC / 30 days | Status |
|---|---:|---|
| Disaster alerts (GDACS) (`gdacs-disaster-alerts`) | 0 | Review |
| NASA EONET open natural events (`nasa-eonet-events`) | 0 | Review |
| Port disruptions (IMF PortWatch) (`imf-portwatch-disruptions`) | 3 | Hold — Reuse terms under review |
| US weather alerts with drawn areas (NWS) (`nws-active-alerts`) | 0 | Review |

### Maritime

| Library entry and manifest ID | USDC / 30 days | Status |
|---|---:|---|
| Norway nautical charts (Kartverket) (`kartverket-nautical-charts`) | 2 | Review |

### Cameras & Audio

| Library entry and manifest ID | USDC / 30 days | Status |
|---|---:|---|
| Amsterdam traffic and ANPR camera positions (`amsterdam-traffic-cameras`) | 2 | Review; operator opt-in |
| Florida cameras (FL511) (`cctv-florida-fl511`) | 4 | Hold — Personal-use restriction; written permission needed |
| Lithuania road cameras (Via Lietuva) (`cctv-lithuania`) | 4 | Hold — Camera image rights unconfirmed |
| New York City cameras (NYC DOT TMC) (`cctv-nyc-dot`) | 4 | Hold — NYC DOT agreement required |

## Suggested rollout and economics checks

1. Launch a free baseline and validate willingness to pay with the eight pack prices above; measure pack interest and retention before individually gating layers. Start paid sales only for components with confirmed commercial use, display and redistribution permissions where applicable. Offer geographic subsets when only some providers are cleared.
2. Measure monthly cost per paying wallet: upstream licence and minimum commitment / expected paying wallets + marginal API, tile, imagery and cache delivery + settlement and payment operations + support and refunds. For a 19 USDC pack, a 70% gross-margin target means fully attributed variable costs no greater than 5.70 USDC per paying wallet before fixed overhead; test actual assumptions rather than treating this target as achieved.
3. Define source-level entitlements and pack version, 30-day settlement/expiry, time zone independent timestamps, access checks on backend and proxy, wallet isolation, receipt and renewal idempotency, temporary outage treatment, refund and revocation rules, and a provider-removal process. Client-only hiding is not paid access enforcement. Public direct upstream URLs and open licences can remain independently accessible.
4. Pilot a single named chain and USDC contract with testnet payments, reconcile settlement before granting access, and check concurrent renewals, failed transactions, chain reorganizations and wallet changes. Decide contract revenue shares, tax, dispute handling and published subscription terms before production.
