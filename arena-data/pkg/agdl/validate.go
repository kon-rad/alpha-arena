package agdl

import (
	"fmt"
	"math"
	"path/filepath"
	"strings"
	"time"
)

// ValidationResult summarizes schema and integrity checks for an AGDL v1 dataset directory.
type ValidationResult struct {
	Valid       bool     `json:"valid"`
	SpecVersion string   `json:"specVersion"`
	SourceID    string   `json:"sourceId"`
	ItemCount   int      `json:"itemCount"`
	ChunkCount  int      `json:"chunkCount"`
	Errors      []string `json:"errors"`
	Warnings    []string `json:"warnings"`
}

var (
	validRenderStyles = map[string]bool{
		"thumbnail-pin": true, "dot": true, "icon": true, "path": true,
	}
	validPinSizes = map[string]bool{
		"sm": true, "md": true, "lg": true,
	}
	validPersistences = map[string]bool{
		"stay": true, "fade": true, "window": true,
	}
	validCameraBehaviors = map[string]bool{
		"center": true, "fly-to": true, "none": true,
	}
	validPopEffects = map[string]bool{
		"scale-pop": true, "pulse": true, "preview-card": true, "none": true,
	}
	validVideoAutoplays = map[string]bool{
		"click-only": true, "muted-preview": true, "pause-and-play": true,
	}
	validMediaTypes = map[string]bool{
		"image": true, "video": true, "none": true,
	}
)

// ValidateManifest checks a Manifest against the agdl/1.0 contract and returns all validation errors.
func ValidateManifest(m *Manifest) []string {
	if m == nil {
		return []string{"manifest is nil"}
	}
	var errs []string

	if m.SpecVersion != SpecVersion {
		errs = append(errs, fmt.Sprintf("specVersion must be %q, got %q", SpecVersion, m.SpecVersion))
	}
	if strings.TrimSpace(m.SourceID) == "" {
		errs = append(errs, "sourceId is required")
	}
	if strings.TrimSpace(m.Name) == "" {
		errs = append(errs, "name is required")
	}
	if strings.TrimSpace(m.Kind) == "" {
		errs = append(errs, "kind is required")
	}
	if m.GeneratedAt != "" {
		if _, err := time.Parse(time.RFC3339, m.GeneratedAt); err != nil {
			errs = append(errs, fmt.Sprintf("generatedAt must be RFC3339: %v", err))
		}
	} else {
		errs = append(errs, "generatedAt is required")
	}
	if m.ItemCount < 0 {
		errs = append(errs, fmt.Sprintf("itemCount must be >= 0, got %d", m.ItemCount))
	}
	if m.TimeRange != nil {
		startT, err1 := time.Parse(time.RFC3339, m.TimeRange.Start)
		endT, err2 := time.Parse(time.RFC3339, m.TimeRange.End)
		if err1 != nil {
			errs = append(errs, fmt.Sprintf("timeRange.start must be RFC3339: %v", err1))
		}
		if err2 != nil {
			errs = append(errs, fmt.Sprintf("timeRange.end must be RFC3339: %v", err2))
		}
		if err1 == nil && err2 == nil && endT.Before(startT) {
			errs = append(errs, "timeRange.end must not be before timeRange.start")
		}
	}
	if len(m.Bounds) > 0 {
		if len(m.Bounds) != 4 {
			errs = append(errs, fmt.Sprintf("bounds must have 4 elements [west,south,east,north], got %d", len(m.Bounds)))
		} else {
			w, s, e, n := m.Bounds[0], m.Bounds[1], m.Bounds[2], m.Bounds[3]
			if w < -180 || w > 180 || e < -180 || e > 180 {
				errs = append(errs, fmt.Sprintf("bounds longitudes out of range [-180,180]: [%v, %v]", w, e))
			}
			if s < -90 || s > 90 || n < -90 || n > 90 {
				errs = append(errs, fmt.Sprintf("bounds latitudes out of range [-90,90]: [%v, %v]", s, n))
			}
			if s > n {
				errs = append(errs, fmt.Sprintf("bounds south (%v) > north (%v)", s, n))
			}
		}
	}
	for i, c := range m.Chunks {
		if strings.TrimSpace(c.ID) == "" {
			errs = append(errs, fmt.Sprintf("chunks[%d].id is required", i))
		}
		if strings.TrimSpace(c.Path) == "" {
			errs = append(errs, fmt.Sprintf("chunks[%d].path is required", i))
		}
		if c.Count < 0 {
			errs = append(errs, fmt.Sprintf("chunks[%d].count must be >= 0", i))
		}
	}
	if m.DefaultPlayerConfig != nil {
		errs = append(errs, ValidatePlayerConfig(m.DefaultPlayerConfig)...)
	}

	return errs
}

