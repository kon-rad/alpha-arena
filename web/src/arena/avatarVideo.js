/** A low-poly broadcast portrait. Longitude slices define the cheeks, chin and brow. */
const faces = {
  kestrel: { width: 57, angle: 0.18, color: '#82d9b9', slope: 1.12 },
  atlas: { width: 66, angle: -0.16, color: '#e6bb79', slope: 0.94 },
  mira: { width: 55, angle: 0.07, color: '#99bbef', slope: 1.23 },
};

export function animatePortrait(canvas, video, persona, readMouth) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return () => {};
  const face = faces[persona.id] || faces.kestrel;
  const color = /^#[a-f\d]{6}$/i.test(persona.accent)
    ? persona.accent
    : face.color;
  const width = 384,
    height = 224;
  canvas.width = width;
  canvas.height = height;
  let id,
    stream,
    last = -100;
  function render(now) {
    const t = now / 1000,
      yaw = face.angle + Math.sin(t * 0.28) * 0.09;
    const tilt = Math.sin(t * 0.33) * 1.8;
    function point(x, y, z) {
      const rotatedX = x * Math.cos(yaw) + z * Math.sin(yaw);
      return [width / 2 + rotatedX, 109 + y + tilt - z * 0.045];
    }
    function line(points, alpha = 1, thickness = 1) {
      ctx.globalAlpha = alpha;
      ctx.strokeStyle = color;
      ctx.lineWidth = thickness;
      ctx.beginPath();
      points.forEach(([x, y, z], i) =>
        i ? ctx.lineTo(...point(x, y, z)) : ctx.moveTo(...point(x, y, z)),
      );
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#09151d';
    ctx.fillRect(0, 0, width, height);
    const glow = ctx.createRadialGradient(190, 108, 6, 190, 108, 153);
    glow.addColorStop(0, color + '38');
    glow.addColorStop(1, color + '00');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = color;
    ctx.globalAlpha = 0.23;
    for (let x = 8; x < width; x += 14)
      for (let y = 6; y < height; y += 14) ctx.fillRect(x, y, 0.85, 0.85);
    // Export the same animated surface as a MediaStream on captureStream browsers.
    const rings = [
      [-87, 16, 19],
      [-79, 38, 33],
      [-63, 51, 46],
      [-43, 58, 51],
      [-24, 57, 52],
      [-5, 54, 51],
      [16, 50, 47],
      [34, 43, 41],
      [52, 33, 34],
      [63, 20, 25],
      [68, 9, 15],
    ];
    const row = (ring, n) => {
      const [y, w, d] = ring,
        theta = (n * Math.PI) / 12;
      return [
        Math.sin(theta) * w * (face.width / 57),
        y,
        Math.cos(theta) * d * face.slope,
      ];
    };
    // Solid silhouette gives the face depth against the data grid.
    const outline = rings
      .map((r) => row(r, -6))
      .concat(rings.toReversed().map((r) => row(r, 6)));
    ctx.beginPath();
    outline.forEach((p, i) =>
      i ? ctx.lineTo(...point(...p)) : ctx.moveTo(...point(...p)),
    );
    ctx.closePath();
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#102b34';
    ctx.fill();
    for (let r = 0; r < rings.length; r++) {
      const mesh = [];
      for (let n = -6; n <= 6; n++) {
        mesh.push(row(rings[r], n));
        if (r) {
          line([row(rings[r - 1], n), row(rings[r], n)], 0.38);
          if (n < 6) line([row(rings[r - 1], n), row(rings[r], n + 1)], 0.16);
        }
      }
      line(mesh, 0.58);
    }
    line(
      [
        [-24, 53, 12],
        [-23, 79, 7],
        [-66, 91, -8],
        [-103, 113, -12],
      ],
      0.92,
      2,
    );
    line(
      [
        [24, 53, 12],
        [23, 79, 7],
        [66, 91, -8],
        [103, 113, -12],
      ],
      0.92,
      2,
    );
    line(
      [
        [-66, 91, -8],
        [-22, 101, 33],
        [0, 110, 34],
        [22, 101, 33],
        [66, 91, -8],
      ],
      0.6,
    );
    line(
      [
        [-36, -25, 42],
        [-19, -30, 55],
        [-9, -26, 57],
      ],
      0.98,
      2.5,
    );
    line(
      [
        [36, -25, 42],
        [19, -30, 55],
        [9, -26, 57],
      ],
      0.98,
      2.5,
    );
    const blink = t % 4.3 < 0.13 ? 0 : 3;
    for (const side of [-1, 1]) {
      line(
        [
          [side * 33, -16, 46],
          [side * 21, -18 - blink, 54],
          [side * 10, -16, 56],
          [side * 20, -15 + blink, 54],
          [side * 33, -16, 46],
        ],
        0.95,
        1.5,
      );
      if (blink) {
        const [x, y] = point(side * 21, -16, 55);
        ctx.globalAlpha = 0.95;
        ctx.fillStyle = color;
        ctx.fillRect(x - 2, y - 2, 4, 4);
      }
    }
    line(
      [
        [2, -17, 56],
        [-4, 6, 66],
        [-8, 12, 67],
        [1, 15, 70],
        [10, 12, 61],
      ],
      0.9,
      1.6,
    );
    const jaw = Math.max(0, Math.min(1, readMouth() || 0)) * 10;
    const lips = [
      [-18, 33, 45],
      [-6, 30, 51],
      [0, 31, 52],
      [6, 30, 51],
      [18, 33, 45],
      [7, 35 + jaw, 49],
      [-6, 35 + jaw, 49],
      [-18, 33, 45],
    ];
    ctx.beginPath();
    lips.forEach((p, i) =>
      i ? ctx.lineTo(...point(...p)) : ctx.moveTo(...point(...p)),
    );
    ctx.globalAlpha = 1;
    ctx.fillStyle = '#061014';
    ctx.fill();
    line(lips, 1, 1.7);
    ctx.globalAlpha = 0.12;
    ctx.fillStyle = '#010506';
    for (let y = 1; y < height; y += 4) ctx.fillRect(0, y, width, 1);
  }
  function tick(now) {
    if (now - last >= 40) {
      render(now);
      last = now;
    }
    id = requestAnimationFrame(tick);
  }
  render(0);
  if (canvas.captureStream) {
    try {
      stream = canvas.captureStream(25);
      video.srcObject = stream;
      video.play().catch(() => {});
    } catch {
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
    }
  }
  // Keep the canvas visible beneath the video until its first frame arrives.
  id = requestAnimationFrame(tick);
  return () => {
    cancelAnimationFrame(id);
    stream?.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
  };
}

export function cameraFrame(video) {
  if (!video?.videoWidth || !video.videoHeight || video.readyState < 2)
    return null;
  const canvas = document.createElement('canvas');
  const scale = Math.min(
    1,
    384 / Math.max(video.videoWidth, video.videoHeight),
  );
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.68);
}
