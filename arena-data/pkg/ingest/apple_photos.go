package ingest

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/kon-rad/alphaarena/arena-data/pkg/agdl"
	"github.com/kon-rad/alphaarena/arena-data/pkg/media"
)

// CoreDataEpochOffset is the Unix timestamp of Apple's Core Data reference date (2001-01-01T00:00:00Z).
const CoreDataEpochOffset = 978307200

// ApplePhotosOptions configures Apple Photos Library ingestion on macOS.
type ApplePhotosOptions struct {
	LibraryPath    string
	OutputDir      string
	SourceID       string
	Name           string
	MaxItems       int
	GenerateThumbs bool
}

// ApplePhotosResult summarizes the ingestion outcome.
type ApplePhotosResult struct {
	LibraryPath      string             `json:"libraryPath"`
	OutputDir        string             `json:"outputDir"`
	Manifest         *agdl.Manifest     `json:"manifest"`
	TotalGeoRows     int                `json:"totalGeoRows"`
	IndexedItems     int                `json:"indexedItems"`
	CloudOnlySkipped int                `json:"cloudOnlySkipped"`
	Thumbnails       media.ThumbSummary `json:"thumbnails"`
}

type applePhotoRow struct {
	UUID         string   `json:"uuid"`
	Directory    string   `json:"directory"`
	Filename     string   `json:"filename"`
	DateCreated  *float64 `json:"date_created"`
	Latitude     *float64 `json:"latitude"`
	Longitude    *float64 `json:"longitude"`
	Kind         int      `json:"kind"` // 0 = photo, 1 = video
	Width        int      `json:"width"`
	Height       int      `json:"height"`
	Duration     *float64 `json:"duration"`
	Favorite     int      `json:"favorite"`
	Title        *string  `json:"title"`
	OriginalName *string  `json:"original_filename"`
}

// DefaultApplePhotosLibrary returns ~/Pictures/Photos Library.photoslibrary.
func DefaultApplePhotosLibrary() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return "Photos Library.photoslibrary"
	}
	return filepath.Join(home, "Pictures", "Photos Library.photoslibrary")
}

