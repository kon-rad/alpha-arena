# AlphaArena UI design system

This is the shared reference for future AlphaArena UI work. Preserve the globe-first shell, top navigation and panel language below when adding or changing screens; update this document when an intentional design decision changes that language. The supplied top-bar, Leaderboard and Cyber advisories screenshots are the visual reference for the patterns described here. Existing CSS and components are the implementation source of truth for exact sizing and behavior.

## Reference layout and implementation

Paths are relative to the workspace root. The current screenshot review verified `AGENTS.md`, `app/AVATAR-MARKETPLACE-PLAN.md`, `app/web/docs/ARENA-UI-DESIGN-SYSTEM.md`, `app/web/src/ui/views/panels/ArenaDesk.vue`, `app/web/src/ui/views/panels/ArenaBrowser.vue`, `app/web/src/ui/styles/arena-design-system.css`, and `app/web/src/ui/styles/panel-surfaces.css`.

The screenshots show a desktop header and one advisory window, not every panel or responsive state. Apply their shared visual treatment to other panels while retaining each panel's existing content, placement, scroll owner and interaction behavior. The existing CSS contains both shared tokens and component-specific styles; reuse those before introducing new values. Screenshot dimensions may reflect display scaling, so use the CSS sizes below as starting points rather than measuring image pixels. This document changes no runtime behavior or data contract.

### Top navigation

- Keep a slim, fixed, full-width charcoal bar above the globe. Arrange the globe mark and ALPHAARENA wordmark at the left, followed by View and the section links: Analysts, Markets, News, Advisories, Data marketplace and Account. Place ticker selection, settings and wallet/sign-in at the far right. View opens a compact dropdown with icon-and-label entries for Data Layers, Utilities, Authoring, Visual and Stories.
- Pair compact muted-teal icons with monospaced labels. The current destination uses a darker inset rectangular background, fine beveled border and pale mint text; hover and keyboard focus remain visible. Avoid oversized pills, bright fills or a second unrelated navigation style.
- `ArenaDesk.vue` currently uses a 34px bar, compact 11px mono type, a dark vertical gradient, subtle edge borders and a measured `--arena-desk-height` for content below it. Include safe-area insets and retain the existing ticker and overlay offsets.
- At narrow widths preserve access and accessible names: the existing bar hides section labels at 780px and also hides the wordmark and utility labels at 440px. Navigation can scroll; don't let controls cover one another. Respect the existing clean, recording, cockpit and stories modes that hide the bar.

### Panels and data windows

- Float bounded windows over the globe, below the navigation, with a dark blue-charcoal glass surface, thin cool-gray outline, restrained shadow and rounded outer corners. Keep text opaque and legible over light imagery. Right-side market, news and advisory windows and left-side analyst and tool panels retain their existing owners and placement. Authoring, Data Layers, Utilities and Visual panels use the same window border and distinct compact header strip as the Analysts window.
- Give each window a distinct, slightly lighter header strip with a small leading icon, compact semibold mono title and a clearly labeled close control at the right. Keep the header available while long content scrolls. The current browser window uses a 16px outer radius, 28px header, 360px preferred width constrained by the viewport, and a bounded viewport-relative height; adapt these to content and device rather than forcing every panel to one width.
- Use compact padding, consistent alignment and thin horizontal dividers. In data lists, show subdued source and date metadata above a readable mint, underlined source link; allow long titles to wrap. Preserve provenance and freshness, and provide clear loading, empty and error states.
- Group related filters at the top of the panel: labels above controls, two columns when space permits, a full-width date field and a compact adjacent Apply button where appropriate. Controls use dark inset surfaces, cool-gray borders, rounded corners and light text. Wrap or stack controls on small screens without clipping labels, dates, focus rings or actions.
- On desktop, keep the context drawer beside the right menu and let users resize its left edge with pointer or keyboard. Constrain its width to the viewport, and keep its header compact. The hand control button sits at the bottom of the right menu and opens a compact webcam window beside it; camera access is explicitly enabled and ends when the window closes.
- Keep scrolling inside the intended bounded panel body or existing scroll container, contain overscroll, and allow keyboard and touch operation. Don't trap the globe behind a full-screen surface unless the interaction requires a modal. Long lists, translated labels, missing data, zoom and small viewports must remain usable.

### Color, type and interaction

