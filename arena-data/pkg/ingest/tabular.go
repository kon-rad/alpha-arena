package ingest

import (
	"encoding/csv"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/kon-rad/alphaarena/arena-data/pkg/agdl"
)

// TabularOptions configures CSV, GeoJSON, and GPX transformation into AGDL v1.
type TabularOptions struct {
	InputPath  string
	OutputDir  string
	SourceID   string
	Name       string
	Kind       string
	LatCol     string
	LonCol     string
	AltCol     string
	TimeCol    string
	TitleCol   string
	CaptionCol string
	PlaceCol   string
}

// TabularResult summarizes the transformation outcome.
type TabularResult struct {
	InputPath    string         `json:"inputPath"`
	Format       string         `json:"format"`
	OutputDir    string         `json:"outputDir"`
	Manifest     *agdl.Manifest `json:"manifest"`
	TotalRecords int            `json:"totalRecords"`
	IndexedItems int            `json:"indexedItems"`
	SkippedRows  int            `json:"skippedRows"`
}

// TransformTabular converts a CSV, GeoJSON, or GPX file into an AGDL v1 dataset.
func TransformTabular(opts TabularOptions) (*TabularResult, error) {
	if opts.InputPath == "" {
		return nil, errors.New("input file path is required")
	}
	if opts.OutputDir == "" {
		return nil, errors.New("output directory is required")
	}

	base := strings.TrimSuffix(filepath.Base(opts.InputPath), filepath.Ext(opts.InputPath))
	if opts.SourceID == "" {
		opts.SourceID = sanitizeSourceID(base)
	}
	if opts.Name == "" {
		opts.Name = base
	}

	format := detectTabularFormat(opts.InputPath)

	var (
		items       []agdl.Item
		total       int
		skipped     int
		defaultKind string
		err         error
	)

	switch format {
	case "csv":
		defaultKind = "geo-events"
		items, total, skipped, err = parseCSV(opts)
	case "geojson":
		defaultKind = "geo-events"
		items, total, skipped, err = parseGeoJSON(opts)
	case "gpx":
		defaultKind = "gps-track"
		items, total, skipped, err = parseGPX(opts)
	default:
		return nil, fmt.Errorf("unsupported input format for %s (supported: .csv, .geojson, .json, .gpx)", opts.InputPath)
	}
	if err != nil {
		return nil, err
	}

	kind := opts.Kind
	if kind == "" {
		kind = defaultKind
	}

	playerCfg := agdl.DefaultTabularPlayerConfig()
	if format == "gpx" {
		playerCfg.RenderStyle = "path"
		playerCfg.AccentColor = "#22d3ee"
	}

	manifest := agdl.Manifest{
		SpecVersion:         agdl.SpecVersion,
		SourceID:            opts.SourceID,
		Name:                opts.Name,
		Description:         fmt.Sprintf("Transformed from %s (%s)", filepath.Base(opts.InputPath), format),
		Kind:                kind,
		DefaultPlayerConfig: playerCfg,
	}

	written, err := agdl.WriteDataset(opts.OutputDir, manifest, items)
	if err != nil {
		return nil, err
	}

	return &TabularResult{
		InputPath:    opts.InputPath,
		Format:       format,
		OutputDir:    opts.OutputDir,
		Manifest:     written,
		TotalRecords: total,
		IndexedItems: len(items),
		SkippedRows:  skipped,
	}, nil
}

func detectTabularFormat(path string) string {
	switch strings.ToLower(filepath.Ext(path)) {
	case ".csv", ".tsv":
		return "csv"
	case ".geojson", ".json":
		return "geojson"
	case ".gpx", ".xml":
		return "gpx"
	default:
		return ""
	}
}

