package agdl

import (
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

const mediaMapFilename = ".arena-media-map.json"

// MediaSourceMap records local filesystem paths for item full-resolution media
// so `arena-data serve` can stream originals directly without duplicating large libraries.
type MediaSourceMap struct {
	FullPaths  map[string]string `json:"fullPaths"`
	ThumbPaths map[string]string `json:"thumbPaths,omitempty"`
}

// WriteDataset sorts items chronologically, partitions them into monthly chunks/YYYY-MM.json files,
// computes timeRange, bounds, and itemCount, and writes manifest.json into outputDir.
func WriteDataset(outputDir string, manifest Manifest, items []Item) (*Manifest, error) {
	if err := os.MkdirAll(filepath.Join(outputDir, "chunks"), 0o755); err != nil {
		return nil, fmt.Errorf("create chunks dir: %w", err)
	}

	// Copy and sort items chronologically.
	sorted := make([]Item, len(items))
	copy(sorted, items)
	for i := range sorted {
		if sorted[i].TimestampMs == 0 && sorted[i].Timestamp != "" {
			if t, err := time.Parse(time.RFC3339, sorted[i].Timestamp); err == nil {
				sorted[i].TimestampMs = t.UnixMilli()
			}
		} else if sorted[i].Timestamp == "" && sorted[i].TimestampMs != 0 {
			sorted[i].Timestamp = time.UnixMilli(sorted[i].TimestampMs).UTC().Format(time.RFC3339)
		}
	}
	sort.Slice(sorted, func(i, j int) bool {
		if sorted[i].TimestampMs != sorted[j].TimestampMs {
			return sorted[i].TimestampMs < sorted[j].TimestampMs
		}
		return sorted[i].ID < sorted[j].ID
	})

	// Partition into monthly buckets (YYYY-MM in UTC).
	type bucket struct {
		id    string
		items []Item
	}
	bucketMap := make(map[string]*bucket)
	var bucketOrder []string

	minLon, minLat := math.Inf(1), math.Inf(1)
	maxLon, maxLat := math.Inf(-1), math.Inf(-1)
	hasBounds := false
	hasThumbs := false
	hasVideo := false

	for _, it := range sorted {
		t := time.UnixMilli(it.TimestampMs).UTC()
		cid := t.Format("2006-01")
		b, ok := bucketMap[cid]
		if !ok {
			b = &bucket{id: cid}
			bucketMap[cid] = b
			bucketOrder = append(bucketOrder, cid)
		}
		b.items = append(b.items, it)

		if len(it.Geometry.Coordinates) >= 2 {
			lon, lat := it.Geometry.Coordinates[0], it.Geometry.Coordinates[1]
			if lon < minLon {
				minLon = lon
			}
			if lon > maxLon {
				maxLon = lon
			}
			if lat < minLat {
				minLat = lat
			}
			if lat > maxLat {
				maxLat = lat
			}
			hasBounds = true
		}
		if it.Media != nil {
			if it.Media.ThumbURL != "" {
				hasThumbs = true
			}
			if it.Media.Type == "video" {
				hasVideo = true
			}
		}
	}
	sort.Strings(bucketOrder)

	if manifest.SpecVersion == "" {
		manifest.SpecVersion = SpecVersion
	}
	if manifest.SourceID == "" {
		manifest.SourceID = "local-dataset"
	}
	if manifest.Name == "" {
		manifest.Name = manifest.SourceID
	}
	if manifest.Kind == "" {
		manifest.Kind = "geo-events"
	}
	manifest.GeneratedAt = time.Now().UTC().Format(time.RFC3339)
	manifest.ItemCount = len(sorted)
	manifest.Capabilities.Chunks = true
	manifest.Capabilities.TimeRangeQuery = true
	manifest.Capabilities.BBoxQuery = true
	if hasThumbs {
		manifest.Capabilities.Thumbnails = true
	}
	if hasVideo {
		manifest.Capabilities.Video = true
	}
	if manifest.Endpoints == nil {
		manifest.Endpoints = &Endpoints{
			Items:         "/v1/items",
			ChunkTemplate: "/v1/chunks/{chunkId}.json",
			Health:        "/v1/health",
		}
	}
	if manifest.DefaultPlayerConfig == nil {
		manifest.DefaultPlayerConfig = DefaultPlayerConfig()
	}

	if len(sorted) > 0 {
		manifest.TimeRange = &TimeRange{
			Start: sorted[0].Timestamp,
			End:   sorted[len(sorted)-1].Timestamp,
		}
	} else {
		manifest.TimeRange = nil
	}
	if hasBounds {
		manifest.Bounds = []float64{minLon, minLat, maxLon, maxLat}
	} else {
		manifest.Bounds = nil
	}

	chunks := make([]ChunkRef, 0, len(bucketOrder))
	for _, cid := range bucketOrder {
		b := bucketMap[cid]
		relPath := "chunks/" + cid + ".json"
		cf := ChunkFile{
			SpecVersion: SpecVersion,
			SourceID:    manifest.SourceID,
			ChunkID:     cid,
			Count:       len(b.items),
			Items:       b.items,
		}
		if err := writeJSONFile(filepath.Join(outputDir, filepath.FromSlash(relPath)), cf); err != nil {
			return nil, fmt.Errorf("write chunk %s: %w", cid, err)
		}
		chunks = append(chunks, ChunkRef{
			ID:    cid,
			Start: b.items[0].Timestamp,
			End:   b.items[len(b.items)-1].Timestamp,
			Count: len(b.items),
			Path:  relPath,
		})
	}
	manifest.Chunks = chunks

	if err := writeJSONFile(filepath.Join(outputDir, "manifest.json"), manifest); err != nil {
		return nil, fmt.Errorf("write manifest.json: %w", err)
	}

	return &manifest, nil
}

// LoadManifest reads and decodes manifest.json from an AGDL dataset directory.
func LoadManifest(dir string) (*Manifest, error) {
	data, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
	if err != nil {
		return nil, fmt.Errorf("read manifest.json: %w", err)
	}
	var m Manifest
	if err := json.Unmarshal(data, &m); err != nil {
		return nil, fmt.Errorf("decode manifest.json: %w", err)
	}
	return &m, nil
}

// LoadChunk reads a single chunk by chunkId (e.g. "2026-12") from an AGDL dataset directory.
func LoadChunk(dir, chunkID string) (*ChunkFile, error) {
	if strings.Contains(chunkID, "/") || strings.Contains(chunkID, "\\") || strings.Contains(chunkID, "..") {
		return nil, fmt.Errorf("invalid chunkId %q", chunkID)
	}
	return loadChunkFile(filepath.Join(dir, "chunks", chunkID+".json"))
}

func loadChunkFile(path string) (*ChunkFile, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var cf ChunkFile
	if err := json.Unmarshal(data, &cf); err != nil {
		return nil, fmt.Errorf("decode %s: %w", filepath.Base(path), err)
	}
	return &cf, nil
}

// LoadDataset loads the manifest and all chunk items from an AGDL dataset directory.
func LoadDataset(dir string) (*Manifest, []Item, error) {
	m, err := LoadManifest(dir)
	if err != nil {
		return nil, nil, err
	}
	items := make([]Item, 0, m.ItemCount)
	for _, ref := range m.Chunks {
		cf, err := loadChunkFile(filepath.Join(dir, filepath.FromSlash(ref.Path)))
		if err != nil {
			return nil, nil, fmt.Errorf("load chunk %s: %w", ref.ID, err)
		}
		items = append(items, cf.Items...)
	}
	return m, items, nil
}

// SaveMediaMap persists the local source path index for `serve` mode.
func SaveMediaMap(dir string, mm *MediaSourceMap) error {
	if mm == nil {
		return nil
	}
	return writeJSONFile(filepath.Join(dir, mediaMapFilename), mm)
}

// LoadMediaMap loads the optional local source path index if present.
func LoadMediaMap(dir string) (*MediaSourceMap, error) {
	data, err := os.ReadFile(filepath.Join(dir, mediaMapFilename))
	if err != nil {
		if os.IsNotExist(err) {
			return &MediaSourceMap{FullPaths: map[string]string{}, ThumbPaths: map[string]string{}}, nil
		}
		return nil, err
	}
	var mm MediaSourceMap
	if err := json.Unmarshal(data, &mm); err != nil {
		return nil, err
	}
	if mm.FullPaths == nil {
		mm.FullPaths = map[string]string{}
	}
	if mm.ThumbPaths == nil {
		mm.ThumbPaths = map[string]string{}
	}
	return &mm, nil
}

func writeJSONFile(path string, v any) error {
	data, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	tmp := path + ".tmp"
	if err := os.WriteFile(tmp, data, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, path)
}
