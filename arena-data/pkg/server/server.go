package server

import (
	"crypto/subtle"
	"encoding/json"
	"fmt"
	"html"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync/atomic"
	"time"

	"github.com/kon-rad/alphaarena/arena-data/pkg/agdl"
)

// Config holds configuration for the AGDL v1 HTTP server.
type Config struct {
	Dir        string
	Host       string
	Port       int
	AuthMode   string // "none", "bearer", or "api-key"
	Token      string
	CORSOrigin string // default "*"
	Version    string
}

// Server serves an AGDL v1 dataset over HTTP with CORS, Private Network Access, auth, and range streaming.
type Server struct {
	cfg      Config
	manifest *agdl.Manifest
	items    []agdl.Item
	mediaMap *agdl.MediaSourceMap
	requests atomic.Int64
	started  time.Time
}

// New creates a new AGDL v1 Server backed by the dataset directory in cfg.Dir.
func New(cfg Config) (*Server, error) {
	if cfg.Host == "" {
		cfg.Host = "127.0.0.1"
	}
	if cfg.Port <= 0 {
		cfg.Port = 8787
	}
	if cfg.CORSOrigin == "" {
		cfg.CORSOrigin = "*"
	}
	if cfg.Version == "" {
		cfg.Version = "0.1.0"
	}
	if cfg.AuthMode == "" {
		if cfg.Token != "" {
			cfg.AuthMode = "bearer"
		} else {
			cfg.AuthMode = "none"
		}
	}

	manifest, items, err := agdl.LoadDataset(cfg.Dir)
	if err != nil {
		return nil, fmt.Errorf("load dataset from %s: %w", cfg.Dir, err)
	}
	mediaMap, err := agdl.LoadMediaMap(cfg.Dir)
	if err != nil {
		mediaMap = &agdl.MediaSourceMap{FullPaths: map[string]string{}, ThumbPaths: map[string]string{}}
	}

	// Ensure HTTP API endpoints are advertised in the served manifest.
	mCopy := *manifest
	mCopy.Endpoints = &agdl.Endpoints{
		Items:         "/v1/items",
		ChunkTemplate: "/v1/chunks/{chunkId}.json",
		Health:        "/v1/health",
	}
	mCopy.Capabilities.TimeRangeQuery = true
	mCopy.Capabilities.BBoxQuery = true
	mCopy.Capabilities.Chunks = true

	return &Server{
		cfg:      cfg,
		manifest: &mCopy,
		items:    items,
		mediaMap: mediaMap,
		started:  time.Now().UTC(),
	}, nil
}

// Addr returns the host:port listen address.
func (s *Server) Addr() string {
	return fmt.Sprintf("%s:%d", s.cfg.Host, s.cfg.Port)
}

// Handler returns the root http.Handler with CORS, PNA, and auth middleware applied.
func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/", s.handleRoot)
	mux.HandleFunc("/v1/health", s.handleHealth)
	mux.HandleFunc("/v1/manifest.json", s.handleManifest)
	mux.HandleFunc("/v1/items", s.handleItems)
	mux.HandleFunc("/v1/chunks/", s.handleChunk)
	mux.HandleFunc("/v1/media/", s.handleMedia)
	// Also serve static relative media paths (e.g. /media/thumbs/<id>.jpg) directly for parity with S3 layout.
	mux.HandleFunc("/media/", s.handleStaticMedia)

	return s.corsMiddleware(s.authMiddleware(mux))
}

// ListenAndServe starts the HTTP server.
func (s *Server) ListenAndServe() error {
	httpSrv := &http.Server{
		Addr:              s.Addr(),
		Handler:           s.Handler(),
		ReadHeaderTimeout: 10 * time.Second,
	}
	return httpSrv.ListenAndServe()
}

func (s *Server) corsMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := s.cfg.CORSOrigin
		if origin == "" {
			origin = "*"
		}
		w.Header().Set("Access-Control-Allow-Origin", origin)
		if origin != "*" {
			w.Header().Set("Vary", "Origin")
		}
		w.Header().Set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Authorization, X-API-Key, Content-Type, Range")
		w.Header().Set("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges, ETag")

		// Support Chrome/Edge/Brave Private Network Access (HTTPS -> http://127.0.0.1).
		if r.Method == http.MethodOptions || strings.EqualFold(r.Header.Get("Access-Control-Request-Private-Network"), "true") {
			w.Header().Set("Access-Control-Allow-Private-Network", "true")
		}

		if r.Method == http.MethodOptions {
			w.Header().Set("Access-Control-Max-Age", "86400")
			w.WriteHeader(http.StatusNoContent)
			return
		}

		s.requests.Add(1)
		next.ServeHTTP(w, r)
	})
}