func parseCSV(opts TabularOptions) ([]agdl.Item, int, int, error) {
	f, err := os.Open(opts.InputPath)
	if err != nil {
		return nil, 0, 0, err
	}
	defer f.Close()

	r := csv.NewReader(f)
	r.FieldsPerRecord = -1
	if strings.EqualFold(filepath.Ext(opts.InputPath), ".tsv") {
		r.Comma = '\t'
	}

	headers, err := r.Read()
	if err != nil {
		return nil, 0, 0, fmt.Errorf("read csv header: %w", err)
	}
	colIdx := make(map[string]int, len(headers))
	for i, h := range headers {
		clean := strings.TrimSpace(strings.TrimPrefix(h, "\uFEFF"))
		headers[i] = clean
		colIdx[strings.ToLower(clean)] = i
	}

	latCol := pickColumn(colIdx, opts.LatCol, "lat", "latitude", "y")
	lonCol := pickColumn(colIdx, opts.LonCol, "lon", "lng", "longitude", "x")
	altCol := pickColumn(colIdx, opts.AltCol, "alt", "altitude", "ele", "elevation")
	timeCol := pickColumn(colIdx, opts.TimeCol, "time", "timestamp", "datetime", "date", "created_at", "ts")
	titleCol := pickColumn(colIdx, opts.TitleCol, "title", "name", "label", "event")
	captionCol := pickColumn(colIdx, opts.CaptionCol, "caption", "description", "desc", "notes", "comment")
	placeCol := pickColumn(colIdx, opts.PlaceCol, "place", "placename", "place_name", "location", "city")

	if latCol < 0 || lonCol < 0 {
		return nil, 0, 0, fmt.Errorf("CSV requires latitude and longitude columns (pass --lat and --lon); headers=%v", headers)
	}
	if timeCol < 0 {
		return nil, 0, 0, fmt.Errorf("CSV requires a timestamp column (pass --time); headers=%v", headers)
	}

	var items []agdl.Item
	total := 0
	skipped := 0

	for {
		rec, err := r.Read()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			skipped++
			continue
		}
		total++

		lat, err1 := strconv.ParseFloat(strings.TrimSpace(cellAt(rec, latCol)), 64)
		lon, err2 := strconv.ParseFloat(strings.TrimSpace(cellAt(rec, lonCol)), 64)
		ts, okTime := parseFlexibleTime(cellAt(rec, timeCol))
		if err1 != nil || err2 != nil || !okTime || !isValidPhotosCoord(lat, lon) {
			skipped++
			continue
		}

		coords := []float64{roundCoord(lon), roundCoord(lat)}
		if altCol >= 0 {
			if alt, err := strconv.ParseFloat(strings.TrimSpace(cellAt(rec, altCol)), 64); err == nil {
				coords = append(coords, alt)
			}
		}

		props := make(map[string]any)
		for i, h := range headers {
			if i == latCol || i == lonCol || i == altCol || i == timeCol || i == titleCol || i == captionCol || i == placeCol {
				continue
			}
			v := strings.TrimSpace(cellAt(rec, i))
			if v != "" {
				props[h] = v
			}
		}
		if len(props) == 0 {
			props = nil
		}

		id := makeStableID("csv", fmt.Sprintf("%d:%s:%f:%f", total, ts.Format(time.RFC3339Nano), lat, lon), "")
		items = append(items, agdl.Item{
			ID:          id,
			Timestamp:   ts.UTC().Format(time.RFC3339),
			TimestampMs: ts.UTC().UnixMilli(),
			Geometry: agdl.Geometry{
				Type:        "Point",
				Coordinates: coords,
			},
			Title:      strings.TrimSpace(cellAt(rec, titleCol)),
			Caption:    strings.TrimSpace(cellAt(rec, captionCol)),
			PlaceName:  strings.TrimSpace(cellAt(rec, placeCol)),
			Properties: props,
		})
	}

	return items, total, skipped, nil
}

type geoJSONRoot struct {
	Type     string           `json:"type"`
	Features []geoJSONFeature `json:"features"`
	// Single-feature fields:
	ID         any            `json:"id,omitempty"`
	Geometry   *geoJSONGeom   `json:"geometry,omitempty"`
	Properties map[string]any `json:"properties,omitempty"`
}

type geoJSONFeature struct {
	Type       string         `json:"type"`
	ID         any            `json:"id,omitempty"`
	Geometry   *geoJSONGeom   `json:"geometry"`
	Properties map[string]any `json:"properties"`
}

type geoJSONGeom struct {
	Type        string          `json:"type"`
	Coordinates json.RawMessage `json:"coordinates"`
}

