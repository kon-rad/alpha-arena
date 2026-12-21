package agdl

import (
	"testing"
)

func TestWriteLoadValidateDataset(t *testing.T) {
	dir := t.TempDir()

	items := []Item{
		{
			ID:          "it_2",
			Timestamp:   "2026-12-05T14:00:00Z",
			TimestampMs: 1796479200000,
			Geometry:    Geometry{Type: "Point", Coordinates: []float64{139.7016, 35.6595, 42.0}},
			Title:       "Shibuya",
			Media:       &Media{Type: "image", MimeType: "image/jpeg", ThumbURL: "media/thumbs/it_2.jpg"},
		},
		{
			ID:          "it_1",
			Timestamp:   "2026-11-14T08:41:22Z",
			TimestampMs: 1794645682000,
			Geometry:    Geometry{Type: "Point", Coordinates: []float64{-122.4194, 37.7749}},
			Title:       "San Francisco",
		},
		{
			ID:          "it_3",
			Timestamp:   "2026-12-10T09:00:00Z",
			TimestampMs: 1796893200000,
			Geometry:    Geometry{Type: "Point", Coordinates: []float64{2.3522, 48.8566}},
			Title:       "Paris",
			Media:       &Media{Type: "video", MimeType: "video/mp4"},
		},
	}

	m := Manifest{
		SourceID: "test-photos",
		Name:     "Test Photos",
		Kind:     "media-photos",
	}

	written, err := WriteDataset(dir, m, items)
	if err != nil {
		t.Fatalf("WriteDataset failed: %v", err)
	}

	if written.SpecVersion != SpecVersion {
		t.Fatalf("expected specVersion %s, got %s", SpecVersion, written.SpecVersion)
	}
	if written.ItemCount != 3 {
		t.Fatalf("expected 3 items, got %d", written.ItemCount)
	}
	if len(written.Chunks) != 2 {
		t.Fatalf("expected 2 monthly chunks (2026-11, 2026-12), got %d", len(written.Chunks))
	}
	if written.Chunks[0].ID != "2026-11" || written.Chunks[0].Count != 1 {
		t.Fatalf("unexpected first chunk: %+v", written.Chunks[0])
	}
	if written.Chunks[1].ID != "2026-12" || written.Chunks[1].Count != 2 {
		t.Fatalf("unexpected second chunk: %+v", written.Chunks[1])
	}
	if written.TimeRange == nil || written.TimeRange.Start != "2026-11-14T08:41:22Z" || written.TimeRange.End != "2026-12-10T09:00:00Z" {
		t.Fatalf("unexpected timeRange: %+v", written.TimeRange)
	}
	if len(written.Bounds) != 4 || written.Bounds[0] != -122.4194 || written.Bounds[1] != 35.6595 || written.Bounds[2] != 139.7016 || written.Bounds[3] != 48.8566 {
		t.Fatalf("unexpected bounds: %+v", written.Bounds)
	}
	if !written.Capabilities.Thumbnails || !written.Capabilities.Video {
		t.Fatalf("expected thumbnails and video capabilities to be true: %+v", written.Capabilities)
	}

	valRes, err := ValidateDatasetDir(dir)
	if err != nil {
		t.Fatalf("ValidateDatasetDir failed: %v", err)
	}
	if !valRes.Valid {
		t.Fatalf("expected valid dataset, got errors: %v", valRes.Errors)
	}

	loadedM, loadedItems, err := LoadDataset(dir)
	if err != nil {
		t.Fatalf("LoadDataset failed: %v", err)
	}
	if loadedM.SourceID != "test-photos" || len(loadedItems) != 3 {
		t.Fatalf("unexpected loaded dataset: source=%s items=%d", loadedM.SourceID, len(loadedItems))
	}
	// Verify chronological sort order.
	if loadedItems[0].ID != "it_1" || loadedItems[1].ID != "it_2" || loadedItems[2].ID != "it_3" {
		t.Fatalf("items not sorted chronologically: %s, %s, %s", loadedItems[0].ID, loadedItems[1].ID, loadedItems[2].ID)
	}
}

func TestValidationErrors(t *testing.T) {
	badManifest := &Manifest{
		SpecVersion: "agdl/9.9",
		ItemCount:   -1,
		Bounds:      []float64{-200, 100, 0, 0},
		DefaultPlayerConfig: &PlayerConfig{
			RenderStyle:    "hologram",
			CameraPriority: 999,
		},
	}
	errs := ValidateManifest(badManifest)
	if len(errs) < 5 {
		t.Fatalf("expected multiple manifest validation errors, got %d: %v", len(errs), errs)
	}

	badItem := &Item{
		ID:        "",
		Timestamp: "not-a-date",
		Geometry:  Geometry{Type: "Polygon", Coordinates: []float64{250, -95}},
		Media:     &Media{Type: "audio"},
	}
	iErrs := ValidateItem(badItem)
	if len(iErrs) < 4 {
		t.Fatalf("expected multiple item validation errors, got %d: %v", len(iErrs), iErrs)
	}

	if _, err := LoadChunk(t.TempDir(), "../evil"); err == nil {
		t.Fatal("expected path traversal rejection in LoadChunk")
	}
}
