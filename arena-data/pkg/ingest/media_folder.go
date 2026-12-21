package ingest

import (
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"io/fs"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/kon-rad/alphaarena/arena-data/pkg/agdl"
	"github.com/kon-rad/alphaarena/arena-data/pkg/media"
)

// MediaFolderOptions configures cross-platform local media folder scanning.
type MediaFolderOptions struct {
	InputDir       string
	OutputDir      string
	SourceID       string
	Name           string
	MaxItems       int
	GenerateThumbs bool
}

// MediaFolderResult summarizes a folder scan.
type MediaFolderResult struct {
	InputDir     string             `json:"inputDir"`
	OutputDir    string             `json:"outputDir"`
	Manifest     *agdl.Manifest     `json:"manifest"`
	ScannedFiles int                `json:"scannedFiles"`
	IndexedItems int                `json:"indexedItems"`
	SkippedNoGPS int                `json:"skippedNoGps"`
	Thumbnails   media.ThumbSummary `json:"thumbnails"`
}

// EXIFMetadata holds extracted geo-temporal and camera metadata from a media file.
type EXIFMetadata struct {
	HasGPS    bool
	Lat       float64
	Lon       float64
	HasAlt    bool
	Alt       float64
	HasHead   bool
	Heading   float64
	Timestamp time.Time
	Width     int
	Height    int
	Duration  float64
	Camera    string
}

var supportedMediaExts = map[string]bool{
	".jpg": true, ".jpeg": true, ".png": true, ".webp": true, ".heic": true, ".heif": true,
	".mp4": true, ".mov": true, ".m4v": true,
}

var videoMediaExts = map[string]bool{
	".mp4": true, ".mov": true, ".m4v": true,
}

// IngestMediaFolder recursively scans opts.InputDir for geo-tagged photos and videos
// and writes an AGDL v1 dataset into opts.OutputDir.
func IngestMediaFolder(ctx context.Context, opts MediaFolderOptions) (*MediaFolderResult, error) {
	if opts.InputDir == "" {
		return nil, errors.New("input directory is required")
	}
	if opts.OutputDir == "" {
		return nil, errors.New("output directory is required")
	}
	absIn, err := filepath.Abs(opts.InputDir)
	if err != nil {
		return nil, err
	}
	if opts.SourceID == "" {
		opts.SourceID = sanitizeSourceID(filepath.Base(absIn))
	}
	if opts.Name == "" {
		opts.Name = filepath.Base(absIn)
	}

	var items []agdl.Item
	mediaMap := &agdl.MediaSourceMap{
		FullPaths:  make(map[string]string),
		ThumbPaths: make(map[string]string),
	}
	var thumbJobs []media.ThumbJob

	scanned := 0
	skippedNoGPS := 0

	walkErr := filepath.WalkDir(absIn, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if d.IsDir() {
			name := d.Name()
			if strings.HasPrefix(name, ".") && path != absIn {
				return filepath.SkipDir
			}
			return nil
		}
		ext := strings.ToLower(filepath.Ext(d.Name()))
		if !supportedMediaExts[ext] {
			return nil
		}
		if opts.MaxItems > 0 && len(items) >= opts.MaxItems {
			return filepath.SkipAll
		}

		scanned++
		isVideo := videoMediaExts[ext]
		meta := extractMediaMetadata(ctx, path, ext, isVideo)
		if !meta.HasGPS || !isValidPhotosCoord(meta.Lat, meta.Lon) {
			skippedNoGPS++
			return nil
		}

		ts := meta.Timestamp
		if ts.IsZero() {
			if info, statErr := d.Info(); statErr == nil {
				ts = info.ModTime().UTC()
			} else {
				ts = time.Now().UTC()
			}
		}

		rel, _ := filepath.Rel(absIn, path)
		itemID := makeStableID("mf", rel, path)
		mediaType := "image"
		if isVideo {
			mediaType = "video"
		}

		coords := []float64{roundCoord(meta.Lon), roundCoord(meta.Lat)}
		if meta.HasAlt {
			coords = append(coords, math.Round(meta.Alt*10)/10)
		}

		var dur *float64
		if isVideo && meta.Duration > 0 {
			dVal := math.Round(meta.Duration*100) / 100
			dur = &dVal
		}
		var heading *float64
		if meta.HasHead {
			hVal := math.Round(meta.Heading*10) / 10
			heading = &hVal
		}

		thumbRel := fmt.Sprintf("media/thumbs/%s.jpg", itemID)
		fullRel := fmt.Sprintf("/v1/media/%s/full", itemID)
		thumbOut := filepath.Join(opts.OutputDir, "media", "thumbs", itemID+".jpg")

		mediaMap.FullPaths[itemID] = path
		if opts.GenerateThumbs {
			mediaMap.ThumbPaths[itemID] = thumbOut
			thumbJobs = append(thumbJobs, media.ThumbJob{
				ItemID:     itemID,
				SourcePath: path,
				OutputPath: thumbOut,
				IsVideo:    isVideo,
			})
		}

		props := map[string]any{
			"source":       "media-folder",
			"relativePath": filepath.ToSlash(rel),
		}
		if meta.Camera != "" {
			props["camera"] = meta.Camera
		}

		items = append(items, agdl.Item{
			ID:          itemID,
			Timestamp:   ts.UTC().Format(time.RFC3339),
			TimestampMs: ts.UTC().UnixMilli(),
			Geometry: agdl.Geometry{
				Type:        "Point",
				Coordinates: coords,
			},
			Title: strings.TrimSuffix(d.Name(), filepath.Ext(d.Name())),
			Tags:  []string{mediaType},
			Media: &agdl.Media{
				Type:        mediaType,
				MimeType:    guessMimeType(path, isVideo),
				ThumbURL:    thumbRel,
				FullURL:     fullRel,
				Width:       meta.Width,
				Height:      meta.Height,
				DurationSec: dur,
				Heading:     heading,
			},
			Properties: props,
		})
		return nil
	})
	if walkErr != nil && !errors.Is(walkErr, filepath.SkipAll) {
		return nil, walkErr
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
		Description:         fmt.Sprintf("Geo-tagged media from %s", filepath.Base(absIn)),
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

	return &MediaFolderResult{
		InputDir:     absIn,
		OutputDir:    opts.OutputDir,
		Manifest:     written,
		ScannedFiles: scanned,
		IndexedItems: len(items),
		SkippedNoGPS: skippedNoGPS,
		Thumbnails:   thumbSummary,
	}, nil
}