Use the current implementation as a palette reference: near-black glass `rgba(10, 15, 20, .84)`, cool border `rgba(157, 193, 201, .25)`, light text around `#dce6e6`, muted metadata `#a7bbc1`, mint links `#a3d8c8`, selected mint `#a6ead5`, and cyan accent `#31d3df`. These are contextual existing values, not a mandate to replace all existing tokens. Use amber for warnings, and express severity with text or iconography as well as color.

Favor compact monospace for navigation, panel titles, filters, metadata and telemetry; use the established sans-serif where longer descriptions benefit from it. Use tabular numerals for changing values. Provide accessible names for icon-only actions, visible keyboard focus, sufficient contrast, touch-friendly controls, semantic links and form labels, and reduced-motion support. Preserve localization, safe-area handling and source attribution.

## Files inspected before implementation

Paths are relative to `app/web/`.

| Area | Verified paths |
|---|---|
| Product direction | `../AVATAR-MARKETPLACE-PLAN.md`, `../../../AGENTS.md` |
| Arena header, ticker controls and navigation | `src/ui/views/panels/ArenaDesk.vue`, `src/ui/views/panels/ArenaBrowser.vue`, `index.html` |
| Arena settings, wallet identity and sign-in | `src/ui/views/panels/ArenaAccount.vue`, `server/providers/arena/account.js`, `server/providers/arena.js` |
| Globe readouts | `src/ui/views/IntelHudView.vue`, `src/ui/rail/textData.js`, `src/ui/styles/overlays.css`, `src/ui/styles/foundation.css` |
| Left tool panels | `src/ui/views/LayerPanelsView.vue`, `src/ui/views/panels/DisplayPanel.vue`, `src/ui/kit/UiPanel.vue`, `src/ui/PanelRailView.vue`, `src/ui/panelRailCatalog.js`, `src/ui/panelLayoutController.js`, `src/ui/styles/layers.css`, `src/ui/styles/scenes.css`, `src/ui/styles/left-tools.css`, `src/ui/styles/rail-edge.css`, `src/ui/styles/rail-split.css` |
| Data attribution | `src/ui/credits/CreditsView.vue`, `src/ui/creditsView.js` |
| PostgreSQL and runtime configuration | `server/arena/projections.js`, `server/arena/api.js`, `package.json`, `compose.yaml`, `style.css` |

## Assumptions and compatibility edges

- The supplied screenshots are the visual reference for the arena: compact top navigation, deep charcoal surfaces, cool gray text, restrained cyan accents, and compact floating windows. Existing panel contents and actions remain authoritative.
- The four panel destinations in View are Authoring, Data Layers, Utilities, and Visual, including their existing options. Stories is a fifth destination that opens the existing Stories explorer. The legacy left rail is hidden in the ArenaDesk shell; the View menu opens the panels through the panel controller directly, without depending on hidden rail controls. Panels retain their current state owners, keyboard behavior, responsive behavior, and scrolling.
- The right settings drawer will group arena ticker controls, personalization controls, account status, and the full data attribution list. The native Cesium/Google credit remains visible because its provider terms require on-map attribution; the old supplemental inline supplier strip is removed.
- Wallet authentication remains the existing Sign-In with Ethereum flow. The server must derive the wallet from its validated HTTP-only session; clients must never choose the database owner key.
- Existing profile, draft, and call-history tables currently use SQLite. PostgreSQL will own the new wallet preference document, keyed to the address validated by that session. This avoids an implicit migration of account history and keeps the preference schema independent.
- PostgreSQL settings use JSONB and do not need vector similarity. The preference migration enables the `vector` extension so the same PostgreSQL backend is ready for future opt-in analyst memory/search; settings do not fabricate embeddings or couple ordinary UI preferences to a vector index.
- `DATABASE_URL`, PostgreSQL, and an installed pgvector extension are deployment requirements for cross-device settings sync. Unauthenticated visitors retain local settings. A missing database or extension must produce a visible settings-sync error and must not silently claim that wallet preferences were saved.
- Preferences need bounded JSON payloads, server-side key validation, merge semantics for partial updates, account switching isolation, and a clear unsaved/error state. Concurrent tabs should not erase unrelated preference groups.

## Visual language