// IngestApplePhotos reads a macOS Photos Library safely via a temporary snapshot of Photos.sqlite
// and writes a complete AGDL v1 dataset into opts.OutputDir.
func IngestApplePhotos(ctx context.Context, opts ApplePhotosOptions) (*ApplePhotosResult, error) {
	if opts.LibraryPath == "" {
		opts.LibraryPath = DefaultApplePhotosLibrary()
	}
	if opts.OutputDir == "" {
		return nil, errors.New("output directory is required")
	}
	if opts.SourceID == "" {
		opts.SourceID = "apple-photos"
	}
	if opts.Name == "" {
		opts.Name = "Apple Photos Library"
	}

	dbSrc := filepath.Join(opts.LibraryPath, "database", "Photos.sqlite")
	if err := checkReadablePhotosDB(dbSrc); err != nil {
		return nil, err
	}

	tmpDir, err := os.MkdirTemp("", "arena-apple-photos-*")
	if err != nil {
		return nil, fmt.Errorf("create temp snapshot dir: %w", err)
	}
	defer os.RemoveAll(tmpDir)

	dbCopy := filepath.Join(tmpDir, "Photos.sqlite")
	if err := copyFile(dbSrc, dbCopy); err != nil {
		return nil, wrapPhotosPermissionError(dbSrc, err)
	}
	// Copy WAL and SHM sidecars if present so the snapshot is consistent and never locks Photos.app.
	for _, suffix := range []string{"-wal", "-shm"} {
		sidecar := dbSrc + suffix
		if _, err := os.Stat(sidecar); err == nil {
			_ = copyFile(sidecar, dbCopy+suffix)
		}
	}

	rows, err := queryPhotosSQLite(ctx, dbCopy, opts.MaxItems)
	if err != nil {
		return nil, err
	}

	items := make([]agdl.Item, 0, len(rows))
	mediaMap := &agdl.MediaSourceMap{
		FullPaths:  make(map[string]string),
		ThumbPaths: make(map[string]string),
	}
	var thumbJobs []media.ThumbJob
	cloudOnlySkipped := 0

	for _, r := range rows {
		if r.Latitude == nil || r.Longitude == nil || r.DateCreated == nil {
			continue
		}
		lat := *r.Latitude
		lon := *r.Longitude
		if !isValidPhotosCoord(lat, lon) {
			continue
		}

		localPath, isDerivative := resolveApplePhotoFile(opts.LibraryPath, r.Directory, r.Filename, r.UUID)
		if localPath == "" {
			cloudOnlySkipped++
			continue
		}

		unixSec := *r.DateCreated + float64(CoreDataEpochOffset)
		ts := time.Unix(int64(math.Floor(unixSec)), int64((unixSec-math.Floor(unixSec))*1e9)).UTC()

		itemID := makeStableID("ph", r.UUID, r.Directory+"/"+r.Filename)
		isVideo := r.Kind == 1
		mediaType := "image"
		mimeType := guessMimeType(localPath, isVideo)
		if isVideo {
			mediaType = "video"
		}

		title := ""
		if r.Title != nil && strings.TrimSpace(*r.Title) != "" {
			title = strings.TrimSpace(*r.Title)
		} else if r.OriginalName != nil && strings.TrimSpace(*r.OriginalName) != "" {
			title = strings.TrimSuffix(strings.TrimSpace(*r.OriginalName), filepath.Ext(*r.OriginalName))
		} else {
			title = strings.TrimSuffix(r.Filename, filepath.Ext(r.Filename))
		}

		var tags []string
		if r.Favorite == 1 {
			tags = append(tags, "favorite")
		}
		if isVideo {
			tags = append(tags, "video")
		} else {
			tags = append(tags, "photo")
		}

		var dur *float64
		if isVideo && r.Duration != nil && *r.Duration > 0 {
			d := math.Round(*r.Duration*100) / 100
			dur = &d
		}

		thumbRel := fmt.Sprintf("media/thumbs/%s.jpg", itemID)
		fullRel := fmt.Sprintf("v1/media/%s/full", itemID)
		thumbOut := filepath.Join(opts.OutputDir, "media", "thumbs", itemID+".jpg")

		mediaMap.FullPaths[itemID] = localPath
		if opts.GenerateThumbs {
			mediaMap.ThumbPaths[itemID] = thumbOut
			thumbJobs = append(thumbJobs, media.ThumbJob{
				ItemID:     itemID,
				SourcePath: localPath,
				OutputPath: thumbOut,
				IsVideo:    isVideo && !isDerivative,
			})
		}

		props := map[string]any{
			"source":   "apple-photos",
			"filename": r.Filename,
		}
		if isDerivative {
			props["localDerivative"] = true
		}

		it := agdl.Item{
			ID:          itemID,
			Timestamp:   ts.Format(time.RFC3339),
			TimestampMs: ts.UnixMilli(),
			Geometry: agdl.Geometry{
				Type:        "Point",
				Coordinates: []float64{roundCoord(lon), roundCoord(lat)},
			},
			Title: title,
			Tags:  tags,
			Media: &agdl.Media{
				Type:        mediaType,
				MimeType:    mimeType,
				ThumbURL:    thumbRel,
				FullURL:     "/" + fullRel,
				Width:       r.Width,
				Height:      r.Height,
				DurationSec: dur,
			},
			Properties: props,
		}
		items = append(items, it)
	}

	var thumbSummary media.ThumbSummary
	if opts.GenerateThumbs && len(thumbJobs) > 0 {
		thumbSummary = media.GenerateThumbnails(ctx, thumbJobs, media.ThumbOptions{
			MaxWidth:     200,
			Quality:      82,
			SkipExisting: true,
		})
	}

	manifest := agdl.Manifest{
		SpecVersion:         agdl.SpecVersion,
		SourceID:            opts.SourceID,
		Name:                opts.Name,
		Description:         "Geo-tagged photos and videos from macOS Apple Photos Library",
		Kind:                "media-photos",
		DefaultPlayerConfig: agdl.DefaultPlayerConfig(),
	}
	written, err := agdl.WriteDataset(opts.OutputDir, manifest, items)
	if err != nil {
		return nil, err
	}
	if err := agdl.SaveMediaMap(opts.OutputDir, mediaMap); err != nil {
		return nil, fmt.Errorf("save media map: %w", err)
	}

	return &ApplePhotosResult{
		LibraryPath:      opts.LibraryPath,
		OutputDir:        opts.OutputDir,
		Manifest:         written,
		TotalGeoRows:     len(rows),
		IndexedItems:     len(items),
		CloudOnlySkipped: cloudOnlySkipped,
		Thumbnails:       thumbSummary,
	}, nil
}