// ValidatePlayerConfig checks a PlayerConfig against allowed AGDL v1 enum values and bounds.
func ValidatePlayerConfig(cfg *PlayerConfig) []string {
	if cfg == nil {
		return nil
	}
	var errs []string
	if cfg.RenderStyle != "" && !validRenderStyles[cfg.RenderStyle] {
		errs = append(errs, fmt.Sprintf("defaultPlayerConfig.renderStyle %q is invalid", cfg.RenderStyle))
	}
	if cfg.PinSize != "" && !validPinSizes[cfg.PinSize] {
		errs = append(errs, fmt.Sprintf("defaultPlayerConfig.pinSize %q is invalid", cfg.PinSize))
	}
	if cfg.Persistence != "" && !validPersistences[cfg.Persistence] {
		errs = append(errs, fmt.Sprintf("defaultPlayerConfig.persistence %q is invalid", cfg.Persistence))
	}
	if cfg.CameraBehavior != "" && !validCameraBehaviors[cfg.CameraBehavior] {
		errs = append(errs, fmt.Sprintf("defaultPlayerConfig.cameraBehavior %q is invalid", cfg.CameraBehavior))
	}
	if cfg.CameraPriority < 0 || cfg.CameraPriority > 100 {
		errs = append(errs, fmt.Sprintf("defaultPlayerConfig.cameraPriority %d must be in [0, 100]", cfg.CameraPriority))
	}
	if cfg.PopEffect != "" && !validPopEffects[cfg.PopEffect] {
		errs = append(errs, fmt.Sprintf("defaultPlayerConfig.popEffect %q is invalid", cfg.PopEffect))
	}
	if cfg.VideoAutoplay != "" && !validVideoAutoplays[cfg.VideoAutoplay] {
		errs = append(errs, fmt.Sprintf("defaultPlayerConfig.videoAutoplay %q is invalid", cfg.VideoAutoplay))
	}
	if cfg.MaxVisiblePins < 0 {
		errs = append(errs, fmt.Sprintf("defaultPlayerConfig.maxVisiblePins %d must be >= 0", cfg.MaxVisiblePins))
	}
	return errs
}

// ValidateItem checks an individual temporal geo-item against the agdl/1.0 contract.
func ValidateItem(item *Item) []string {
	if item == nil {
		return []string{"item is nil"}
	}
	var errs []string

	if strings.TrimSpace(item.ID) == "" {
		errs = append(errs, "item.id is required")
	}
	if strings.TrimSpace(item.Timestamp) == "" {
		errs = append(errs, fmt.Sprintf("item %q: timestamp is required", item.ID))
	} else if _, err := time.Parse(time.RFC3339, item.Timestamp); err != nil {
		errs = append(errs, fmt.Sprintf("item %q: timestamp must be RFC3339: %v", item.ID, err))
	}
	if item.TimestampMs == 0 && item.Timestamp != "" {
		// Allow epoch 0 only if timestamp is actually 1970-01-01T00:00:00Z
		if t, err := time.Parse(time.RFC3339, item.Timestamp); err == nil && t.UnixMilli() != 0 {
			errs = append(errs, fmt.Sprintf("item %q: timestampMs does not match timestamp", item.ID))
		}
	}
	if item.Geometry.Type != "Point" {
		errs = append(errs, fmt.Sprintf("item %q: geometry.type must be \"Point\", got %q", item.ID, item.Geometry.Type))
	}
	if len(item.Geometry.Coordinates) < 2 || len(item.Geometry.Coordinates) > 3 {
		errs = append(errs, fmt.Sprintf("item %q: geometry.coordinates must have 2 or 3 numbers [lon, lat(, alt)]", item.ID))
	} else {
		lon := item.Geometry.Coordinates[0]
		lat := item.Geometry.Coordinates[1]
		if math.IsNaN(lon) || math.IsInf(lon, 0) || lon < -180 || lon > 180 {
			errs = append(errs, fmt.Sprintf("item %q: longitude %v out of range [-180, 180]", item.ID, lon))
		}
		if math.IsNaN(lat) || math.IsInf(lat, 0) || lat < -90 || lat > 90 {
			errs = append(errs, fmt.Sprintf("item %q: latitude %v out of range [-90, 90]", item.ID, lat))
		}
	}
	if item.Media != nil {
		if !validMediaTypes[item.Media.Type] {
			errs = append(errs, fmt.Sprintf("item %q: media.type %q is invalid", item.ID, item.Media.Type))
		}
	}

	return errs
}

// ValidateDatasetDir loads a dataset directory and validates manifest, chunk consistency, and every item.
func ValidateDatasetDir(dir string) (*ValidationResult, error) {
	manifest, err := LoadManifest(dir)
	if err != nil {
		return nil, err
	}

	res := &ValidationResult{
		SpecVersion: manifest.SpecVersion,
		SourceID:    manifest.SourceID,
		ItemCount:   manifest.ItemCount,
		ChunkCount:  len(manifest.Chunks),
		Errors:      []string{},
		Warnings:    []string{},
	}

	res.Errors = append(res.Errors, ValidateManifest(manifest)...)

	totalItems := 0
	seenIDs := make(map[string]bool)

	for _, ref := range manifest.Chunks {
		chunkPath := filepath.Join(dir, filepath.FromSlash(ref.Path))
		cf, err := loadChunkFile(chunkPath)
		if err != nil {
			res.Errors = append(res.Errors, fmt.Sprintf("chunk %q (%s): %v", ref.ID, ref.Path, err))
			continue
		}
		if cf.SpecVersion != "" && cf.SpecVersion != SpecVersion {
			res.Errors = append(res.Errors, fmt.Sprintf("chunk %q: specVersion %q != %q", ref.ID, cf.SpecVersion, SpecVersion))
		}
		if len(cf.Items) != ref.Count {
			res.Errors = append(res.Errors, fmt.Sprintf("chunk %q: manifest count %d != actual %d", ref.ID, ref.Count, len(cf.Items)))
		}
		for idx := range cf.Items {
			it := &cf.Items[idx]
			if seenIDs[it.ID] {
				res.Warnings = append(res.Warnings, fmt.Sprintf("duplicate item id %q in chunk %q", it.ID, ref.ID))
			}
			seenIDs[it.ID] = true
			if itemErrs := ValidateItem(it); len(itemErrs) > 0 {
				res.Errors = append(res.Errors, itemErrs...)
			}
		}
		totalItems += len(cf.Items)
	}

	if totalItems != manifest.ItemCount {
		res.Errors = append(res.Errors, fmt.Sprintf("manifest.itemCount (%d) != sum of chunk items (%d)", manifest.ItemCount, totalItems))
	}

	res.Valid = len(res.Errors) == 0
	return res, nil
}
