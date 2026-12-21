package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/kon-rad/alphaarena/arena-data/pkg/agdl"
	"github.com/kon-rad/alphaarena/arena-data/pkg/ingest"
	"github.com/kon-rad/alphaarena/arena-data/pkg/s3sync"
	"github.com/kon-rad/alphaarena/arena-data/pkg/server"
)

const version = "0.1.0"

func main() {
	if len(os.Args) < 2 {
		printUsage()
		os.Exit(2)
	}

	cmd := os.Args[1]
	args := os.Args[2:]
	jsonOut := hasFlag(args, "--json")

	var err error
	switch cmd {
	case "init":
		err = runInit(args)
	case "ingest":
		err = runIngest(args)
	case "transform":
		err = runTransform(args)
	case "validate":
		err = runValidate(args)
	case "serve":
		err = runServe(args)
	case "push-s3":
		err = runPushS3(args)
	case "status":
		err = runStatus(args)
	case "version", "--version", "-v":
		if jsonOut {
			printJSON(map[string]any{"version": version, "specVersion": agdl.SpecVersion})
		} else {
			fmt.Printf("arena-data %s (spec %s)\n", version, agdl.SpecVersion)
		}
		return
	case "help", "--help", "-h":
		printUsage()
		return
	default:
		err = fmt.Errorf("unknown command %q (run 'arena-data help')", cmd)
	}

	if err != nil {
		if jsonOut {
			printJSON(map[string]any{"ok": false, "error": err.Error()})
		} else {
			fmt.Fprintf(os.Stderr, "error: %v\n", err)
		}
		os.Exit(1)
	}
}

func printUsage() {
	fmt.Print(`arena-data — Cross-platform AGDL v1 geo-temporal dataset engine for AlphaArena

Usage:
  arena-data <command> [flags]

Commands:
  init                                  Initialize local workspace (~/.arena-data) and bearer token
  ingest apple-photos [flags]           Index macOS Apple Photos Library into AGDL v1
  ingest folder <dir> [flags]           Scan a local photo/video folder (EXIF + ffprobe) into AGDL v1
  transform <file> --output <dir>       Transform CSV, GeoJSON, or GPX into AGDL v1
  validate <dir>                        Validate manifest.json, chunks, and items against agdl/1.0
  serve --dir <dir> [flags]             Run self-hosted AGDL v1 HTTP server (CORS + PNA + Range)
  push-s3 --dir <dir> --bucket <bkt>    Sync AGDL v1 dataset to S3 / R2 / MinIO / B2 (SigV4)
  status --dir <dir>                    Inspect dataset metadata, time range, bounds, and chunks
  version                               Print version and AGDL spec version

Global Flags:
  --json                                Emit structured JSON output on stdout (for AI agents)
`)
}

func runInit(args []string) error {
	fs := flag.NewFlagSet("init", flag.ContinueOnError)
	defaultDir := defaultWorkspaceDir()
	dir := fs.String("dir", defaultDir, "workspace directory")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := parseFlexibleFlags(fs, args); err != nil {
		return err
	}

	if err := os.MkdirAll(filepath.Join(*dir, "datasets"), 0o755); err != nil {
		return fmt.Errorf("create workspace: %w", err)
	}

	tokenBytes := make([]byte, 24)
	if _, err := rand.Read(tokenBytes); err != nil {
		return err
	}
	token := "ad_" + hex.EncodeToString(tokenBytes)

	cfgPath := filepath.Join(*dir, "config.json")
	created := false
	if _, err := os.Stat(cfgPath); os.IsNotExist(err) {
		cfg := map[string]any{
			"specVersion": agdl.SpecVersion,
			"defaultHost": "127.0.0.1",
			"defaultPort": 8787,
			"authMode":    "bearer",
			"bearerToken": token,
			"datasetsDir": filepath.Join(*dir, "datasets"),
		}
		data, _ := json.MarshalIndent(cfg, "", "  ")
		if err := os.WriteFile(cfgPath, append(data, '\n'), 0o600); err != nil {
			return err
		}
		created = true
	}

	out := map[string]any{
		"ok":         true,
		"workspace":  *dir,
		"configPath": cfgPath,
		"created":    created,
	}
	if created {
		out["bearerToken"] = token
	}
	if *asJSON {
		printJSON(out)
		return nil
	}
	fmt.Printf("Workspace ready: %s\n", *dir)
	fmt.Printf("Config file:     %s\n", cfgPath)
	if created {
		fmt.Printf("Bearer token:    %s\n", token)
	} else {
		fmt.Println("Config already existed (kept existing bearer token).")
	}
	return nil
}

