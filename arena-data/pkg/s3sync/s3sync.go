package s3sync

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const syncStateFilename = ".s3-sync-state.json"

// Config configures an S3-compatible upload of an AGDL v1 dataset directory.
type Config struct {
	Dir            string
	Bucket         string
	Endpoint       string // e.g. https://<account>.r2.cloudflarestorage.com or https://s3.us-east-1.amazonaws.com
	Region         string // default "auto" or "us-east-1"
	Prefix         string // optional key prefix inside bucket
	AccessKey      string
	SecretKey      string
	ForcePathStyle bool
	ThumbsOnly     bool
	DryRun         bool
	HTTPClient     *http.Client
}

// SyncResult summarizes the files uploaded or skipped during an S3 sync.
type SyncResult struct {
	Bucket         string   `json:"bucket"`
	Endpoint       string   `json:"endpoint"`
	Prefix         string   `json:"prefix"`
	DryRun         bool     `json:"dryRun"`
	ThumbsOnly     bool     `json:"thumbsOnly"`
	TotalFiles     int      `json:"totalFiles"`
	Uploaded       int      `json:"uploaded"`
	SkippedCached  int      `json:"skippedCached"`
	SkippedFull    int      `json:"skippedFull"`
	BytesUploaded  int64    `json:"bytesUploaded"`
	UploadedKeys   []string `json:"uploadedKeys,omitempty"`
}

type syncState struct {
	Bucket   string            `json:"bucket"`
	Prefix   string            `json:"prefix"`
	Endpoint string            `json:"endpoint"`
	Hashes   map[string]string `json:"hashes"`
}

// Sync walks cfg.Dir and uploads manifest.json, chunks/*.json, and media assets to the S3-compatible bucket.
func Sync(ctx context.Context, cfg Config) (*SyncResult, error) {
	if cfg.Dir == "" {
		return nil, errors.New("dataset directory is required")
	}
	if cfg.Bucket == "" {
		return nil, errors.New("S3 bucket is required")
	}
	if cfg.Region == "" {
		cfg.Region = "auto"
	}
	if cfg.Endpoint == "" {
		region := cfg.Region
		if region == "auto" {
			region = "us-east-1"
		}
		cfg.Endpoint = fmt.Sprintf("https://s3.%s.amazonaws.com", region)
	}
	if !cfg.DryRun && (cfg.AccessKey == "" || cfg.SecretKey == "") {
		return nil, errors.New("access key and secret key are required (pass --access-key/--secret-key or set AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY)")
	}

	client := cfg.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 60 * time.Second}
	}

	state := loadSyncState(cfg.Dir, cfg.Bucket, cfg.Prefix, cfg.Endpoint)

	type fileEntry struct {
		absPath string
		relPath string
		size    int64
	}
	var files []fileEntry
	skippedFull := 0

	err := filepath.WalkDir(cfg.Dir, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if d.IsDir() {
			return nil
		}
		base := d.Name()
		// Skip internal dotfiles (.s3-sync-state.json, .arena-media-map.json, .DS_Store).
		if strings.HasPrefix(base, ".") {
			return nil
		}
		rel, err := filepath.Rel(cfg.Dir, p)
		if err != nil {
			return err
		}
		relSlash := filepath.ToSlash(rel)

		if cfg.ThumbsOnly && strings.HasPrefix(relSlash, "media/full/") {
			skippedFull++
			return nil
		}

		info, err := d.Info()
		if err != nil {
			return err
		}
		files = append(files, fileEntry{
			absPath: p,
			relPath: relSlash,
			size:    info.Size(),
		})
		return nil
	})
	if err != nil {
		return nil, fmt.Errorf("walk dataset dir: %w", err)
	}

	// Upload media & chunks before manifest.json so manifest always points to uploaded objects.
	sort.Slice(files, func(i, j int) bool {
		if files[i].relPath == "manifest.json" {
			return false
		}
		if files[j].relPath == "manifest.json" {
			return true
		}
		return files[i].relPath < files[j].relPath
	})

	res := &SyncResult{
		Bucket:      cfg.Bucket,
		Endpoint:    cfg.Endpoint,
		Prefix:      strings.Trim(cfg.Prefix, "/"),
		DryRun:      cfg.DryRun,
		ThumbsOnly:  cfg.ThumbsOnly,
		TotalFiles:  len(files),
		SkippedFull: skippedFull,
	}

	for _, fe := range files {
		if ctx.Err() != nil {
			return res, ctx.Err()
		}
		data, err := os.ReadFile(fe.absPath)
		if err != nil {
			return res, fmt.Errorf("read %s: %w", fe.relPath, err)
		}
		sum := sha256.Sum256(data)
		hashHex := hex.EncodeToString(sum[:])

		objectKey := fe.relPath
		if res.Prefix != "" {
			objectKey = res.Prefix + "/" + fe.relPath
		}

		if prev, ok := state.Hashes[objectKey]; ok && prev == hashHex {
			res.SkippedCached++
			continue
		}

		if cfg.DryRun {
			res.Uploaded++
			res.BytesUploaded += int64(len(data))
			res.UploadedKeys = append(res.UploadedKeys, objectKey)
			continue
		}

		if err := putObject(ctx, client, cfg, objectKey, data, hashHex); err != nil {
			return res, fmt.Errorf("upload %s: %w", objectKey, err)
		}

		state.Hashes[objectKey] = hashHex
		res.Uploaded++
		res.BytesUploaded += int64(len(data))
		res.UploadedKeys = append(res.UploadedKeys, objectKey)
	}

	if !cfg.DryRun {
		_ = saveSyncState(cfg.Dir, state)
	}

	return res, nil
}

