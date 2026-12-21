package media

import (
	"context"
	"fmt"
	"image"
	"image/color"
	"image/jpeg"
	_ "image/png"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
)

// ThumbJob describes one source asset to turn into a thumbnail JPEG.
type ThumbJob struct {
	ItemID     string
	SourcePath string
	OutputPath string
	IsVideo    bool
}

// ThumbOptions controls parallel thumbnail generation.
type ThumbOptions struct {
	Workers      int
	MaxWidth     int
	Quality      int
	SkipExisting bool
}

// ThumbSummary reports the outcome of a batch thumbnail run.
type ThumbSummary struct {
	Generated int      `json:"generated"`
	Skipped   int      `json:"skipped"`
	Failed    int      `json:"failed"`
	Errors    []string `json:"errors,omitempty"`
}

// GenerateThumbnails processes jobs across a worker pool using pure-Go decoding/downscaling
// for JPEG/PNG and falling back to ffmpeg for HEIC, WebP, and video poster frames.
func GenerateThumbnails(ctx context.Context, jobs []ThumbJob, opts ThumbOptions) ThumbSummary {
	if opts.Workers <= 0 {
		opts.Workers = runtime.NumCPU()
		if opts.Workers < 2 {
			opts.Workers = 2
		}
	}
	if opts.MaxWidth <= 0 {
		opts.MaxWidth = 200
	}
	if opts.Quality <= 0 || opts.Quality > 100 {
		opts.Quality = 82
	}

	var summary ThumbSummary
	if len(jobs) == 0 {
		return summary
	}

	jobCh := make(chan ThumbJob, len(jobs))
	for _, j := range jobs {
		jobCh <- j
	}
	close(jobCh)

	var mu sync.Mutex
	var wg sync.WaitGroup
	workers := opts.Workers
	if workers > len(jobs) {
		workers = len(jobs)
	}

	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range jobCh {
				if ctx.Err() != nil {
					return
				}
				if opts.SkipExisting {
					if info, err := os.Stat(j.OutputPath); err == nil && info.Size() > 0 {
						mu.Lock()
						summary.Skipped++
						mu.Unlock()
						continue
					}
				}
				if err := generateOne(ctx, j, opts.MaxWidth, opts.Quality); err != nil {
					mu.Lock()
					summary.Failed++
					if len(summary.Errors) < 25 {
						summary.Errors = append(summary.Errors, fmt.Sprintf("%s: %v", j.ItemID, err))
					}
					mu.Unlock()
					continue
				}
				mu.Lock()
				summary.Generated++
				mu.Unlock()
			}
		}()
	}

	wg.Wait()
	return summary
}

func generateOne(ctx context.Context, job ThumbJob, maxWidth, quality int) error {
	if err := os.MkdirAll(filepath.Dir(job.OutputPath), 0o755); err != nil {
		return fmt.Errorf("mkdir thumb dir: %w", err)
	}

	ext := strings.ToLower(filepath.Ext(job.SourcePath))
	useFFmpeg := job.IsVideo || ext == ".heic" || ext == ".heif" || ext == ".webp" || ext == ".mp4" || ext == ".mov" || ext == ".m4v"

	if !useFFmpeg {
		if err := generateGoThumb(job.SourcePath, job.OutputPath, maxWidth, quality); err == nil {
			return nil
		}
		// Fallback to ffmpeg if pure-Go decoder cannot handle the image variant.
	}

	return generateFFmpegThumb(ctx, job.SourcePath, job.OutputPath, maxWidth, job.IsVideo)
}

func generateGoThumb(srcPath, dstPath string, maxWidth, quality int) error {
	f, err := os.Open(srcPath)
	if err != nil {
		return err
	}
	defer f.Close()

	src, _, err := image.Decode(f)
	if err != nil {
		return err
	}

	dst := resizeBilinear(src, maxWidth)

	tmpPath := dstPath + ".tmp"
	out, err := os.Create(tmpPath)
	if err != nil {
		return err
	}
	if err := jpeg.Encode(out, dst, &jpeg.Options{Quality: quality}); err != nil {
		out.Close()
		os.Remove(tmpPath)
		return err
	}
	if err := out.Close(); err != nil {
		os.Remove(tmpPath)
		return err
	}
	return os.Rename(tmpPath, dstPath)
}