func runIngest(args []string) error {
	if len(args) < 1 {
		return errors.New("usage: arena-data ingest <apple-photos|folder> [flags]")
	}
	sub := args[0]
	rest := args[1:]

	switch sub {
	case "apple-photos":
		fs := flag.NewFlagSet("ingest apple-photos", flag.ContinueOnError)
		lib := fs.String("library", ingest.DefaultApplePhotosLibrary(), "path to .photoslibrary")
		outDir := fs.String("output", filepath.Join(defaultWorkspaceDir(), "datasets", "apple-photos"), "output AGDL dataset directory")
		sourceID := fs.String("source-id", "apple-photos", "AGDL sourceId")
		name := fs.String("name", "Apple Photos Library", "dataset display name")
		thumbs := fs.Bool("thumbs", false, "generate 200px JPEG thumbnails")
		maxItems := fs.Int("max", 0, "maximum geo-tagged assets to index (0 = all)")
		asJSON := fs.Bool("json", false, "output JSON")
		if err := parseFlexibleFlags(fs, rest); err != nil {
			return err
		}

		res, err := ingest.IngestApplePhotos(context.Background(), ingest.ApplePhotosOptions{
			LibraryPath:    *lib,
			OutputDir:      *outDir,
			SourceID:       *sourceID,
			Name:           *name,
			MaxItems:       *maxItems,
			GenerateThumbs: *thumbs,
		})
		if err != nil {
			return err
		}
		if *asJSON {
			printJSON(map[string]any{"ok": true, "result": res})
			return nil
		}
		fmt.Printf("Indexed %d items (%d cloud-only skipped) from Apple Photos -> %s\n",
			res.IndexedItems, res.CloudOnlySkipped, res.OutputDir)
		if *thumbs {
			fmt.Printf("Thumbnails: %d generated, %d skipped, %d failed\n",
				res.Thumbnails.Generated, res.Thumbnails.Skipped, res.Thumbnails.Failed)
		}
		return nil

	case "folder":
		fs := flag.NewFlagSet("ingest folder", flag.ContinueOnError)
		outDir := fs.String("output", "", "output AGDL dataset directory")
		sourceID := fs.String("source-id", "", "AGDL sourceId")
		name := fs.String("name", "", "dataset display name")
		thumbs := fs.Bool("thumbs", false, "generate 200px JPEG thumbnails")
		maxItems := fs.Int("max", 0, "maximum geo-tagged items to index (0 = all)")
		asJSON := fs.Bool("json", false, "output JSON")
		if err := parseFlexibleFlags(fs, rest); err != nil {
			return err
		}
		if fs.NArg() < 1 {
			return errors.New("usage: arena-data ingest folder <dir> [--output <dir>] [--thumbs]")
		}
		inDir := fs.Arg(0)
		if *outDir == "" {
			*outDir = filepath.Join(defaultWorkspaceDir(), "datasets", filepath.Base(inDir))
		}

		res, err := ingest.IngestMediaFolder(context.Background(), ingest.MediaFolderOptions{
			InputDir:       inDir,
			OutputDir:      *outDir,
			SourceID:       *sourceID,
			Name:           *name,
			MaxItems:       *maxItems,
			GenerateThumbs: *thumbs,
		})
		if err != nil {
			return err
		}
		if *asJSON {
			printJSON(map[string]any{"ok": true, "result": res})
			return nil
		}
		fmt.Printf("Scanned %d media files: indexed %d geo-tagged items (%d skipped without GPS) -> %s\n",
			res.ScannedFiles, res.IndexedItems, res.SkippedNoGPS, res.OutputDir)
		if *thumbs {
			fmt.Printf("Thumbnails: %d generated, %d skipped, %d failed\n",
				res.Thumbnails.Generated, res.Thumbnails.Skipped, res.Thumbnails.Failed)
		}
		return nil

	default:
		return fmt.Errorf("unknown ingest source %q (supported: apple-photos, folder)", sub)
	}
}