func putObject(ctx context.Context, client *http.Client, cfg Config, objectKey string, payload []byte, payloadSHA256 string) error {
	targetURL, err := buildObjectURL(cfg.Endpoint, cfg.Bucket, objectKey, cfg.ForcePathStyle)
	if err != nil {
		return err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPut, targetURL, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.ContentLength = int64(len(payload))
	req.Header.Set("Content-Type", detectContentType(objectKey))
	if strings.HasSuffix(objectKey, "manifest.json") {
		req.Header.Set("Cache-Control", "no-cache")
	} else if strings.Contains(objectKey, "media/") {
		req.Header.Set("Cache-Control", "public, max-age=31536000, immutable")
	}

	SignV4Request(req, payloadSHA256, cfg.AccessKey, cfg.SecretKey, cfg.Region, "s3", time.Now().UTC())

	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 1024))
		return fmt.Errorf("S3 PUT HTTP %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	return nil
}

// BuildObjectURL constructs either path-style (endpoint/bucket/key) or virtual-hosted-style URLs.
func buildObjectURL(endpoint, bucket, objectKey string, forcePathStyle bool) (string, error) {
	u, err := url.Parse(strings.TrimRight(endpoint, "/"))
	if err != nil {
		return "", fmt.Errorf("invalid endpoint %q: %w", endpoint, err)
	}
	if u.Scheme == "" || u.Host == "" {
		return "", fmt.Errorf("endpoint %q must include scheme and host", endpoint)
	}

	cleanKey := strings.TrimLeft(objectKey, "/")
	// Default to path-style for custom endpoints (R2, MinIO, B2, localhost) or when explicitly requested.
	usePathStyle := forcePathStyle || !strings.HasSuffix(strings.ToLower(u.Hostname()), ".amazonaws.com")
	if usePathStyle {
		u.Path = "/" + path.Join(bucket, cleanKey)
	} else {
		u.Host = bucket + "." + u.Host
		u.Path = "/" + cleanKey
	}
	return u.String(), nil
}

