package ingest

import (
	"bytes"
	"context"
	"encoding/binary"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"github.com/kon-rad/alphaarena/arena-data/pkg/agdl"
)

func TestTransformCSV(t *testing.T) {
	tmp := t.TempDir()
	csvPath := filepath.Join(tmp, "flights.csv")
	content := `lat,lon,time,title,caption,aircraft
37.7749,-122.4194,2026-10-01T10:00:00Z,SFO Departure,Morning flight,A350
35.6595,139.7016,2026-10-02T06:30:00Z,Tokyo Arrival,Landed at HND,A350
bad,coord,2026-10-03T00:00:00Z,Broken,Should skip,None
`
	if err := os.WriteFile(csvPath, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}

	outDir := filepath.Join(tmp, "out-csv")
	res, err := TransformTabular(TabularOptions{
		InputPath: csvPath,
		OutputDir: outDir,
		Name:      "Flight Log",
	})
	if err != nil {
		t.Fatalf("TransformTabular CSV failed: %v", err)
	}
	if res.IndexedItems != 2 || res.SkippedRows != 1 {
		t.Fatalf("expected 2 indexed / 1 skipped, got %d / %d", res.IndexedItems, res.SkippedRows)
	}

	val, err := agdl.ValidateDatasetDir(outDir)
	if err != nil || !val.Valid {
		t.Fatalf("CSV dataset invalid: err=%v errs=%v", err, val.Errors)
	}
}

func TestTransformGeoJSON(t *testing.T) {
	tmp := t.TempDir()
	gjPath := filepath.Join(tmp, "events.geojson")
	content := `{
  "type": "FeatureCollection",
  "features": [
    {
      "type": "Feature",
      "id": "ev-1",
      "geometry": { "type": "Point", "coordinates": [139.7016, 35.6595, 42] },
      "properties": { "timestamp": "2026-11-14T08:41:22Z", "title": "Shibuya", "place": "Tokyo" }
    }
  ]
}`
	if err := os.WriteFile(gjPath, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}

	outDir := filepath.Join(tmp, "out-gj")
	res, err := TransformTabular(TabularOptions{
		InputPath: gjPath,
		OutputDir: outDir,
	})
	if err != nil {
		t.Fatalf("TransformTabular GeoJSON failed: %v", err)
	}
	if res.IndexedItems != 1 {
		t.Fatalf("expected 1 item, got %d", res.IndexedItems)
	}
	val, err := agdl.ValidateDatasetDir(outDir)
	if err != nil || !val.Valid {
		t.Fatalf("GeoJSON dataset invalid: err=%v errs=%v", err, val.Errors)
	}
}

func TestTransformGPX(t *testing.T) {
	tmp := t.TempDir()
	gpxPath := filepath.Join(tmp, "run.gpx")
	content := `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1">
  <wpt lat="37.8199" lon="-122.4783">
    <ele>67.5</ele>
    <time>2026-09-10T07:00:00Z</time>
    <name>Golden Gate</name>
  </wpt>
  <trk>
    <name>Morning Run</name>
    <trkseg>
      <trkpt lat="37.8205" lon="-122.4790"><ele>68.0</ele><time>2026-09-10T07:05:00Z</time></trkpt>
      <trkpt lat="37.8212" lon="-122.4798"><ele>70.0</ele><time>2026-09-10T07:10:00Z</time></trkpt>
    </trkseg>
  </trk>
</gpx>`
	if err := os.WriteFile(gpxPath, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}

	outDir := filepath.Join(tmp, "out-gpx")
	res, err := TransformTabular(TabularOptions{
		InputPath: gpxPath,
		OutputDir: outDir,
	})
	if err != nil {
		t.Fatalf("TransformTabular GPX failed: %v", err)
	}
	if res.IndexedItems != 3 {
		t.Fatalf("expected 3 GPX items, got %d", res.IndexedItems)
	}
	if res.Manifest.DefaultPlayerConfig.RenderStyle != "path" {
		t.Fatalf("expected GPX default renderStyle=path, got %s", res.Manifest.DefaultPlayerConfig.RenderStyle)
	}
	val, err := agdl.ValidateDatasetDir(outDir)
	if err != nil || !val.Valid {
		t.Fatalf("GPX dataset invalid: err=%v errs=%v", err, val.Errors)
	}
}