func runTransform(args []string) error {
	fs := flag.NewFlagSet("transform", flag.ContinueOnError)
	outDir := fs.String("output", "", "output AGDL dataset directory (required)")
	sourceID := fs.String("source-id", "", "AGDL sourceId")
	name := fs.String("name", "", "dataset display name")
	kind := fs.String("kind", "", "dataset kind (default geo-events or gps-track)")
	latCol := fs.String("lat", "", "latitude column name (CSV)")
	lonCol := fs.String("lon", "", "longitude column name (CSV)")
	altCol := fs.String("alt", "", "altitude column name (CSV)")
	timeCol := fs.String("time", "", "timestamp column/property name")
	titleCol := fs.String("title", "", "title column/property name")
	captionCol := fs.String("caption", "", "caption column/property name")
	placeCol := fs.String("place", "", "placeName column/property name")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := parseFlexibleFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() < 1 {
		return errors.New("usage: arena-data transform <file.(csv|geojson|gpx)> --output <dir> [flags]")
	}
	inFile := fs.Arg(0)
	if *outDir == "" {
		return errors.New("--output <dir> is required")
	}

	res, err := ingest.TransformTabular(ingest.TabularOptions{
		InputPath:  inFile,
		OutputDir:  *outDir,
		SourceID:   *sourceID,
		Name:       *name,
		Kind:       *kind,
		LatCol:     *latCol,
		LonCol:     *lonCol,
		AltCol:     *altCol,
		TimeCol:    *timeCol,
		TitleCol:   *titleCol,
		CaptionCol: *captionCol,
		PlaceCol:   *placeCol,
	})
	if err != nil {
		return err
	}
	if *asJSON {
		printJSON(map[string]any{"ok": true, "result": res})
		return nil
	}
	fmt.Printf("Transformed %s (%s): %d/%d items written across %d chunks -> %s\n",
		res.InputPath, res.Format, res.IndexedItems, res.TotalRecords, len(res.Manifest.Chunks), res.OutputDir)
	return nil
}

func runValidate(args []string) error {
	fs := flag.NewFlagSet("validate", flag.ContinueOnError)
	asJSON := fs.Bool("json", false, "output JSON")
	if err := parseFlexibleFlags(fs, args); err != nil {
		return err
	}
	if fs.NArg() < 1 {
		return errors.New("usage: arena-data validate <dir> [--json]")
	}
	dir := fs.Arg(0)
	res, err := agdl.ValidateDatasetDir(dir)
	if err != nil {
		return err
	}
	if *asJSON {
		printJSON(res)
		if !res.Valid {
			os.Exit(1)
		}
		return nil
	}
	if res.Valid {
		fmt.Printf("VALID %s dataset %q: %d items in %d chunks\n",
			res.SpecVersion, res.SourceID, res.ItemCount, res.ChunkCount)
		return nil
	}
	fmt.Printf("INVALID dataset %q (%d errors):\n", res.SourceID, len(res.Errors))
	for _, e := range res.Errors {
		fmt.Printf("  - %s\n", e)
	}
	os.Exit(1)
	return nil
}

func runServe(args []string) error {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	dir := fs.String("dir", "", "AGDL dataset directory (required)")
	host := fs.String("host", "127.0.0.1", "bind host")
	port := fs.Int("port", 8787, "bind port")
	authMode := fs.String("auth", "", "auth mode: none, bearer, api-key")
	token := fs.String("token", "", "bearer token or API key")
	corsOrigin := fs.String("cors-origin", "*", "Access-Control-Allow-Origin value")
	asJSON := fs.Bool("json", false, "emit startup info as JSON")
	if err := parseFlexibleFlags(fs, args); err != nil {
		return err
	}
	if *dir == "" && fs.NArg() >= 1 {
		*dir = fs.Arg(0)
	}
	if *dir == "" {
		return errors.New("usage: arena-data serve --dir <dir> [--port 8787] [--host 127.0.0.1] [--token <tok>]")
	}

	srv, err := server.New(server.Config{
		Dir:        *dir,
		Host:       *host,
		Port:       *port,
		AuthMode:   *authMode,
		Token:      *token,
		CORSOrigin: *corsOrigin,
		Version:    version,
	})
	if err != nil {
		return err
	}

	url := fmt.Sprintf("http://%s", srv.Addr())
	if *asJSON {
		printJSON(map[string]any{
			"ok":          true,
			"url":         url,
			"manifestUrl": url + "/v1/manifest.json",
			"healthUrl":   url + "/v1/health",
			"dir":         *dir,
		})
	} else {
		fmt.Printf("arena-data AGDL v1 server listening on %s\n", url)
		fmt.Printf("  Dataset:  %s\n", *dir)
		fmt.Printf("  Manifest: %s/v1/manifest.json\n", url)
		fmt.Printf("  Status:   %s/\n", url)
	}
	return srv.ListenAndServe()
}

