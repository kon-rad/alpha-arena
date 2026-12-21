# `arena-data`

Cross-platform geo-temporal dataset engine, CLI, self-hosted **AGDL v1 (`agdl/1.0`)** HTTP server, S3/R2 SigV4 publisher, and native `anomalyco/rune` desktop UI for **AlphaArena Personal Data Layers & Time-Machine Playback**.

## Architecture

- **Core Engine & CLI (Go, pure stdlib — zero external dependencies)**:
  - `pkg/agdl` — `agdl/1.0` manifest, monthly chunking (`chunks/YYYY-MM.json`), bounds/timeRange calculation, `playerConfig` defaults, schema validator.
  - `pkg/ingest` —
    - `apple_photos.go`: macOS Apple Photos Library (`Photos.sqlite` safe temp snapshot copy, Core Data epoch conversion, `-180.0` sentinel filtering, local original + derivative resolution, `cloudOnlySkipped` reporting).
    - `media_folder.go`: cross-platform recursive scanner with pure-Go JPEG EXIF GPS/DateTime parser + `ffprobe` JSON fallback for `.mp4`/`.mov`/`.m4v`/`.heic`.
    - `tabular.go`: CSV, GeoJSON, and GPX transformer.
  - `pkg/media` — worker-pool parallel 200px thumbnail generator (pure-Go bilinear downscaler for JPEG/PNG + `ffmpeg` fallback for HEIC/WebP/video poster frames).
  - `pkg/server` — self-hosted AGDL v1 HTTP server (`/v1/health`, `/v1/manifest.json`, `/v1/items`, `/v1/chunks/{id}.json`, `/v1/media/{id}/thumb`, `/v1/media/{id}/full` with HTTP `Range` streaming, `bearer` / `api-key` / `none` auth, CORS + `Access-Control-Allow-Private-Network: true`, and HTML status page at `/`).
  - `pkg/s3sync` — pure-Go AWS SigV4 HTTP `PUT` uploader for AWS S3, Cloudflare R2, MinIO, and Backblaze B2 with `.s3-sync-state.json` SHA-256 incremental caching, `--thumbs-only`, and `--dry-run`.
- **Native Desktop UI (`ui-rune/`)**:
  - Rust desktop app built on [`anomalyco/rune`](https://github.com/anomalyco/rune) with spring-animated server toggle, source selector, ingest/S3 triggers, `playerConfig` controls, and headless `Runtime` unit tests.
- **Agent Integration (`SKILL.md`)**:
  - Ready-to-load agent skill documenting `--json` contracts and AGDL v1 verification steps.

## Building `arena-data` (macOS / Linux / Windows)

Requires Go 1.24+ (zero external Go module dependencies):

```bash
# Run all unit & integration tests
go test -v ./...

# Build for current OS/arch
go build -o bin/arena-data ./cmd/arena-data

# Cross-compile static binaries
GOOS=darwin  GOARCH=arm64 go build -o bin/arena-data-darwin-arm64  ./cmd/arena-data
GOOS=darwin  GOARCH=amd64 go build -o bin/arena-data-darwin-amd64  ./cmd/arena-data
GOOS=linux   GOARCH=amd64 go build -o bin/arena-data-linux-amd64   ./cmd/arena-data
GOOS=windows GOARCH=amd64 go build -o bin/arena-data-windows-amd64.exe ./cmd/arena-data
```

Optional runtime tools:
- `sqlite3` (preinstalled on macOS) — used for `ingest apple-photos`
- `ffmpeg` / `ffprobe` — used for HEIC/MOV/MP4 metadata and video poster thumbnails

## Quick Start

```bash
# 1. Initialize workspace & bearer token
./bin/arena-data init

# 2. Index Apple Photos (macOS) or a media folder or a CSV/GPX/GeoJSON file
./bin/arena-data ingest apple-photos --output ~/.arena-data/datasets/photos --thumbs
./bin/arena-data ingest folder ~/Pictures/Trips --output ~/.arena-data/datasets/trips --thumbs
./bin/arena-data transform flights.csv --output ~/.arena-data/datasets/flights --lat lat --lon lon --time time

# 3. Validate the dataset
./bin/arena-data validate ~/.arena-data/datasets/photos

# 4. Serve locally for AlphaArena (CORS + Private Network Access enabled)
./bin/arena-data serve --dir ~/.arena-data/datasets/photos --port 8787 --token "<your-token>"

# 5. Or publish to Cloudflare R2 / S3 / MinIO / Backblaze B2
./bin/arena-data push-s3 \
  --dir ~/.arena-data/datasets/photos \
  --bucket my-arena-bucket \
  --endpoint https://<account>.r2.cloudflarestorage.com \
  --region auto \
  --prefix photos \
  --access-key "$AWS_ACCESS_KEY_ID" \
  --secret-key "$AWS_SECRET_ACCESS_KEY"
```

## macOS Apple Photos: Full Disk Access

Reading `~/Pictures/Photos Library.photoslibrary/database/Photos.sqlite` on macOS requires **Full Disk Access**:

1. Open **System Settings → Privacy & Security → Full Disk Access**.
2. Enable access for your terminal app (e.g., Terminal, iTerm2, Ghostty, Warp) or the `arena-data` binary.
3. Re-run `arena-data ingest apple-photos`.

`arena-data` copies `Photos.sqlite` (+ `-wal`/`-shm`) to a temporary directory before querying, so it never locks or modifies your live Photos Library.

## S3 / Cloudflare R2 Setup

1. Create a private bucket in Cloudflare R2, AWS S3, MinIO, or Backblaze B2.
2. Add a bucket CORS policy allowing `GET` and `HEAD` from `https://alphaarena.store` (and `http://localhost:5173` for local dev).
3. Push your dataset with `arena-data push-s3` (use `--thumbs-only` to skip uploading full-resolution videos/originals).
4. In AlphaArena **Settings → Personal Data Sources → + Add Source**, choose **S3-Compatible Bucket** and enter your endpoint, bucket, prefix, and read-only credentials. AlphaArena's backend encrypts credentials at rest and mints short-lived SigV4 presigned GET URLs so secret keys never touch the browser.

## Building the Native `anomalyco/rune` Desktop UI (`ui-rune/`)

Once Rust (`rustup` / `cargo`) is installed on your machine:

```bash
cd ui-rune
cargo test
cargo run --release
```