func TestParseJPEGExifAndISO6709(t *testing.T) {
	// Test ISO6709 parser
	lat, lon, alt, hasAlt, ok := ParseISO6709("+35.6595+139.7016+042.0/")
	if !ok || !hasAlt || math.Abs(lat-35.6595) > 1e-4 || math.Abs(lon-139.7016) > 1e-4 || math.Abs(alt-42.0) > 1e-4 {
		t.Fatalf("ParseISO6709 unexpected: lat=%v lon=%v alt=%v hasAlt=%v ok=%v", lat, lon, alt, hasAlt, ok)
	}

	// Build a minimal synthetic JPEG containing a valid Little-Endian EXIF APP1 block
	// with DateTimeOriginal = "2026:11:14 08:41:22" and GPS = 35°39'34.2"N, 139°42'5.76"E.
	jpegBytes := buildSyntheticExifJPEG()
	meta, err := ParseJPEGExif(jpegBytes)
	if err != nil {
		t.Fatalf("ParseJPEGExif failed: %v", err)
	}
	if !meta.HasGPS {
		t.Fatal("expected HasGPS=true")
	}
	if math.Abs(meta.Lat-35.6595) > 0.001 || math.Abs(meta.Lon-139.7016) > 0.001 {
		t.Fatalf("unexpected GPS: lat=%v lon=%v", meta.Lat, meta.Lon)
	}
	if meta.Timestamp.Format("2006-01-02T15:04:05Z") != "2026-11-14T08:41:22Z" {
		t.Fatalf("unexpected timestamp: %v", meta.Timestamp)
	}
}

func TestIngestApplePhotosMockDB(t *testing.T) {
	if _, err := exec.LookPath("sqlite3"); err != nil {
		t.Skip("sqlite3 not installed")
	}

	tmp := t.TempDir()
	libDir := filepath.Join(tmp, "Mock.photoslibrary")
	if err := os.MkdirAll(filepath.Join(libDir, "database"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(libDir, "originals", "A"), 0o755); err != nil {
		t.Fatal(err)
	}
	// Create one local original file; leave the second asset cloud-only.
	origPath := filepath.Join(libDir, "originals", "A", "IMG_0001.jpg")
	if err := os.WriteFile(origPath, buildSyntheticExifJPEG(), 0o644); err != nil {
		t.Fatal(err)
	}

	dbPath := filepath.Join(libDir, "database", "Photos.sqlite")
	// Core Data timestamp for 2026-11-14T08:41:22Z = 1794645682 - 978307200 = 816338482
	sql := `
CREATE TABLE ZASSET (
  Z_PK INTEGER PRIMARY KEY,
  ZUUID TEXT,
  ZDIRECTORY TEXT,
  ZFILENAME TEXT,
  ZDATECREATED REAL,
  ZLATITUDE REAL,
  ZLONGITUDE REAL,
  ZKIND INTEGER,
  ZWIDTH INTEGER,
  ZHEIGHT INTEGER,
  ZDURATION REAL,
  ZFAVORITE INTEGER,
  ZTRASHEDSTATE INTEGER,
  ZHIDDEN INTEGER
);
CREATE TABLE ZADDITIONALASSETATTRIBUTES (
  ZASSET INTEGER,
  ZTITLE TEXT,
  ZORIGINALFILENAME TEXT
);
INSERT INTO ZASSET VALUES (1, 'UUID-LOCAL-1', 'A', 'IMG_0001.jpg', 816338482.0, 35.6595, 139.7016, 0, 4032, 3024, 0, 1, 0, 0);
INSERT INTO ZASSET VALUES (2, 'UUID-CLOUD-2', 'B', 'IMG_0002.jpg', 816339000.0, 37.7749, -122.4194, 0, 4032, 3024, 0, 0, 0, 0);
INSERT INTO ZASSET VALUES (3, 'UUID-NOGPS-3', 'A', 'IMG_0001.jpg', 816339500.0, -180.0, -180.0, 0, 4032, 3024, 0, 0, 0, 0);
INSERT INTO ZADDITIONALASSETATTRIBUTES VALUES (1, 'Shibuya Crossing', 'IMG_0001.jpg');
`
	cmd := exec.Command("sqlite3", dbPath, sql)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("create mock sqlite db: %v (%s)", err, string(out))
	}

	outDir := filepath.Join(tmp, "out-photos")
	res, err := IngestApplePhotos(context.Background(), ApplePhotosOptions{
		LibraryPath:    libDir,
		OutputDir:      outDir,
		GenerateThumbs: false,
	})
	if err != nil {
		t.Fatalf("IngestApplePhotos failed: %v", err)
	}
	if res.IndexedItems != 1 || res.CloudOnlySkipped != 1 {
		t.Fatalf("expected 1 indexed and 1 cloud-only skipped, got indexed=%d cloudSkipped=%d", res.IndexedItems, res.CloudOnlySkipped)
	}

	val, err := agdl.ValidateDatasetDir(outDir)
	if err != nil || !val.Valid {
		t.Fatalf("Apple Photos dataset invalid: err=%v errs=%v", err, val.Errors)
	}
}

