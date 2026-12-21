package agdl

const (
	// SpecVersion is the canonical AlphaArena Geo Data Layer wire format version.
	SpecVersion = "agdl/1.0"
)

// Manifest describes a complete AGDL v1 dataset (manifest.json or GET /v1/manifest.json).
type Manifest struct {
	SpecVersion         string        `json:"specVersion"`
	SourceID            string        `json:"sourceId"`
	Name                string        `json:"name"`
	Description         string        `json:"description,omitempty"`
	Kind                string        `json:"kind"`
	GeneratedAt         string        `json:"generatedAt"`
	ItemCount           int           `json:"itemCount"`
	TimeRange           *TimeRange    `json:"timeRange,omitempty"`
	Bounds              []float64     `json:"bounds,omitempty"` // [west, south, east, north]
	Capabilities        Capabilities  `json:"capabilities"`
	Endpoints           *Endpoints    `json:"endpoints,omitempty"`
	Chunks              []ChunkRef    `json:"chunks"`
	DefaultPlayerConfig *PlayerConfig `json:"defaultPlayerConfig,omitempty"`
}

// TimeRange holds ISO-8601 / RFC3339 start and end timestamps for a dataset or chunk.
type TimeRange struct {
	Start string `json:"start"`
	End   string `json:"end"`
}

// Capabilities declares what features a dataset or AGDL server supports.
type Capabilities struct {
	TimeRangeQuery bool `json:"timeRangeQuery"`
	BBoxQuery      bool `json:"bboxQuery"`
	Chunks         bool `json:"chunks"`
	Thumbnails     bool `json:"thumbnails"`
	Video          bool `json:"video"`
	LiveUpdates    bool `json:"liveUpdates"`
}

// Endpoints declares HTTP API routes when served by an AGDL v1 server.
type Endpoints struct {
	Items         string `json:"items,omitempty"`
	ChunkTemplate string `json:"chunkTemplate,omitempty"`
	Health        string `json:"health,omitempty"`
}

// ChunkRef indexes a single monthly chunk file under chunks/YYYY-MM.json.
type ChunkRef struct {
	ID    string `json:"id"`
	Start string `json:"start"`
	End   string `json:"end"`
	Count int    `json:"count"`
	Path  string `json:"path"`
}

// ClusteringConfig controls billboard clustering on the Cesium globe.
type ClusteringConfig struct {
	Enabled    bool `json:"enabled"`
	PixelRange int  `json:"pixelRange"`
}

// PlayerConfig defines how a dataset renders and behaves during Time-Machine playback.
type PlayerConfig struct {
	RenderStyle      string            `json:"renderStyle"`
	PinSize          string            `json:"pinSize"`
	Persistence      string            `json:"persistence"`
	WindowDurationMs *int64            `json:"windowDurationMs,omitempty"`
	CameraBehavior   string            `json:"cameraBehavior"`
	CameraAltitudeM  float64           `json:"cameraAltitudeM"`
	CameraPriority   int               `json:"cameraPriority"`
	PopEffect        string            `json:"popEffect"`
	VideoAutoplay    string            `json:"videoAutoplay"`
	Clustering       *ClusteringConfig `json:"clustering,omitempty"`
	AccentColor      string            `json:"accentColor"`
	MaxVisiblePins   int               `json:"maxVisiblePins"`
}

// DefaultPlayerConfig returns the standard AGDL v1 playback defaults (optimized for photo/video pins).
func DefaultPlayerConfig() *PlayerConfig {
	return &PlayerConfig{
		RenderStyle:     "thumbnail-pin",
		PinSize:         "md",
		Persistence:     "stay",
		CameraBehavior:  "center",
		CameraAltitudeM: 12000,
		CameraPriority:  10,
		PopEffect:       "scale-pop",
		VideoAutoplay:   "click-only",
		Clustering: &ClusteringConfig{
			Enabled:    true,
			PixelRange: 42,
		},
		AccentColor:    "#38bdf8",
		MaxVisiblePins: 600,
	}
}

// DefaultTabularPlayerConfig returns sensible playback defaults for non-media geo-temporal datasets.
func DefaultTabularPlayerConfig() *PlayerConfig {
	return &PlayerConfig{
		RenderStyle:     "dot",
		PinSize:         "sm",
		Persistence:     "stay",
		CameraBehavior:  "none",
		CameraAltitudeM: 25000,
		CameraPriority:  5,
		PopEffect:       "pulse",
		VideoAutoplay:   "click-only",
		Clustering: &ClusteringConfig{
			Enabled:    true,
			PixelRange: 36,
		},
		AccentColor:    "#f59e0b",
		MaxVisiblePins: 1000,
	}
}

// Item represents a single geo-temporal record in AGDL v1.
type Item struct {
	ID             string         `json:"id"`
	Timestamp      string         `json:"timestamp"`
	TimestampMs    int64          `json:"timestampMs"`
	EndTimestampMs *int64         `json:"endTimestampMs"`
	Geometry       Geometry       `json:"geometry"`
	Title          string         `json:"title,omitempty"`
	Caption        string         `json:"caption,omitempty"`
	PlaceName      string         `json:"placeName,omitempty"`
	Tags           []string       `json:"tags,omitempty"`
	Media          *Media         `json:"media,omitempty"`
	Properties     map[string]any `json:"properties,omitempty"`
}

// Geometry is a GeoJSON-compatible geometry object (Point with [lon, lat] or [lon, lat, alt]).
type Geometry struct {
	Type        string    `json:"type"`
	Coordinates []float64 `json:"coordinates"`
}

// Media attaches photo or video assets to a geo-temporal item.
type Media struct {
	Type        string   `json:"type"` // "image", "video", or "none"
	MimeType    string   `json:"mimeType,omitempty"`
	ThumbURL    string   `json:"thumbUrl,omitempty"`
	FullURL     string   `json:"fullUrl,omitempty"`
	Width       int      `json:"width,omitempty"`
	Height      int      `json:"height,omitempty"`
	DurationSec *float64 `json:"durationSec"`
	Heading     *float64 `json:"heading,omitempty"`
}

// ChunkFile is the on-disk JSON envelope for chunks/YYYY-MM.json.
type ChunkFile struct {
	SpecVersion string `json:"specVersion"`
	SourceID    string `json:"sourceId"`
	ChunkID     string `json:"chunkId"`
	Count       int    `json:"count"`
	Items       []Item `json:"items"`
}