// SignV4Request signs an HTTP request in-place with AWS Signature Version 4 (AWS4-HMAC-SHA256).
func SignV4Request(req *http.Request, payloadSHA256, accessKey, secretKey, region, service string, now time.Time) {
	now = now.UTC()
	amzDate := now.Format("20060102T150405Z")
	dateStamp := now.Format("20060102")

	host := req.Host
	if host == "" {
		host = req.URL.Host
	}
	req.Header.Set("Host", host)
	req.Header.Set("X-Amz-Date", amzDate)
	req.Header.Set("X-Amz-Content-Sha256", payloadSHA256)

	// Canonical headers (sorted lowercase).
	headerKeys := []string{"host", "x-amz-content-sha256", "x-amz-date"}
	if ct := req.Header.Get("Content-Type"); ct != "" {
		headerKeys = append(headerKeys, "content-type")
	}
	sort.Strings(headerKeys)

	var canonHeaders strings.Builder
	for _, k := range headerKeys {
		var val string
		if k == "host" {
			val = host
		} else {
			val = strings.TrimSpace(req.Header.Get(k))
		}
		canonHeaders.WriteString(k)
		canonHeaders.WriteByte(':')
		canonHeaders.WriteString(val)
		canonHeaders.WriteByte('\n')
	}
	signedHeaders := strings.Join(headerKeys, ";")

	canonURI := awsURIEncodePath(req.URL.Path)
	canonQuery := canonicalQueryString(req.URL.Query())

	canonicalRequest := strings.Join([]string{
		req.Method,
		canonURI,
		canonQuery,
		canonHeaders.String(),
		signedHeaders,
		payloadSHA256,
	}, "\n")

	crHash := sha256.Sum256([]byte(canonicalRequest))
	credentialScope := fmt.Sprintf("%s/%s/%s/aws4_request", dateStamp, region, service)
	stringToSign := strings.Join([]string{
		"AWS4-HMAC-SHA256",
		amzDate,
		credentialScope,
		hex.EncodeToString(crHash[:]),
	}, "\n")

	signingKey := deriveSigningKey(secretKey, dateStamp, region, service)
	sig := hmacSHA256(signingKey, []byte(stringToSign))

	authHeader := fmt.Sprintf(
		"AWS4-HMAC-SHA256 Credential=%s/%s, SignedHeaders=%s, Signature=%s",
		accessKey,
		credentialScope,
		signedHeaders,
		hex.EncodeToString(sig),
	)
	req.Header.Set("Authorization", authHeader)
}

func deriveSigningKey(secret, dateStamp, region, service string) []byte {
	kDate := hmacSHA256([]byte("AWS4"+secret), []byte(dateStamp))
	kRegion := hmacSHA256(kDate, []byte(region))
	kService := hmacSHA256(kRegion, []byte(service))
	return hmacSHA256(kService, []byte("aws4_request"))
}

func hmacSHA256(key, data []byte) []byte {
	h := hmac.New(sha256.New, key)
	h.Write(data)
	return h.Sum(nil)
}

func awsURIEncodePath(p string) string {
	if p == "" {
		return "/"
	}
	var b strings.Builder
	for i := 0; i < len(p); i++ {
		c := p[i]
		if (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') ||
			c == '-' || c == '_' || c == '.' || c == '~' || c == '/' {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

func canonicalQueryString(q url.Values) string {
	if len(q) == 0 {
		return ""
	}
	keys := make([]string, 0, len(q))
	for k := range q {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var parts []string
	for _, k := range keys {
		vals := append([]string(nil), q[k]...)
		sort.Strings(vals)
		for _, v := range vals {
			parts = append(parts, url.QueryEscape(k)+"="+url.QueryEscape(v))
		}
	}
	return strings.Join(parts, "&")
}

func detectContentType(key string) string {
	switch strings.ToLower(filepath.Ext(key)) {
	case ".json":
		return "application/json; charset=utf-8"
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".webp":
		return "image/webp"
	case ".png":
		return "image/png"
	case ".mp4", ".m4v":
		return "video/mp4"
	case ".mov":
		return "video/quicktime"
	default:
		return "application/octet-stream"
	}
}

func loadSyncState(dir, bucket, prefix, endpoint string) syncState {
	empty := syncState{
		Bucket:   bucket,
		Prefix:   strings.Trim(prefix, "/"),
		Endpoint: endpoint,
		Hashes:   map[string]string{},
	}
	data, err := os.ReadFile(filepath.Join(dir, syncStateFilename))
	if err != nil {
		return empty
	}
	var st syncState
	if err := json.Unmarshal(data, &st); err != nil {
		return empty
	}
	if st.Bucket != bucket || st.Prefix != empty.Prefix || st.Endpoint != endpoint {
		return empty
	}
	if st.Hashes == nil {
		st.Hashes = map[string]string{}
	}
	return st
}

func saveSyncState(dir string, st syncState) error {
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	return os.WriteFile(filepath.Join(dir, syncStateFilename), data, 0o644)
}