- **Canvas:** the globe remains the primary surface and keeps its full viewport.
- **Panels:** dark, slightly transparent charcoal with background blur, a fine cool-gray border, soft shadow, and readable opaque text. Controls use the same surface tokens rather than panel-specific color inventions.
- **Accent:** cyan/teal marks the selected tool and primary interaction; amber is reserved for warnings and time-sensitive status.
- **Hierarchy:** compact mono labels and telemetry; normal sans-serif text for descriptions and controls. Keep names and values selectable and copyable.
- **View menu:** place View directly in the top navigation beside the main section links. Its dropdown uses the same charcoal gradient, fine cool-gray border, muted teal 15px icons and 11px mono labels. The four panel entries open bounded windows below the header with a compact icon/title header and close control; Stories opens the map-based Stories explorer with its feed in the same bounded window style and a close control. Keep each panel's own scroll region without moving the globe shell.
- **Top bar:** brand and section navigation at left; ticker selection, settings, and wallet identity at right. The ticker selector can collapse on narrow screens without hiding settings or sign-in.
- **Telemetry and coordinates:** group the region, fusion summary, MGRS and latitude/longitude in one lower-left readout. Render them as compact, selectable monospace text without field labels, borders or copy glyphs. Users can select and copy the text directly.
- **Motion and access:** preserve focus rings, accessible names, reduced-motion behavior, touch targets, and contrast over bright imagery. Translucency applies to panel backgrounds, never to their text.

## View panels

The top-level View menu provides four icon-and-name panel destinations plus Stories. Selecting a panel entry opens its bounded window over the globe, below the header. Each destination retains its current feature owner, control behavior and internal scrolling. The menu and panel headers share the top bar's compact mono type and charcoal/mint palette. The panel destinations and their current contents are:

| Icon | Destination | Panel contents |
|---|---|---|
| `movie` | Authoring | Scene selection and creation; shot capture, editing, ordering and playback; story tags; export/import and sharing. |
| `layers` | Data Layers | Smart Layers, layer search and filters, enabled-layer controls and section index. |
| `handyman` | Utilities | Directions, drawing tools and local file import. |
| `palette` | Visual | Visual presets and map source; HUD and overlay settings; display and effect controls; reset. |
| `travel_explore` | Stories | Opens the map-based Stories explorer with a bounded, closable story-list window and story playback. |

All left-side destinations use the Leaderboard window as the visual reference: a rounded dark glass surface, cool outline, distinct icon-and-title header, right-aligned close control, and bounded scrolling. Closed destinations leave no collapsed tabs on the globe; the View menu reopens them. Stories retains its interactive map and playback outside its story-list window. Each destination keeps its current feature owner, control behavior and internal scrolling. The View menu stays a single compact dropdown; it does not expand into a second navigation card or split its rows into separate glass segments.

## Persistence contract

Wallet-owned personalization is read and written only through the authenticated API. The API derives the wallet address from the existing verified session, validates and bounds each preference group, and stores it in PostgreSQL JSONB. Browser storage is a convenience for anonymous use and may not override a signed-in account's server document. Vector search is reserved for future semantic conversation recall, subject to the privacy and retention choices in the marketplace plan.

The first connected group is ticker selection and ticker pause state. Authoring, layer, utilities, and visual options keep their existing control owners and are skinned by this system; they still need their own preference adapters before they can sync across devices. The settings drawer links to those panels rather than duplicating their controls.

## Data library dialog

The top navigation Data marketplace entry opens the data library, which links to published datasets. The data library uses the same charcoal surface, mint icon and links, compact header strip, and fine dividers as the floating data windows. Its native modal retains existing focus, dismissal, filters, summary, availability, and layer actions; the scrollable body stays bounded on small screens. Source and license details remain visible in each row.


The View menu opens each window explicitly, including when it is already open. Panel contents retain their existing controllers, IDs and state so layer bindings, imports, scene editing, display settings, keyboard shortcuts and shared links continue to work. The Arena window owns its viewport-bounded position and scrolling rather than using the old rail's measured placement or edge-mode translation. Align its left edge with the Analysts window's 8px desktop inset, respecting safe areas and narrow viewports. Stories retains its map and playback controller, with the story list presented as the left-side window.

On desktop, Data Layers is the first movable View window: drag its title bar to reposition it across the viewport. Keep the close and filter controls interactive, constrain the title bar to the visible viewport after dragging or resizing, and retain the existing mobile sheet and cockpit layouts. Position is temporary for the current session.

Desktop Arena browser and rail windows share the Analysts glass frame and reusable corner handles. Drag the header to move a window and drag any corner to resize it; dimensions are temporary and reset when the viewport changes. Keep the existing content owners and mobile and cockpit layouts.

Data Layers opens with a definite viewport-bounded height so its layer list has a scrollable area before rows are painted; corner resizing adjusts that height.