func checkReadablePhotosDB(dbPath string) error {
	f, err := os.Open(dbPath)
	if err != nil {
		return wrapPhotosPermissionError(dbPath, err)
	}
	f.Close()
	return nil
}

func wrapPhotosPermissionError(dbPath string, err error) error {
	if errors.Is(err, os.ErrPermission) || errors.Is(err, syscall.EPERM) || errors.Is(err, syscall.EACCES) {
		return fmt.Errorf("cannot read %s: macOS Full Disk Access is required (grant Full Disk Access to your terminal or arena-data in System Settings -> Privacy & Security -> Full Disk Access): %w", dbPath, err)
	}
	if errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("Apple Photos database not found at %s (pass --library <path> to specify a different .photoslibrary): %w", dbPath, err)
	}
	return fmt.Errorf("open %s: %w", dbPath, err)
}

func queryPhotosSQLite(ctx context.Context, dbPath string, maxItems int) ([]applePhotoRow, error) {
	sqliteBin, err := exec.LookPath("sqlite3")
	if err != nil {
		return nil, errors.New("sqlite3 binary not found in PATH")
	}

	limitClause := ""
	if maxItems > 0 {
		limitClause = fmt.Sprintf(" LIMIT %d", maxItems)
	}

	// Primary query joining ZADDITIONALASSETATTRIBUTES for title / original filename.
	primarySQL := fmt.Sprintf(`
SELECT
  COALESCE(a.ZUUID, '') AS uuid,
  COALESCE(a.ZDIRECTORY, '') AS directory,
  COALESCE(a.ZFILENAME, '') AS filename,
  a.ZDATECREATED AS date_created,
  a.ZLATITUDE AS latitude,
  a.ZLONGITUDE AS longitude,
  COALESCE(a.ZKIND, 0) AS kind,
  COALESCE(a.ZWIDTH, 0) AS width,
  COALESCE(a.ZHEIGHT, 0) AS height,
  a.ZDURATION AS duration,
  COALESCE(a.ZFAVORITE, 0) AS favorite,
  attr.ZTITLE AS title,
  attr.ZORIGINALFILENAME AS original_filename
FROM ZASSET a
LEFT JOIN ZADDITIONALASSETATTRIBUTES attr ON attr.ZASSET = a.Z_PK
WHERE a.ZTRASHEDSTATE = 0
  AND a.ZHIDDEN = 0
  AND a.ZLATITUDE IS NOT NULL
  AND a.ZLONGITUDE IS NOT NULL
  AND a.ZLATITUDE > -179.9
  AND a.ZLONGITUDE > -179.9
  AND a.ZDATECREATED IS NOT NULL
ORDER BY a.ZDATECREATED ASC%s;`, limitClause)

	rows, err := runSQLiteJSON(ctx, sqliteBin, dbPath, primarySQL)
	if err == nil {
		return rows, nil
	}

	// Fallback query if ZADDITIONALASSETATTRIBUTES columns differ on older/newer macOS schemas.
	fallbackSQL := fmt.Sprintf(`
SELECT
  COALESCE(ZUUID, '') AS uuid,
  COALESCE(ZDIRECTORY, '') AS directory,
  COALESCE(ZFILENAME, '') AS filename,
  ZDATECREATED AS date_created,
  ZLATITUDE AS latitude,
  ZLONGITUDE AS longitude,
  COALESCE(ZKIND, 0) AS kind,
  COALESCE(ZWIDTH, 0) AS width,
  COALESCE(ZHEIGHT, 0) AS height,
  ZDURATION AS duration,
  COALESCE(ZFAVORITE, 0) AS favorite
FROM ZASSET
WHERE ZTRASHEDSTATE = 0
  AND ZLATITUDE IS NOT NULL
  AND ZLONGITUDE IS NOT NULL
  AND ZLATITUDE > -179.9
  AND ZLONGITUDE > -179.9
  AND ZDATECREATED IS NOT NULL
ORDER BY ZDATECREATED ASC%s;`, limitClause)

	return runSQLiteJSON(ctx, sqliteBin, dbPath, fallbackSQL)
}