func generateFFmpegThumb(ctx context.Context, srcPath, dstPath string, maxWidth int, isVideo bool) error {
	ffmpegPath, err := exec.LookPath("ffmpeg")
	if err != nil {
		return fmt.Errorf("ffmpeg not found in PATH for %s", filepath.Ext(srcPath))
	}

	args := []string{"-y", "-loglevel", "error"}
	if isVideo {
		args = append(args, "-ss", "00:00:00.500")
	}
	args = append(args,
		"-i", srcPath,
		"-frames:v", "1",
		"-vf", fmt.Sprintf("scale='min(%d,iw)':-2", maxWidth),
		"-q:v", "4",
		dstPath,
	)

	cmd := exec.CommandContext(ctx, ffmpegPath, args...)
	if out, err := cmd.CombinedOutput(); err != nil {
		// Retry video at 0.0s in case video is shorter than 0.5s.
		if isVideo {
			retryArgs := []string{
				"-y", "-loglevel", "error",
				"-i", srcPath,
				"-frames:v", "1",
				"-vf", fmt.Sprintf("scale='min(%d,iw)':-2", maxWidth),
				"-q:v", "4",
				dstPath,
			}
			cmd2 := exec.CommandContext(ctx, ffmpegPath, retryArgs...)
			if out2, err2 := cmd2.CombinedOutput(); err2 != nil {
				return fmt.Errorf("ffmpeg failed: %v (%s)", err2, strings.TrimSpace(string(out2)))
			}
			return nil
		}
		return fmt.Errorf("ffmpeg failed: %v (%s)", err, strings.TrimSpace(string(out)))
	}
	return nil
}

// resizeBilinear scales src down so its width is at most maxWidth, preserving aspect ratio.
func resizeBilinear(src image.Image, maxWidth int) *image.RGBA {
	sb := src.Bounds()
	sw, sh := sb.Dx(), sb.Dy()
	if sw <= 0 || sh <= 0 {
		return image.NewRGBA(image.Rect(0, 0, 1, 1))
	}

	dw, dh := sw, sh
	if sw > maxWidth {
		dw = maxWidth
		dh = int(math.Round(float64(sh) * float64(maxWidth) / float64(sw)))
		if dh < 1 {
			dh = 1
		}
	}

	dst := image.NewRGBA(image.Rect(0, 0, dw, dh))
	if dw == sw && dh == sh {
		for y := 0; y < dh; y++ {
			for x := 0; x < dw; x++ {
				dst.Set(x, y, src.At(sb.Min.X+x, sb.Min.Y+y))
			}
		}
		return dst
	}

	xRatio := float64(sw) / float64(dw)
	yRatio := float64(sh) / float64(dh)

	for y := 0; y < dh; y++ {
		sy := (float64(y)+0.5)*yRatio - 0.5
		y0 := int(math.Floor(sy))
		y1 := y0 + 1
		fy := sy - float64(y0)
		if y0 < 0 {
			y0 = 0
			fy = 0
		}
		if y1 >= sh {
			y1 = sh - 1
		}
		for x := 0; x < dw; x++ {
			sx := (float64(x)+0.5)*xRatio - 0.5
			x0 := int(math.Floor(sx))
			x1 := x0 + 1
			fx := sx - float64(x0)
			if x0 < 0 {
				x0 = 0
				fx = 0
			}
			if x1 >= sw {
				x1 = sw - 1
			}

			r00, g00, b00, a00 := src.At(sb.Min.X+x0, sb.Min.Y+y0).RGBA()
			r10, g10, b10, a10 := src.At(sb.Min.X+x1, sb.Min.Y+y0).RGBA()
			r01, g01, b01, a01 := src.At(sb.Min.X+x0, sb.Min.Y+y1).RGBA()
			r11, g11, b11, a11 := src.At(sb.Min.X+x1, sb.Min.Y+y1).RGBA()

			w00 := (1 - fx) * (1 - fy)
			w10 := fx * (1 - fy)
			w01 := (1 - fx) * fy
			w11 := fx * fy

			r := uint8(math.Round((float64(r00)*w00 + float64(r10)*w10 + float64(r01)*w01 + float64(r11)*w11) / 257.0))
			g := uint8(math.Round((float64(g00)*w00 + float64(g10)*w10 + float64(g01)*w01 + float64(g11)*w11) / 257.0))
			b := uint8(math.Round((float64(b00)*w00 + float64(b10)*w10 + float64(b01)*w01 + float64(b11)*w11) / 257.0))
			a := uint8(math.Round((float64(a00)*w00 + float64(a10)*w10 + float64(a01)*w01 + float64(a11)*w11) / 257.0))

			dst.SetRGBA(x, y, color.RGBA{R: r, G: g, B: b, A: a})
		}
	}
	return dst
}