func (s *Server) authMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Landing status page is always accessible locally without leaking tokens.
		if r.URL.Path == "/" {
			next.ServeHTTP(w, r)
			return
		}
		if s.cfg.AuthMode == "none" || s.cfg.Token == "" {
			next.ServeHTTP(w, r)
			return
		}

		var provided string
		switch s.cfg.AuthMode {
		case "bearer":
			auth := r.Header.Get("Authorization")
			if strings.HasPrefix(auth, "Bearer ") {
				provided = strings.TrimSpace(strings.TrimPrefix(auth, "Bearer "))
			}
		case "api-key":
			provided = strings.TrimSpace(r.Header.Get("X-API-Key"))
		default:
			writeJSONError(w, http.StatusInternalServerError, "unsupported auth mode")
			return
		}

		if subtle.ConstantTimeCompare([]byte(provided), []byte(s.cfg.Token)) != 1 {
			if s.cfg.AuthMode == "bearer" {
				w.Header().Set("WWW-Authenticate", `Bearer realm="arena-data"`)
			}
			writeJSONError(w, http.StatusUnauthorized, "unauthorized")
			return
		}

		next.ServeHTTP(w, r)
	})
}

func (s *Server) handleHealth(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok":          true,
		"specVersion": agdl.SpecVersion,
		"version":     s.cfg.Version,
		"sourceId":    s.manifest.SourceID,
		"name":        s.manifest.Name,
		"itemCount":   s.manifest.ItemCount,
		"authMode":    s.cfg.AuthMode,
		"uptimeSec":   int64(time.Since(s.started).Seconds()),
	})
}

func (s *Server) handleManifest(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	w.Header().Set("Cache-Control", "no-cache")
	writeJSON(w, http.StatusOK, s.manifest)
}

func (s *Server) handleItems(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}

	q := r.URL.Query()
	var (
		hasFrom, hasTo bool
		fromMs, toMs   int64
		hasBBox        bool
		west, south, east, north float64
	)

	if v := strings.TrimSpace(q.Get("from")); v != "" {
		ms, err := parseQueryTimeMs(v)
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid from parameter")
			return
		}
		hasFrom, fromMs = true, ms
	}
	if v := strings.TrimSpace(q.Get("to")); v != "" {
		ms, err := parseQueryTimeMs(v)
		if err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid to parameter")
			return
		}
		hasTo, toMs = true, ms
	}
	if v := strings.TrimSpace(q.Get("bbox")); v != "" {
		parts := strings.Split(v, ",")
		if len(parts) != 4 {
			writeJSONError(w, http.StatusBadRequest, "bbox must be west,south,east,north")
			return
		}
		var err error
		if west, err = strconv.ParseFloat(strings.TrimSpace(parts[0]), 64); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid bbox west")
			return
		}
		if south, err = strconv.ParseFloat(strings.TrimSpace(parts[1]), 64); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid bbox south")
			return
		}
		if east, err = strconv.ParseFloat(strings.TrimSpace(parts[2]), 64); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid bbox east")
			return
		}
		if north, err = strconv.ParseFloat(strings.TrimSpace(parts[3]), 64); err != nil {
			writeJSONError(w, http.StatusBadRequest, "invalid bbox north")
			return
		}
		hasBBox = true
	}

	limit := 200
	if v := strings.TrimSpace(q.Get("limit")); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n <= 0 {
			writeJSONError(w, http.StatusBadRequest, "invalid limit")
			return
		}
		if n > 2000 {
			n = 2000
		}
		limit = n
	}

	offset := 0
	if v := strings.TrimSpace(q.Get("cursor")); v != "" {
		n, err := strconv.Atoi(v)
		if err != nil || n < 0 {
			writeJSONError(w, http.StatusBadRequest, "invalid cursor")
			return
		}
		offset = n
	}

	filtered := make([]agdl.Item, 0, min(limit, len(s.items)))
	total := 0
	for _, it := range s.items {
		if hasFrom && it.TimestampMs < fromMs {
			continue
		}
		if hasTo && it.TimestampMs > toMs {
			continue
		}
		if hasBBox && len(it.Geometry.Coordinates) >= 2 {
			lon, lat := it.Geometry.Coordinates[0], it.Geometry.Coordinates[1]
			if lon < west || lon > east || lat < south || lat > north {
				continue
			}
		}
		if total >= offset && len(filtered) < limit {
			filtered = append(filtered, it)
		}
		total++
	}

	var nextCursor *string
	if offset+len(filtered) < total {
		nc := strconv.Itoa(offset + len(filtered))
		nextCursor = &nc
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"specVersion": agdl.SpecVersion,
		"sourceId":    s.manifest.SourceID,
		"count":       len(filtered),
		"total":       total,
		"nextCursor":  nextCursor,
		"items":       filtered,
	})
}