func runSQLiteJSON(ctx context.Context, sqliteBin, dbPath, query string) ([]applePhotoRow, error) {
	cmd := exec.CommandContext(ctx, sqliteBin, "-readonly", "-json", dbPath, query)
	out, err := cmd.CombinedOutput()
	if err != nil {
		return nil, fmt.Errorf("sqlite3 query failed: %v (%s)", err, strings.TrimSpace(string(out)))
	}
	trimmed := strings.TrimSpace(string(out))
	if trimmed == "" {
		return []applePhotoRow{}, nil
	}
	var rows []applePhotoRow
	if err := json.Unmarshal([]byte(trimmed), &rows); err != nil {
		return nil, fmt.Errorf("parse sqlite3 json output: %w", err)
	}
	return rows, nil
}

func resolveApplePhotoFile(libraryPath, dir, filename, uuid string) (path string, isDerivative bool) {
	if dir != "" && filename != "" {
		orig := filepath.Join(libraryPath, "originals", dir, filename)
		if info, err := os.Stat(orig); err == nil && !info.IsDir() {
			return orig, false
		}
	}
	if uuid != "" {
		// macOS Photos stores preview derivatives under resources/derivatives/<first-hex-char>/<UUID>_*.jpeg
		prefix := strings.ToUpper(uuid[:1])
		pattern := filepath.Join(libraryPath, "resources", "derivatives", prefix, uuid+"*")
		if matches, err := filepath.Glob(pattern); err == nil && len(matches) > 0 {
			return matches[0], true
		}
		if dir != "" {
			pattern2 := filepath.Join(libraryPath, "resources", "derivatives", dir, uuid+"*")
			if matches, err := filepath.Glob(pattern2); err == nil && len(matches) > 0 {
				return matches[0], true
			}
		}
	}
	return "", false
}

func isValidPhotosCoord(lat, lon float64) bool {
	if math.IsNaN(lat) || math.IsNaN(lon) || math.IsInf(lat, 0) || math.IsInf(lon, 0) {
		return false
	}
	if lat <= -179.9 || lon <= -179.9 {
		return false
	}
	return lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	out, err := os.Create(dst)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	return out.Close()
}

func makeStableID(prefix, primary, fallback string) string {
	key := strings.TrimSpace(primary)
	if key == "" {
		key = fallback
	}
	sum := sha256.Sum256([]byte(key))
	return prefix + "_" + hex.EncodeToString(sum[:6])
}

func roundCoord(v float64) float64 {
	return math.Round(v*1e6) / 1e6
}

func guessMimeType(path string, isVideo bool) string {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".png":
		return "image/png"
	case ".webp":
		return "image/webp"
	case ".heic", ".heif":
		return "image/heic"
	case ".mp4", ".m4v":
		return "video/mp4"
	case ".mov":
		return "video/quicktime"
	default:
		if isVideo {
			return "video/mp4"
		}
		return "image/jpeg"
	}
}
