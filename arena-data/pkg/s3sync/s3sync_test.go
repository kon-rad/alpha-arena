package s3sync

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/kon-rad/alphaarena/arena-data/pkg/agdl"
)

func TestSignV4Request(t *testing.T) {
	payload := []byte(`{"specVersion":"agdl/1.0"}`)
	sum := sha256.Sum256(payload)
	hashHex := hex.EncodeToString(sum[:])

	req, err := http.NewRequest(http.MethodPut, "https://example.r2.cloudflarestorage.com/my-bucket/photos/manifest.json", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Content-Type", "application/json; charset=utf-8")

	fixedTime := time.Date(2026, 12, 16, 10, 0, 0, 0, time.UTC)
	SignV4Request(req, hashHex, "AKIAEXAMPLE", "SECRETKEYEXAMPLE", "auto", "s3", fixedTime)

	auth := req.Header.Get("Authorization")
	if !strings.HasPrefix(auth, "AWS4-HMAC-SHA256 Credential=AKIAEXAMPLE/20261216/auto/s3/aws4_request,") {
		t.Fatalf("unexpected Authorization header: %s", auth)
	}
	if !strings.Contains(auth, "SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date") {
		t.Fatalf("unexpected SignedHeaders in Authorization: %s", auth)
	}
	if req.Header.Get("X-Amz-Date") != "20261216T100000Z" {
		t.Fatalf("unexpected X-Amz-Date: %s", req.Header.Get("X-Amz-Date"))
	}
	if req.Header.Get("X-Amz-Content-Sha256") != hashHex {
		t.Fatalf("unexpected X-Amz-Content-Sha256: %s", req.Header.Get("X-Amz-Content-Sha256"))
	}
}

func TestS3SyncIncrementalAndThumbsOnly(t *testing.T) {
	dir := t.TempDir()
	_, err := agdl.WriteDataset(dir, agdl.Manifest{SourceID: "s3-test", Name: "S3 Test", Kind: "media-photos"}, []agdl.Item{
		{
			ID:          "ph_1",
			Timestamp:   "2026-12-01T00:00:00Z",
			TimestampMs: 1796083200000,
			Geometry:    agdl.Geometry{Type: "Point", Coordinates: []float64{0, 0}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	_ = os.MkdirAll(filepath.Join(dir, "media", "thumbs"), 0o755)
	_ = os.MkdirAll(filepath.Join(dir, "media", "full"), 0o755)
	_ = os.WriteFile(filepath.Join(dir, "media", "thumbs", "ph_1.jpg"), []byte("thumb"), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "media", "full", "ph_1.mp4"), []byte("large-video"), 0o644)

	var mu sync.Mutex
	var putPaths []string
	mockS3 := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPut {
			t.Errorf("expected PUT, got %s", r.Method)
		}
		if !strings.HasPrefix(r.Header.Get("Authorization"), "AWS4-HMAC-SHA256 ") {
			t.Errorf("missing SigV4 Authorization header")
		}
		mu.Lock()
		putPaths = append(putPaths, r.URL.Path)
		mu.Unlock()
		w.WriteHeader(http.StatusOK)
	}))
	defer mockS3.Close()

	cfg := Config{
		Dir:            dir,
		Bucket:         "arena-bucket",
		Endpoint:       mockS3.URL,
		Region:         "auto",
		Prefix:         "konrad/photos",
		AccessKey:      "test-key",
		SecretKey:      "test-secret",
		ForcePathStyle: true,
		ThumbsOnly:     true,
		HTTPClient:     mockS3.Client(),
	}

	// First sync: uploads chunk, thumb, and manifest (skips full video).
	res1, err := Sync(context.Background(), cfg)
	if err != nil {
		t.Fatalf("first Sync failed: %v", err)
	}
	if res1.Uploaded != 3 || res1.SkippedFull != 1 {
		t.Fatalf("expected 3 uploaded and 1 skippedFull, got %+v", res1)
	}
	// Manifest must be uploaded last.
	if !strings.HasSuffix(putPaths[len(putPaths)-1], "/manifest.json") {
		t.Fatalf("expected manifest.json uploaded last, got order: %v", putPaths)
	}

	// Second sync: everything unchanged, 0 uploaded, 3 skipped from SHA-256 cache.
	res2, err := Sync(context.Background(), cfg)
	if err != nil {
		t.Fatalf("second Sync failed: %v", err)
	}
	if res2.Uploaded != 0 || res2.SkippedCached != 3 {
		t.Fatalf("expected 0 uploaded and 3 cached on second sync, got %+v", res2)
	}
}