func extractMediaMetadata(ctx context.Context, path, ext string, isVideo bool) EXIFMetadata {
	var meta EXIFMetadata

	if ext == ".jpg" || ext == ".jpeg" {
		if data, err := os.ReadFile(path); err == nil {
			if m, err := ParseJPEGExif(data); err == nil {
				meta = m
			}
			if cfg, _, err := image.DecodeConfig(bytes.NewReader(data)); err == nil {
				meta.Width = cfg.Width
				meta.Height = cfg.Height
			}
		}
		if meta.HasGPS {
			return meta
		}
	}

	// Fallback to ffprobe for video, HEIC, WebP, or JPEGs without EXIF GPS.
	if isVideo || ext == ".heic" || ext == ".heif" || ext == ".webp" {
		if fm, err := extractFFProbeMetadata(ctx, path); err == nil {
			if !meta.HasGPS && fm.HasGPS {
				meta.HasGPS = true
				meta.Lat = fm.Lat
				meta.Lon = fm.Lon
				meta.HasAlt = fm.HasAlt
				meta.Alt = fm.Alt
			}
			if meta.Timestamp.IsZero() && !fm.Timestamp.IsZero() {
				meta.Timestamp = fm.Timestamp
			}
			if meta.Width == 0 {
				meta.Width = fm.Width
				meta.Height = fm.Height
			}
			if meta.Duration == 0 {
				meta.Duration = fm.Duration
			}
		}
	}

	return meta
}

// ParseJPEGExif extracts GPS coordinates, DateTimeOriginal, and camera make/model
// from a JPEG byte slice using pure Go stdlib.
func ParseJPEGExif(data []byte) (EXIFMetadata, error) {
	var meta EXIFMetadata
	if len(data) < 4 || data[0] != 0xFF || data[1] != 0xD8 {
		return meta, errors.New("not a JPEG")
	}

	pos := 2
	for pos+4 <= len(data) {
		if data[pos] != 0xFF {
			break
		}
		marker := data[pos+1]
		if marker == 0xD9 || marker == 0xDA { // EOI or SOS
			break
		}
		if marker == 0x01 || (marker >= 0xD0 && marker <= 0xD7) {
			pos += 2
			continue
		}
		segLen := int(binary.BigEndian.Uint16(data[pos+2 : pos+4]))
		if segLen < 2 || pos+2+segLen > len(data) {
			break
		}
		if marker == 0xE1 { // APP1
			seg := data[pos+4 : pos+2+segLen]
			if len(seg) > 6 && bytes.Equal(seg[:6], []byte("Exif\x00\x00")) {
				return parseTIFFExif(seg[6:])
			}
		}
		pos += 2 + segLen
	}
	return meta, errors.New("no EXIF APP1 segment found")
}