func parseGeoJSON(opts TabularOptions) ([]agdl.Item, int, int, error) {
	data, err := os.ReadFile(opts.InputPath)
	if err != nil {
		return nil, 0, 0, err
	}
	var root geoJSONRoot
	if err := json.Unmarshal(data, &root); err != nil {
		return nil, 0, 0, fmt.Errorf("parse geojson: %w", err)
	}

	features := root.Features
	if strings.EqualFold(root.Type, "Feature") && root.Geometry != nil {
		features = []geoJSONFeature{{
			Type:       "Feature",
			ID:         root.ID,
			Geometry:   root.Geometry,
			Properties: root.Properties,
		}}
	}

	timeKeys := preferredKeys(opts.TimeCol, "timestamp", "time", "datetime", "date", "created_at", "ts")
	titleKeys := preferredKeys(opts.TitleCol, "title", "name", "label")
	captionKeys := preferredKeys(opts.CaptionCol, "caption", "description", "desc", "notes")
	placeKeys := preferredKeys(opts.PlaceCol, "placeName", "place_name", "place", "location")

	var items []agdl.Item
	total := len(features)
	skipped := 0

	for i, feat := range features {
		if feat.Geometry == nil {
			skipped++
			continue
		}
		coords, ok := extractPointCoords(feat.Geometry)
		if !ok || !isValidPhotosCoord(coords[1], coords[0]) {
			skipped++
			continue
		}

		rawTime := pickPropAny(feat.Properties, timeKeys)
		ts, okTime := parseFlexibleTimeAny(rawTime)
		if !okTime {
			skipped++
			continue
		}

		rawID := ""
		if feat.ID != nil {
			rawID = fmt.Sprintf("%v", feat.ID)
		}
		id := makeStableID("gj", rawID, fmt.Sprintf("%d:%d:%f:%f", i, ts.UnixMilli(), coords[0], coords[1]))

		items = append(items, agdl.Item{
			ID:          id,
			Timestamp:   ts.UTC().Format(time.RFC3339),
			TimestampMs: ts.UTC().UnixMilli(),
			Geometry: agdl.Geometry{
				Type:        "Point",
				Coordinates: coords,
			},
			Title:      pickPropString(feat.Properties, titleKeys),
			Caption:    pickPropString(feat.Properties, captionKeys),
			PlaceName:  pickPropString(feat.Properties, placeKeys),
			Properties: feat.Properties,
		})
	}

	return items, total, skipped, nil
}

func extractPointCoords(g *geoJSONGeom) ([]float64, bool) {
	switch g.Type {
	case "Point":
		var pt []float64
		if err := json.Unmarshal(g.Coordinates, &pt); err == nil && len(pt) >= 2 {
			if len(pt) >= 3 {
				return []float64{roundCoord(pt[0]), roundCoord(pt[1]), pt[2]}, true
			}
			return []float64{roundCoord(pt[0]), roundCoord(pt[1])}, true
		}
	case "LineString", "MultiPoint":
		var pts [][]float64
		if err := json.Unmarshal(g.Coordinates, &pts); err == nil && len(pts) > 0 && len(pts[0]) >= 2 {
			return []float64{roundCoord(pts[0][0]), roundCoord(pts[0][1])}, true
		}
	case "Polygon":
		var rings [][][]float64
		if err := json.Unmarshal(g.Coordinates, &rings); err == nil && len(rings) > 0 && len(rings[0]) > 0 && len(rings[0][0]) >= 2 {
			// Compute simple ring centroid.
			var sumLon, sumLat float64
			for _, pt := range rings[0] {
				sumLon += pt[0]
				sumLat += pt[1]
			}
			n := float64(len(rings[0]))
			return []float64{roundCoord(sumLon / n), roundCoord(sumLat / n)}, true
		}
	}
	return nil, false
}

type gpxDoc struct {
	XMLName xml.Name   `xml:"gpx"`
	Waypts  []gpxPoint `xml:"wpt"`
	Routes  []gpxRoute `xml:"rte"`
	Tracks  []gpxTrack `xml:"trk"`
}

type gpxRoute struct {
	Name   string     `xml:"name"`
	Points []gpxPoint `xml:"rtept"`
}

type gpxTrack struct {
	Name     string      `xml:"name"`
	Segments []gpxTrkSeg `xml:"trkseg"`
}

type gpxTrkSeg struct {
	Points []gpxPoint `xml:"trkpt"`
}

type gpxPoint struct {
	Lat  float64  `xml:"lat,attr"`
	Lon  float64  `xml:"lon,attr"`
	Ele  *float64 `xml:"ele"`
	Time string   `xml:"time"`
	Name string   `xml:"name"`
	Desc string   `xml:"desc"`
	Cmt  string   `xml:"cmt"`
}