func buildSyntheticExifJPEG() []byte {
	var tiff bytes.Buffer
	bo := binary.LittleEndian

	// Header (8 bytes): II, 42, IFD0 offset = 8
	tiff.WriteString("II")
	_ = binary.Write(&tiff, bo, uint16(42))
	_ = binary.Write(&tiff, bo, uint32(8))

	// IFD0 at offset 8: 2 entries (ExifIFD=0x8769, GPSIFD=0x8825)
	// Size = 2 + 2*12 + 4 = 30 -> ends at 38
	exifIFDOff := uint32(38)
	// ExifIFD at 38: 1 entry (DateTimeOriginal=0x9003) -> size 2 + 12 + 4 = 18 -> ends at 56
	dateStrOff := uint32(56) // "2026:11:14 08:41:22\x00" = 20 bytes -> ends at 76
	gpsIFDOff := uint32(76)
	// GPSIFD at 76: 4 entries (LatRef, Lat, LonRef, Lon) -> size 2 + 4*12 + 4 = 54 -> ends at 130
	latRatsOff := uint32(130) // 24 bytes -> ends at 154
	lonRatsOff := uint32(154) // 24 bytes -> ends at 178

	writeIFDEntry := func(tag, typ uint16, count, val uint32) {
		_ = binary.Write(&tiff, bo, tag)
		_ = binary.Write(&tiff, bo, typ)
		_ = binary.Write(&tiff, bo, count)
		_ = binary.Write(&tiff, bo, val)
	}

	// IFD0
	_ = binary.Write(&tiff, bo, uint16(2))
	writeIFDEntry(0x8769, 4, 1, exifIFDOff)
	writeIFDEntry(0x8825, 4, 1, gpsIFDOff)
	_ = binary.Write(&tiff, bo, uint32(0))

	// ExifIFD
	_ = binary.Write(&tiff, bo, uint16(1))
	writeIFDEntry(0x9003, 2, 20, dateStrOff)
	_ = binary.Write(&tiff, bo, uint32(0))

	// DateTimeOriginal value (20 bytes)
	tiff.WriteString("2026:11:14 08:41:22\x00")

	// GPSIFD
	_ = binary.Write(&tiff, bo, uint16(4))
	writeIFDEntry(0x0001, 2, 2, uint32('N'))
	writeIFDEntry(0x0002, 5, 3, latRatsOff)
	writeIFDEntry(0x0003, 2, 2, uint32('E'))
	writeIFDEntry(0x0004, 5, 3, lonRatsOff)
	_ = binary.Write(&tiff, bo, uint32(0))

	// Lat: 35° 39' 34.2" = 35.6595
	for _, r := range [][2]uint32{{35, 1}, {39, 1}, {342, 10}} {
		_ = binary.Write(&tiff, bo, r[0])
		_ = binary.Write(&tiff, bo, r[1])
	}
	// Lon: 139° 42' 5.76" = 139.7016
	for _, r := range [][2]uint32{{139, 1}, {42, 1}, {576, 100}} {
		_ = binary.Write(&tiff, bo, r[0])
		_ = binary.Write(&tiff, bo, r[1])
	}

	app1Payload := append([]byte("Exif\x00\x00"), tiff.Bytes()...)
	var jpg bytes.Buffer
	jpg.Write([]byte{0xFF, 0xD8, 0xFF, 0xE1})
	_ = binary.Write(&jpg, binary.BigEndian, uint16(len(app1Payload)+2))
	jpg.Write(app1Payload)
	jpg.Write([]byte{0xFF, 0xD9})
	return jpg.Bytes()
}