func (s *Server) handleChunk(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	rest := strings.TrimPrefix(r.URL.Path, "/v1/chunks/")
	if !strings.HasSuffix(rest, ".json") {
		writeJSONError(w, http.StatusNotFound, "chunk not found")
		return
	}
	chunkID := strings.TrimSuffix(rest, ".json")
	if chunkID == "" || strings.ContainsAny(chunkID, `/\..`) {
		writeJSONError(w, http.StatusBadRequest, "invalid chunkId")
		return
	}
	chunkPath := filepath.Join(s.cfg.Dir, "chunks", chunkID+".json")
	if _, err := os.Stat(chunkPath); err != nil {
		writeJSONError(w, http.StatusNotFound, "chunk not found")
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "public, max-age=300")
	http.ServeFile(w, r, chunkPath)
}

func (s *Server) handleMedia(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	rest := strings.TrimPrefix(r.URL.Path, "/v1/media/")
	parts := strings.Split(rest, "/")
	if len(parts) != 2 || parts[0] == "" || strings.ContainsAny(parts[0], `/\..`) {
		writeJSONError(w, http.StatusNotFound, "media not found")
		return
	}
	id, kind := parts[0], parts[1]

	switch kind {
	case "thumb":
		p := s.resolveThumbPath(id)
		if p == "" {
			writeJSONError(w, http.StatusNotFound, "thumbnail not found")
			return
		}
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		setETag(w, p)
		http.ServeFile(w, r, p)
	case "full":
		p := s.resolveFullPath(id)
		if p == "" {
			writeJSONError(w, http.StatusNotFound, "media asset not found")
			return
		}
		w.Header().Set("Cache-Control", "public, max-age=86400")
		setETag(w, p)
		// http.ServeFile automatically supports Range requests (206 Partial Content) for video streaming.
		http.ServeFile(w, r, p)
	default:
		writeJSONError(w, http.StatusNotFound, "unknown media variant")
	}
}

func (s *Server) handleStaticMedia(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		writeJSONError(w, http.StatusMethodNotAllowed, "method not allowed")
		return
	}
	rel := filepath.Clean(strings.TrimPrefix(r.URL.Path, "/media/"))
	if strings.HasPrefix(rel, "..") || filepath.IsAbs(rel) {
		writeJSONError(w, http.StatusBadRequest, "invalid path")
		return
	}
	fullPath := filepath.Join(s.cfg.Dir, "media", rel)
	if info, err := os.Stat(fullPath); err != nil || info.IsDir() {
		writeJSONError(w, http.StatusNotFound, "media not found")
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	setETag(w, fullPath)
	http.ServeFile(w, r, fullPath)
}

func (s *Server) resolveThumbPath(id string) string {
	if p, ok := s.mediaMap.ThumbPaths[id]; ok {
		if info, err := os.Stat(p); err == nil && !info.IsDir() {
			return p
		}
	}
	for _, ext := range []string{".jpg", ".webp", ".jpeg", ".png"} {
		cand := filepath.Join(s.cfg.Dir, "media", "thumbs", id+ext)
		if info, err := os.Stat(cand); err == nil && !info.IsDir() {
			return cand
		}
	}
	return ""
}

func (s *Server) resolveFullPath(id string) string {
	if p, ok := s.mediaMap.FullPaths[id]; ok {
		if info, err := os.Stat(p); err == nil && !info.IsDir() {
			return p
		}
	}
	matches, _ := filepath.Glob(filepath.Join(s.cfg.Dir, "media", "full", id+".*"))
	if len(matches) > 0 {
		return matches[0]
	}
	return ""
}