func runPushS3(args []string) error {
	fs := flag.NewFlagSet("push-s3", flag.ContinueOnError)
	dir := fs.String("dir", "", "AGDL dataset directory (required)")
	bucket := fs.String("bucket", "", "S3-compatible bucket name (required)")
	endpoint := fs.String("endpoint", "", "S3-compatible endpoint URL")
	region := fs.String("region", "auto", "S3 region (e.g. auto, us-east-1)")
	prefix := fs.String("prefix", "", "key prefix inside bucket")
	accessKey := fs.String("access-key", os.Getenv("AWS_ACCESS_KEY_ID"), "S3 access key ID")
	secretKey := fs.String("secret-key", os.Getenv("AWS_SECRET_ACCESS_KEY"), "S3 secret access key")
	forcePath := fs.Bool("force-path-style", false, "force path-style S3 URLs")
	thumbsOnly := fs.Bool("thumbs-only", false, "skip media/full/* and upload manifest, chunks, and thumbnails only")
	dryRun := fs.Bool("dry-run", false, "compute hashes and list uploads without sending HTTP requests")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := parseFlexibleFlags(fs, args); err != nil {
		return err
	}
	if *dir == "" || *bucket == "" {
		return errors.New("usage: arena-data push-s3 --dir <dir> --bucket <bkt> [--endpoint <url>] [--region auto]")
	}

	res, err := s3sync.Sync(context.Background(), s3sync.Config{
		Dir:            *dir,
		Bucket:         *bucket,
		Endpoint:       *endpoint,
		Region:         *region,
		Prefix:         *prefix,
		AccessKey:      *accessKey,
		SecretKey:      *secretKey,
		ForcePathStyle: *forcePath,
		ThumbsOnly:     *thumbsOnly,
		DryRun:         *dryRun,
	})
	if err != nil {
		return err
	}
	if *asJSON {
		printJSON(map[string]any{"ok": true, "result": res})
		return nil
	}
	mode := "Synced"
	if res.DryRun {
		mode = "Dry-run"
	}
	fmt.Printf("%s %s -> s3://%s/%s: %d uploaded (%d bytes), %d unchanged, %d full-media skipped\n",
		mode, *dir, res.Bucket, res.Prefix, res.Uploaded, res.BytesUploaded, res.SkippedCached, res.SkippedFull)
	return nil
}

func runStatus(args []string) error {
	fs := flag.NewFlagSet("status", flag.ContinueOnError)
	dir := fs.String("dir", "", "AGDL dataset directory")
	asJSON := fs.Bool("json", false, "output JSON")
	if err := parseFlexibleFlags(fs, args); err != nil {
		return err
	}
	if *dir == "" && fs.NArg() >= 1 {
		*dir = fs.Arg(0)
	}
	if *dir == "" {
		return errors.New("usage: arena-data status --dir <dir> [--json]")
	}

	m, err := agdl.LoadManifest(*dir)
	if err != nil {
		return err
	}
	validation, _ := agdl.ValidateDatasetDir(*dir)

	if *asJSON {
		printJSON(map[string]any{
			"ok":         true,
			"dir":        *dir,
			"manifest":   m,
			"validation": validation,
		})
		return nil
	}
	fmt.Printf("Dataset:     %s (%s)\n", m.Name, m.SourceID)
	fmt.Printf("Spec:        %s | Kind: %s\n", m.SpecVersion, m.Kind)
	fmt.Printf("Items:       %d across %d monthly chunks\n", m.ItemCount, len(m.Chunks))
	if m.TimeRange != nil {
		fmt.Printf("Time Range:  %s -> %s\n", m.TimeRange.Start, m.TimeRange.End)
	}
	if len(m.Bounds) == 4 {
		fmt.Printf("Bounds:      [%.4f, %.4f, %.4f, %.4f]\n", m.Bounds[0], m.Bounds[1], m.Bounds[2], m.Bounds[3])
	}
	if validation != nil {
		fmt.Printf("Valid:       %v\n", validation.Valid)
	}
	return nil
}

func defaultWorkspaceDir() string {
	home, err := os.UserHomeDir()
	if err != nil {
		return ".arena-data"
	}
	return filepath.Join(home, ".arena-data")
}

func hasFlag(args []string, name string) bool {
	for _, a := range args {
		if a == name || strings.HasPrefix(a, name+"=") {
			return true
		}
	}
	return false
}

func printJSON(v any) {
	enc := json.NewEncoder(os.Stdout)
	enc.SetIndent("", "  ")
	_ = enc.Encode(v)
}

// parseFlexibleFlags allows flags to appear before or after positional arguments.
func parseFlexibleFlags(fs *flag.FlagSet, args []string) error {
	var flags []string
	var pos []string

	boolFlags := make(map[string]bool)
	fs.VisitAll(func(f *flag.Flag) {
		if bf, ok := f.Value.(interface{ IsBoolFlag() bool }); ok && bf.IsBoolFlag() {
			boolFlags[f.Name] = true
		}
	})

	for i := 0; i < len(args); i++ {
		a := args[i]
		if a == "--" {
			pos = append(pos, args[i+1:]...)
			break
		}
		if strings.HasPrefix(a, "-") && a != "-" {
			flags = append(flags, a)
			name := strings.TrimLeft(a, "-")
			if eq := strings.IndexByte(name, '='); eq >= 0 {
				continue
			}
			if !boolFlags[name] && i+1 < len(args) {
				i++
				flags = append(flags, args[i])
			}
		} else {
			pos = append(pos, a)
		}
	}

	reordered := append(flags, pos...)
	return fs.Parse(reordered)
}
