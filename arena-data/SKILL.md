---
name: arena-data
description: Transform, validate, serve, and push personal geo-temporal datasets (Apple Photos, local photo/video folders, CSV, GeoJSON, GPX) into the AGDL v1 format for AlphaArena's 3D globe and Time-Machine Player. Use when preparing or connecting any personal data layer to AlphaArena.
---

# `arena-data` Agent Skill

`arena-data` is a standalone, zero-dependency Go CLI and HTTP server (plus optional native `anomalyco/rune` desktop UI) that turns local media libraries and geo-temporal files into **AGDL v1 (`agdl/1.0`)** datasets playable in AlphaArena.

Every command supports `--json` so agents can parse results deterministically without scraping human prose.

## Quick Workflow

1. **Initialize workspace** (once per machine — creates `~/.arena-data/config.json` and a secure bearer token):
   ```bash
   arena-data init --json
   ```

2. **Ingest or transform a data source into AGDL v1**:
   - **macOS Apple Photos Library** (safely copies `Photos.sqlite` to a temp snapshot; never locks Photos.app):
     ```bash
     arena-data ingest apple-photos --output ~/.arena-data/datasets/photos --thumbs --json
     ```
     *Note:* Reading `~/Pictures/Photos Library.photoslibrary` on macOS requires **Full Disk Access** for the terminal/agent host. If `EPERM` is returned, report the exact Full Disk Access instruction to the user.
   - **Local Media Folder (macOS / Linux / Windows)** (pure-Go JPEG EXIF + `ffprobe` for MOV/MP4/HEIC):
     ```bash
     arena-data ingest folder /path/to/media --output ~/.arena-data/datasets/trips --thumbs --json
     ```
   - **CSV / GeoJSON / GPX**:
     ```bash
     arena-data transform /path/to/data.csv --output ~/.arena-data/datasets/flights \
       --lat latitude --lon longitude --time timestamp --title label --name "Flight Log" --json
     ```

3. **Validate the generated AGDL v1 bundle** (always run before serving or pushing):
   ```bash
   arena-data validate ~/.arena-data/datasets/photos --json
   ```
   Confirm `"valid": true` and `"errors": []`.

4. **Connect to AlphaArena via either transport**:
   - **Option A — Local / Self-Hosted HTTP API** (CORS + `Access-Control-Allow-Private-Network: true` + `Range` video streaming):
     ```bash
     arena-data serve --dir ~/.arena-data/datasets/photos --port 8787 \
       --token "<bearer-token>" --cors-origin "https://alphaarena.store"
     ```
     Return to the user:
     - Endpoint URL: `http://127.0.0.1:8787`
     - Auth Mode: `bearer`
     - Health check: `GET http://127.0.0.1:8787/v1/health`
     - Manifest: `GET http://127.0.0.1:8787/v1/manifest.json`
   - **Option B — S3-Compatible Bucket (AWS S3, Cloudflare R2, MinIO, Backblaze B2)**:
     ```bash
     arena-data push-s3 --dir ~/.arena-data/datasets/photos \
       --bucket my-arena-bucket \
       --endpoint https://<account>.r2.cloudflarestorage.com \
       --region auto \
       --prefix photos \
       --thumbs-only \
       --json
     ```
     Use `--dry-run` first to preview keys and byte counts. Unchanged files are skipped via `.s3-sync-state.json` SHA-256 hashes.

## `--json` Output Contracts

| Command | Key JSON Fields |
|---|---|
| `init --json` | `ok`, `workspace`, `configPath`, `created`, `bearerToken` (on first create) |
| `ingest apple-photos --json` | `ok`, `result.indexedItems`, `result.cloudOnlySkipped`, `result.thumbnails`, `result.manifest` |
| `ingest folder --json` | `ok`, `result.scannedFiles`, `result.indexedItems`, `result.skippedNoGps`, `result.manifest` |
| `transform --json` | `ok`, `result.format`, `result.totalRecords`, `result.indexedItems`, `result.skippedRows`, `result.manifest` |
| `validate --json` | `valid`, `specVersion`, `sourceId`, `itemCount`, `chunkCount`, `errors`, `warnings` |
| `status --json` | `ok`, `dir`, `manifest`, `validation` |
| `push-s3 --json` | `ok`, `result.uploaded`, `result.skippedCached`, `result.skippedFull`, `result.bytesUploaded`, `result.uploadedKeys` |

## AGDL v1 (`agdl/1.0`) Layout Summary

```text
<dataset-dir>/
  manifest.json            # specVersion, sourceId, name, timeRange, bounds, chunks[], defaultPlayerConfig
  chunks/
    2026-11.json           # Chronologically sorted monthly items
    2026-12.json
  media/
    thumbs/<item-id>.jpg   # 200px wide JPEG thumbnails
    full/<item-id>.<ext>   # Optional full-res copies (or streamed via .arena-media-map.json in serve mode)
```

## Verification Checklist

Before declaring a dataset ready for AlphaArena:
1. Run `arena-data validate <dir> --json` and verify `"valid": true`.
2. Run `arena-data status --dir <dir> --json` and confirm `itemCount > 0`, `timeRange`, and `bounds`.
3. If serving locally, verify `curl -H "Authorization: Bearer <tok>" http://127.0.0.1:8787/v1/health` returns `"ok": true`.
4. If pushing to S3, run `--dry-run --json` first, then run the live sync and confirm `uploaded > 0` or `skippedCached == totalFiles`.