func parseGPX(opts TabularOptions) ([]agdl.Item, int, int, error) {
	data, err := os.ReadFile(opts.InputPath)
	if err != nil {
		return nil, 0, 0, err
	}
	var doc gpxDoc
	if err := xml.Unmarshal(data, &doc); err != nil {
		return nil, 0, 0, fmt.Errorf("parse gpx: %w", err)
	}

	var items []agdl.Item
	total := 0
	skipped := 0

	addPoint := func(pt gpxPoint, kind, parentName string) {
		total++
		ts, okTime := parseFlexibleTime(pt.Time)
		if !okTime || !isValidPhotosCoord(pt.Lat, pt.Lon) {
			skipped++
			return
		}
		coords := []float64{roundCoord(pt.Lon), roundCoord(pt.Lat)}
		if pt.Ele != nil {
			coords = append(coords, *pt.Ele)
		}
		title := strings.TrimSpace(pt.Name)
		if title == "" {
			title = strings.TrimSpace(parentName)
		}
		caption := strings.TrimSpace(pt.Desc)
		if caption == "" {
			caption = strings.TrimSpace(pt.Cmt)
		}
		id := makeStableID("gpx", fmt.Sprintf("%s:%d:%d:%f:%f", kind, total, ts.UnixMilli(), pt.Lat, pt.Lon), "")
		items = append(items, agdl.Item{
			ID:          id,
			Timestamp:   ts.UTC().Format(time.RFC3339),
			TimestampMs: ts.UTC().UnixMilli(),
			Geometry: agdl.Geometry{
				Type:        "Point",
				Coordinates: coords,
			},
			Title:   title,
			Caption: caption,
			Tags:    []string{kind},
			Properties: map[string]any{
				"gpxType": kind,
			},
		})
	}

	for _, w := range doc.Waypts {
		addPoint(w, "waypoint", "")
	}
	for _, r := range doc.Routes {
		for _, p := range r.Points {
			addPoint(p, "route", r.Name)
		}
	}
	for _, trk := range doc.Tracks {
		for _, seg := range trk.Segments {
			for _, p := range seg.Points {
				addPoint(p, "track", trk.Name)
			}
		}
	}

	return items, total, skipped, nil
}

func pickColumn(colIdx map[string]int, explicit string, fallbacks ...string) int {
	if explicit != "" {
		if idx, ok := colIdx[strings.ToLower(strings.TrimSpace(explicit))]; ok {
			return idx
		}
		return -1
	}
	for _, fb := range fallbacks {
		if idx, ok := colIdx[fb]; ok {
			return idx
		}
	}
	return -1
}

func cellAt(rec []string, idx int) string {
	if idx < 0 || idx >= len(rec) {
		return ""
	}
	return rec[idx]
}

func preferredKeys(explicit string, fallbacks ...string) []string {
	if explicit != "" {
		return append([]string{explicit}, fallbacks...)
	}
	return fallbacks
}

func pickPropAny(props map[string]any, keys []string) any {
	if props == nil {
		return nil
	}
	for _, k := range keys {
		if v, ok := props[k]; ok && v != nil {
			return v
		}
		// Case-insensitive match
		for pk, pv := range props {
			if strings.EqualFold(pk, k) && pv != nil {
				return pv
			}
		}
	}
	return nil
}

func pickPropString(props map[string]any, keys []string) string {
	v := pickPropAny(props, keys)
	if v == nil {
		return ""
	}
	return strings.TrimSpace(fmt.Sprintf("%v", v))
}

func parseFlexibleTimeAny(v any) (time.Time, bool) {
	switch tv := v.(type) {
	case string:
		return parseFlexibleTime(tv)
	case float64:
		if tv > 1e11 {
			return time.UnixMilli(int64(tv)).UTC(), true
		}
		return time.Unix(int64(tv), 0).UTC(), true
	case int64:
		if tv > 1e11 {
			return time.UnixMilli(tv).UTC(), true
		}
		return time.Unix(tv, 0).UTC(), true
	default:
		if v == nil {
			return time.Time{}, false
		}
		return parseFlexibleTime(fmt.Sprintf("%v", v))
	}
}

func parseFlexibleTime(s string) (time.Time, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return time.Time{}, false
	}
	// Numeric unix seconds or milliseconds.
	if n, err := strconv.ParseInt(s, 10, 64); err == nil {
		if n > 1e11 || n < -1e11 {
			return time.UnixMilli(n).UTC(), true
		}
		return time.Unix(n, 0).UTC(), true
	}
	layouts := []string{
		time.RFC3339Nano,
		time.RFC3339,
		"2006-01-02T15:04:05Z0700",
		"2006-01-02 15:04:05Z07:00",
		"2006-01-02 15:04:05",
		"2006-01-02T15:04:05",
		"2006/01/02 15:04:05",
		"2006:01:02 15:04:05",
		"2006-01-02",
	}
	for _, layout := range layouts {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC(), true
		}
	}
	return time.Time{}, false
}