func parseTIFFExif(tiff []byte) (EXIFMetadata, error) {
	var meta EXIFMetadata
	if len(tiff) < 8 {
		return meta, errors.New("truncated TIFF header")
	}
	var bo binary.ByteOrder
	switch string(tiff[:2]) {
	case "II":
		bo = binary.LittleEndian
	case "MM":
		bo = binary.BigEndian
	default:
		return meta, errors.New("invalid TIFF byte order")
	}
	if bo.Uint16(tiff[2:4]) != 42 {
		return meta, errors.New("invalid TIFF magic")
	}

	ifd0Offset := int(bo.Uint32(tiff[4:8]))
	var exifOffset, gpsOffset int
	var makeStr, modelStr, dateTimeStr string

	walkIFD(tiff, bo, ifd0Offset, func(tag, typ uint16, count uint32, valBytes []byte, valOff int) {
		switch tag {
		case 0x010F: // Make
			makeStr = readExifASCII(tiff, count, valBytes, valOff)
		case 0x0110: // Model
			modelStr = readExifASCII(tiff, count, valBytes, valOff)
		case 0x0132: // DateTime
			dateTimeStr = readExifASCII(tiff, count, valBytes, valOff)
		case 0x8769: // ExifIFDPointer
			exifOffset = int(bo.Uint32(valBytes))
		case 0x8825: // GPSInfoIFDPointer
			gpsOffset = int(bo.Uint32(valBytes))
		}
	})

	if exifOffset > 0 {
		walkIFD(tiff, bo, exifOffset, func(tag, typ uint16, count uint32, valBytes []byte, valOff int) {
			switch tag {
			case 0x9003: // DateTimeOriginal
				if s := readExifASCII(tiff, count, valBytes, valOff); s != "" {
					dateTimeStr = s
				}
			case 0x9004: // DateTimeDigitized
				if dateTimeStr == "" {
					dateTimeStr = readExifASCII(tiff, count, valBytes, valOff)
				}
			}
		})
	}

	if gpsOffset > 0 {
		var latRef, lonRef string
		var latVals, lonVals []float64
		var altRef byte
		var altVal float64
		var hasAlt bool
		var headingVal float64
		var hasHead bool

		walkIFD(tiff, bo, gpsOffset, func(tag, typ uint16, count uint32, valBytes []byte, valOff int) {
			switch tag {
			case 0x0001: // GPSLatitudeRef
				latRef = readExifASCII(tiff, count, valBytes, valOff)
			case 0x0002: // GPSLatitude (3 rationals)
				latVals = readExifRationals(tiff, bo, count, valOff)
			case 0x0003: // GPSLongitudeRef
				lonRef = readExifASCII(tiff, count, valBytes, valOff)
			case 0x0004: // GPSLongitude (3 rationals)
				lonVals = readExifRationals(tiff, bo, count, valOff)
			case 0x0005: // GPSAltitudeRef
				if len(valBytes) > 0 {
					altRef = valBytes[0]
				}
			case 0x0006: // GPSAltitude
				if rats := readExifRationals(tiff, bo, count, valOff); len(rats) >= 1 {
					altVal = rats[0]
					hasAlt = true
				}
			case 0x0011: // GPSImgDirection
				if rats := readExifRationals(tiff, bo, count, valOff); len(rats) >= 1 {
					headingVal = rats[0]
					hasHead = true
				}
			}
		})

		if len(latVals) == 3 && len(lonVals) == 3 {
			lat := latVals[0] + latVals[1]/60.0 + latVals[2]/3600.0
			lon := lonVals[0] + lonVals[1]/60.0 + lonVals[2]/3600.0
			if strings.EqualFold(latRef, "S") {
				lat = -lat
			}
			if strings.EqualFold(lonRef, "W") {
				lon = -lon
			}
			meta.HasGPS = true
			meta.Lat = lat
			meta.Lon = lon
		}
		if hasAlt {
			if altRef == 1 {
				altVal = -altVal
			}
			meta.HasAlt = true
			meta.Alt = altVal
		}
		if hasHead {
			meta.HasHead = true
			meta.Heading = headingVal
		}
	}

	if dateTimeStr != "" {
		if t, err := time.Parse("2006:01:02 15:04:05", strings.TrimSpace(dateTimeStr)); err == nil {
			meta.Timestamp = t.UTC()
		}
	}
	cam := strings.TrimSpace(strings.TrimSpace(makeStr) + " " + strings.TrimSpace(modelStr))
	if cam != "" {
		meta.Camera = cam
	}

	return meta, nil
}

func walkIFD(tiff []byte, bo binary.ByteOrder, offset int, fn func(tag, typ uint16, count uint32, valBytes []byte, valOff int)) {
	if offset < 0 || offset+2 > len(tiff) {
		return
	}
	n := int(bo.Uint16(tiff[offset : offset+2]))
	base := offset + 2
	for i := 0; i < n; i++ {
		eOff := base + i*12
		if eOff+12 > len(tiff) {
			break
		}
		tag := bo.Uint16(tiff[eOff : eOff+2])
		typ := bo.Uint16(tiff[eOff+2 : eOff+4])
		count := bo.Uint32(tiff[eOff+4 : eOff+8])
		valBytes := tiff[eOff+8 : eOff+12]
		valOff := int(bo.Uint32(valBytes))
		fn(tag, typ, count, valBytes, valOff)
	}
}

