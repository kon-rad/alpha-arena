package server

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/kon-rad/alphaarena/arena-data/pkg/agdl"
)

func setupTestDataset(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	items := []agdl.Item{
		{
			ID:          "ph_1",
			Timestamp:   "2026-11-10T10:00:00Z",
			TimestampMs: 1794304800000,
			Geometry:    agdl.Geometry{Type: "Point", Coordinates: []float64{-122.4194, 37.7749}},
			Title:       "SF",
			Media:       &agdl.Media{Type: "image", MimeType: "image/jpeg", ThumbURL: "media/thumbs/ph_1.jpg", FullURL: "/v1/media/ph_1/full"},
		},
		{
			ID:          "ph_2",
			Timestamp:   "2026-12-01T12:00:00Z",
			TimestampMs: 1796126400000,
			Geometry:    agdl.Geometry{Type: "Point", Coordinates: []float64{139.7016, 35.6595}},
			Title:       "Tokyo",
		},
	}
	if _, err := agdl.WriteDataset(dir, agdl.Manifest{SourceID: "srv-test", Name: "Server Test", Kind: "media-photos"}, items); err != nil {
		t.Fatal(err)
	}

	if err := os.MkdirAll(filepath.Join(dir, "media", "thumbs"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(dir, "media", "full"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "media", "thumbs", "ph_1.jpg"), []byte("FAKEJPEGTHUMB"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "media", "full", "ph_1.mp4"), []byte("0123456789ABCDEF"), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestServerAuthCORSAndEndpoints(t *testing.T) {
	dir := setupTestDataset(t)
	srv, err := New(Config{
		Dir:        dir,
		AuthMode:   "bearer",
		Token:      "secret-token-123",
		CORSOrigin: "https://alphaarena.store",
	})
	if err != nil {
		t.Fatalf("server.New failed: %v", err)
	}
	h := srv.Handler()

	// 1. OPTIONS preflight must succeed without auth and include PNA + CORS headers.
	req := httptest.NewRequest(http.MethodOptions, "/v1/manifest.json", nil)
	req.Header.Set("Access-Control-Request-Private-Network", "true")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("expected 204 on OPTIONS, got %d", rec.Code)
	}
	if rec.Header().Get("Access-Control-Allow-Private-Network") != "true" {
		t.Fatal("missing Access-Control-Allow-Private-Network: true")
	}
	if rec.Header().Get("Access-Control-Allow-Origin") != "https://alphaarena.store" {
		t.Fatalf("unexpected CORS origin: %q", rec.Header().Get("Access-Control-Allow-Origin"))
	}

	// 2. Unauthenticated /v1/health must return 401.
	req = httptest.NewRequest(http.MethodGet, "/v1/health", nil)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d", rec.Code)
	}

	// 3. Authenticated /v1/health returns 200.
	req = httptest.NewRequest(http.MethodGet, "/v1/health", nil)
	req.Header.Set("Authorization", "Bearer secret-token-123")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 with bearer token, got %d", rec.Code)
	}

	// 4. /v1/items filtering by bbox (Japan only) & time range.
	req = httptest.NewRequest(http.MethodGet, "/v1/items?bbox=130,30,145,40&limit=10", nil)
	req.Header.Set("Authorization", "Bearer secret-token-123")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on /v1/items, got %d", rec.Code)
	}
	var itemsResp struct {
		Count int         `json:"count"`
		Total int         `json:"total"`
		Items []agdl.Item `json:"items"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &itemsResp); err != nil {
		t.Fatal(err)
	}
	if itemsResp.Count != 1 || itemsResp.Items[0].ID != "ph_2" {
		t.Fatalf("expected only Tokyo item ph_2, got %+v", itemsResp)
	}

	// 5. /v1/chunks/2026-11.json returns chunk.
	req = httptest.NewRequest(http.MethodGet, "/v1/chunks/2026-11.json", nil)
	req.Header.Set("Authorization", "Bearer secret-token-123")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 on chunk, got %d", rec.Code)
	}

	// 6. /v1/media/ph_1/full supports HTTP Range (206 Partial Content).
	req = httptest.NewRequest(http.MethodGet, "/v1/media/ph_1/full", nil)
	req.Header.Set("Authorization", "Bearer secret-token-123")
	req.Header.Set("Range", "bytes=0-3")
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusPartialContent {
		t.Fatalf("expected 206 Partial Content, got %d", rec.Code)
	}
	if rec.Body.String() != "0123" {
		t.Fatalf("expected partial body '0123', got %q", rec.Body.String())
	}

	// 7. Root landing page renders HTML status page.
	req = httptest.NewRequest(http.MethodGet, "/", nil)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "Server Test") {
		t.Fatalf("expected HTML status page, got code=%d", rec.Code)
	}
}

func TestServerAPIKeyAuth(t *testing.T) {
	dir := setupTestDataset(t)
	srv, err := New(Config{
		Dir:      dir,
		AuthMode: "api-key",
		Token:    "my-api-key",
	})
	if err != nil {
		t.Fatal(err)
	}
	h := srv.Handler()

	req := httptest.NewRequest(http.MethodGet, "/v1/manifest.json", nil)
	req.Header.Set("X-API-Key", "my-api-key")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected 200 with X-API-Key, got %d", rec.Code)
	}
}