func (s *Server) handleRoot(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path != "/" {
		writeJSONError(w, http.StatusNotFound, "not found")
		return
	}
	timeRangeStr := "—"
	if s.manifest.TimeRange != nil {
		timeRangeStr = s.manifest.TimeRange.Start + " → " + s.manifest.TimeRange.End
	}
	baseURL := fmt.Sprintf("http://%s", s.Addr())

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	fmt.Fprintf(w, `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>arena-data — %s</title>
<style>
  :root { color-scheme: dark; }
  body { margin: 0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background: #090d16; color: #e2e8f0; padding: 32px; }
  .card { max-width: 760px; margin: 0 auto; background: #111827; border: 1px solid #1e293b; border-radius: 14px; padding: 28px; box-shadow: 0 20px 50px rgba(0,0,0,.45); }
  .badge { display: inline-block; padding: 3px 10px; border-radius: 999px; background: rgba(56,189,248,.14); color: #38bdf8; font-size: 12px; font-weight: 600; letter-spacing: .04em; }
  h1 { margin: 12px 0 4px; font-size: 24px; }
  p.sub { margin: 0 0 22px; color: #94a3b8; font-size: 14px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(160px, 1fr)); gap: 12px; margin-bottom: 22px; }
  .stat { background: #0b1220; border: 1px solid #1e293b; border-radius: 10px; padding: 12px 14px; }
  .stat label { display: block; font-size: 11px; text-transform: uppercase; letter-spacing: .06em; color: #64748b; }
  .stat strong { display: block; margin-top: 4px; font-size: 16px; color: #f8fafc; }
  pre { background: #0b1220; border: 1px solid #1e293b; border-radius: 10px; padding: 14px; overflow-x: auto; font-size: 13px; color: #38bdf8; }
  ul { padding-left: 18px; color: #cbd5e1; line-height: 1.7; font-size: 14px; }
  code { color: #7dd3fc; }
</style>
</head>
<body>
  <div class="card">
    <span class="badge">%s · LIVE</span>
    <h1>%s</h1>
    <p class="sub">Source ID: <code>%s</code> · Kind: <code>%s</code></p>
    <div class="grid">
      <div class="stat"><label>Items</label><strong>%d</strong></div>
      <div class="stat"><label>Monthly Chunks</label><strong>%d</strong></div>
      <div class="stat"><label>Auth Mode</label><strong>%s</strong></div>
      <div class="stat"><label>Requests Served</label><strong>%d</strong></div>
    </div>
    <p class="sub">Time Range: <code>%s</code></p>
    <h3>Connect in AlphaArena</h3>
    <pre>%s</pre>
    <ul>
      <li>Open <strong>AlphaArena → Settings → Personal Data Sources → + Add Source</strong>.</li>
      <li>Select <strong>API Server</strong>, paste the URL above, and choose Auth Mode <code>%s</code>.</li>
      <li>Click <strong>Test Connection</strong>, save, and enable the layer under <strong>DATA LAYERS → PERSONAL DATA</strong>.</li>
    </ul>
    <h3>AGDL v1 Endpoints</h3>
    <ul>
      <li><code>GET /v1/health</code></li>
      <li><code>GET /v1/manifest.json</code></li>
      <li><code>GET /v1/items?from=&amp;to=&amp;bbox=&amp;limit=&amp;cursor=</code></li>
      <li><code>GET /v1/chunks/{chunkId}.json</code></li>
      <li><code>GET /v1/media/{id}/thumb</code> &amp; <code>/v1/media/{id}/full</code></li>
    </ul>
  </div>
</body>
</html>`,
		html.EscapeString(s.manifest.Name),
		html.EscapeString(agdl.SpecVersion),
		html.EscapeString(s.manifest.Name),
		html.EscapeString(s.manifest.SourceID),
		html.EscapeString(s.manifest.Kind),
		s.manifest.ItemCount,
		len(s.manifest.Chunks),
		html.EscapeString(s.cfg.AuthMode),
		s.requests.Load(),
		html.EscapeString(timeRangeStr),
		html.EscapeString(baseURL),
		html.EscapeString(s.cfg.AuthMode),
	)
}

func parseQueryTimeMs(s string) (int64, error) {
	if n, err := strconv.ParseInt(s, 10, 64); err == nil {
		return n, nil
	}
	t, err := time.Parse(time.RFC3339, s)
	if err != nil {
		return 0, err
	}
	return t.UnixMilli(), nil
}

func setETag(w http.ResponseWriter, path string) {
	if info, err := os.Stat(path); err == nil {
		etag := fmt.Sprintf(`"%x-%x"`, info.ModTime().UnixNano(), info.Size())
		w.Header().Set("ETag", etag)
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeJSONError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]any{
		"ok":    false,
		"error": msg,
	})
}