func readExifASCII(tiff []byte, count uint32, valBytes []byte, valOff int) string {
	var raw []byte
	if count <= 4 {
		raw = valBytes[:count]
	} else if valOff >= 0 && valOff+int(count) <= len(tiff) {
		raw = tiff[valOff : valOff+int(count)]
	}
	return strings.TrimRight(string(raw), "\x00 ")
}

func readExifRationals(tiff []byte, bo binary.ByteOrder, count uint32, valOff int) []float64 {
	if valOff < 0 || valOff+int(count)*8 > len(tiff) {
		return nil
	}
	out := make([]float64, 0, count)
	for i := uint32(0); i < count; i++ {
		off := valOff + int(i)*8
		num := bo.Uint32(tiff[off : off+4])
		den := bo.Uint32(tiff[off+4 : off+8])
		if den == 0 {
			out = append(out, 0)
		} else {
			out = append(out, float64(num)/float64(den))
		}
	}
	return out
}

type ffprobeOutput struct {
	Streams []struct {
		CodecType string            `json:"codec_type"`
		Width     int               `json:"width"`
		Height    int               `json:"height"`
		Tags      map[string]string `json:"tags"`
	} `json:"streams"`
	Format struct {
		Duration string            `json:"duration"`
		Tags     map[string]string `json:"tags"`
	} `json:"format"`
}

var iso6709Re = regexp.MustCompile(`^([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)([+-]\d+(?:\.\d+)?)?/?$`)

// ParseISO6709 parses QuickTime/MP4 GPS strings such as "+35.6595+139.7016+042.0/".
func ParseISO6709(s string) (lat, lon, alt float64, hasAlt, ok bool) {
	m := iso6709Re.FindStringSubmatch(strings.TrimSpace(s))
	if len(m) < 3 {
		return 0, 0, 0, false, false
	}
	lat, err1 := strconv.ParseFloat(m[1], 64)
	lon, err2 := strconv.ParseFloat(m[2], 64)
	if err1 != nil || err2 != nil {
		return 0, 0, 0, false, false
	}
	if len(m) >= 4 && m[3] != "" {
		if a, err := strconv.ParseFloat(m[3], 64); err == nil {
			alt = a
			hasAlt = true
		}
	}
	return lat, lon, alt, hasAlt, true
}

func extractFFProbeMetadata(ctx context.Context, path string) (EXIFMetadata, error) {
	var meta EXIFMetadata
	ffprobeBin, err := exec.LookPath("ffprobe")
	if err != nil {
		return meta, err
	}
	cmd := exec.CommandContext(ctx, ffprobeBin,
		"-v", "quiet",
		"-print_format", "json",
		"-show_format",
		"-show_streams",
		path,
	)
	out, err := cmd.Output()
	if err != nil {
		return meta, err
	}
	var parsed ffprobeOutput
	if err := json.Unmarshal(out, &parsed); err != nil {
		return meta, err
	}

	if parsed.Format.Duration != "" {
		if d, err := strconv.ParseFloat(parsed.Format.Duration, 64); err == nil {
			meta.Duration = d
		}
	}
	for _, st := range parsed.Streams {
		if st.CodecType == "video" && st.Width > 0 && st.Height > 0 {
			meta.Width = st.Width
			meta.Height = st.Height
			break
		}
	}

	tags := parsed.Format.Tags
	for _, key := range []string{"location", "location-eng", "com.apple.quicktime.location.ISO6709"} {
		if v, ok := tags[key]; ok && v != "" {
			if lat, lon, alt, hasAlt, parsedOK := ParseISO6709(v); parsedOK {
				meta.HasGPS = true
				meta.Lat = lat
				meta.Lon = lon
				meta.HasAlt = hasAlt
				meta.Alt = alt
				break
			}
		}
	}
	for _, key := range []string{"creation_time", "com.apple.quicktime.creationdate"} {
		if v, ok := tags[key]; ok && v != "" {
			if t, ok := parseFlexibleTime(v); ok {
				meta.Timestamp = t
				break
			}
		}
	}
	return meta, nil
}

func sanitizeSourceID(s string) string {
	s = strings.ToLower(strings.TrimSpace(s))
	var b strings.Builder
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' || r == '_' {
			b.WriteRune(r)
		} else if r == ' ' || r == '.' {
			b.WriteByte('-')
		}
	}
	out := strings.Trim(b.String(), "-")
	if out == "" {
		return "local-dataset"
	}
	return out
}
