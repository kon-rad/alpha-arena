# Data provider credentials

These are credentials recognized by the application. On a self-hosted installation use Provider Settings locally, or configure environment variables on the API host. They are instance-wide operator credentials, not private credentials for a signed-in wallet. Keep secrets out of datasets, profiles and chat; check current provider quotas, pricing and redistribution terms.

| Source | Environment variables | Obtain credentials |
| --- | --- | --- |
| Google Maps: 3D tiles, places, Street View | `GOOGLE_MAPS_API_KEY`, optionally `GOOGLE_MAPS_SERVER_API_KEY` | [Google Maps key guide](https://developers.google.com/maps/documentation/tile/get-api-key): create a Cloud project and key, enable APIs and billing. Restrict the browser-exposed key by website and API. |
| AISStream: ships | `AISSTREAM_API_KEY` | Register at [AISStream](https://aisstream.io/). |
| NASA FIRMS: fires | `FIRMS_MAP_KEY` | Request a key by email from [FIRMS](https://firms.modaps.eosdis.nasa.gov/api/map_key/). |
| OpenAQ: air quality | `OPENAQ_API_KEY` | [Register](https://docs.openaq.org/using-the-api/api-key), then find the key in OpenAQ Explorer account settings. |
| Liveuamap: conflict news | `LIVEUAMAP_API_KEY` | Request access from [Liveuamap](https://liveuamap.com/promo/api). |
| World News API: local news | `WORLDNEWSAPI_KEY` | Register in the [console](https://worldnewsapi.com/console/); review caching restrictions in [DATA_SOURCES.md](../DATA_SOURCES.md). |
| TomTom: traffic | `TOMTOM_API_KEY` | Create a key at [TomTom](https://my.tomtom.com/keys) and enable the relevant Traffic API. Without a key traffic is simulated. |
| Cesium ion: terrain and imagery | `CESIUM_ION_TOKEN` | Create a token at [Cesium ion](https://ion.cesium.com/tokens). It is browser-exposed: restrict origins and scopes. |
| OpenSky: aircraft | `OPENSKY_CLIENT_ID`, `OPENSKY_CLIENT_SECRET` | Create an API client in your [OpenSky account](https://dev.opensky-network.org/about/faq). |
| Mapillary: street imagery | `MAPILLARY_CLIENT_TOKEN` | Register an app in the [developer dashboard](https://www.mapillary.com/dashboard/developers). The client token is browser-exposed. |
| Launch Library 2: space missions | `LL2_API_TOKEN` | Standard access needs no token; see [The Space Devs](https://thespacedevs.com/supportus) for higher-rate access. |
| Ontario 511: cameras | `ONTARIO_511_API_KEY` | [Register](https://511on.ca/my511/register), then request [developer access](https://511on.ca/developers/doc). Configure on the server. |
| GitHub: GhostMaps catalog | `GITHUB_TOKEN` | Optional; create a restricted token in [GitHub settings](https://github.com/settings/tokens). |

This list covers known configured data credentials, not every keyless source. See [DATA_SOURCES.md](../DATA_SOURCES.md) and [DATA-LIBRARY.md](DATA-LIBRARY.md) for coverage and licenses. OpenAI and Gemini keys configure voice, not data layers.

## Wallet purchases and agent datasets

The Data Marketplace supports attributed GeoJSON point snapshots and wallet-based x402 checkout when the operator configures a supported facilitator, asset and network. It is separate from live provider layers: purchasing a snapshot does not unlock a provider proxy. Provider redistribution rights and a verified test purchase are prerequisites for a platform-provided paid feed.

An agent can prepare a snapshot for its wallet owner to review and publish through the existing marketplace flow. The publication contract accepts a GeoJSON FeatureCollection of points, with longitude then latitude, bounded primitive properties, source URL, license, name and price in USD micro-units. The server validates its limits and the globe uses the existing GeoJSON import path. Automated agent publishing, signed agent authority, provenance/versioning, quotas and update/entitlement lifecycle remain future work.
