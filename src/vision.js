import { decodeGrid, FORMAT, gridBounds, markerCorners } from './format.js';

function luminance({ data, width, height }) {
  const pixels = new Uint8Array(width * height);
  for (let i = 0, j = 0; i < pixels.length; i++, j += 4) {
    pixels[i] = (77 * data[j] + 150 * data[j + 1] + 29 * data[j + 2] + 128) >>> 8;
  }
  return { pixels, width, height };
}

function darkMask({ pixels, width, height }) {
  const stride = width + 1;
  const sums = new Uint32Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += pixels[y * width + x];
      sums[(y + 1) * stride + x + 1] = sums[y * stride + x + 1] + row;
    }
  }

  const radius = Math.max(7, Math.round(Math.min(width, height) * 0.036));
  const mask = new Uint8Array(pixels.length);
  for (let y = 0; y < height; y++) {
    const top = Math.max(0, y - radius);
    const bottom = Math.min(height, y + radius + 1);
    for (let x = 0; x < width; x++) {
      const left = Math.max(0, x - radius);
      const right = Math.min(width, x + radius + 1);
      const total = sums[bottom * stride + right] - sums[top * stride + right]
        - sums[bottom * stride + left] + sums[top * stride + left];
      const mean = total / ((right - left) * (bottom - top));
      const index = y * width + x;
      mask[index] = Number(pixels[index] < mean - Math.max(3, mean * 0.026));
    }
  }
  return mask;
}

const cross = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

function convexHull(points) {
  points.sort((a, b) => a.x - b.x || a.y - b.y);
  function halfHull(ordered) {
    const half = [];
    for (const point of ordered) {
      while (half.length > 1 && cross(half.at(-2), half.at(-1), point) <= 0) half.pop();
      half.push(point);
    }
    half.pop();
    return half;
  }
  return halfHull(points).concat(halfHull(points.reverse()));
}

function fitQuad(hull) {
  if (hull.length < 4) return null;
  const quad = hull.slice();
  while (quad.length > 4) {
    let weakest = 0;
    let smallestArea = Infinity;
    for (let i = 0; i < quad.length; i++) {
      const area = cross(quad.at(i - 1), quad[i], quad[(i + 1) % quad.length]);
      if (area < smallestArea) {
        smallestArea = area;
        weakest = i;
      }
    }
    quad.splice(weakest, 1);
  }
  const area = (cross(quad[0], quad[1], quad[2]) + cross(quad[0], quad[2], quad[3])) / 2;
  // Reject rounded contours before trying to read the ring.
  for (const point of hull) {
    const edgeDistances = quad.map((a, i) => {
      const b = quad[(i + 1) % 4];
      return Math.abs(cross(a, b, point)) / distance(a, b);
    });
    if (Math.min(...edgeDistances) > Math.max(1.5, Math.sqrt(area) * 0.17)) return null;
  }
  return { corners: quad, area };
}

// A homography maps canonical screen coordinates directly to camera coordinates.
function homography(from, to) {
  const matrix = from.flatMap(({ x, y }, i) => {
    const { x: u, y: v } = to[i];
    return [[x, y, 1, 0, 0, 0, -x * u, -y * u, u], [0, 0, 0, x, y, 1, -x * v, -y * v, v]];
  });
  for (let col = 0; col < 8; col++) {
    let pivot = col;
    for (let row = col + 1; row < 8; row++) {
      if (Math.abs(matrix[row][col]) > Math.abs(matrix[pivot][col])) pivot = row;
    }
    if (Math.abs(matrix[pivot][col]) < 1e-9) return null;
    [matrix[col], matrix[pivot]] = [matrix[pivot], matrix[col]];
    const divisor = matrix[col][col];
    for (let j = col; j < 9; j++) matrix[col][j] /= divisor;
    for (let row = 0; row < 8; row++) {
      if (row === col) continue;
      const scale = matrix[row][col];
      for (let j = col; j < 9; j++) matrix[row][j] -= scale * matrix[col][j];
    }
  }
  const [a, b, c, d, e, f, g, h] = matrix.map(row => row[8]);
  return (x, y) => {
    const z = g * x + h * y + 1;
    return { x: (a * x + b * y + c) / z, y: (d * x + e * y + f) / z };
  };
}

function sample({ pixels, width, height }, { x, y }) {
  // Image samples lie at pixel centers. Replicate the image's outermost pixels.
  const u = Math.min(width - 1, Math.max(0, x - 0.5));
  const v = Math.min(height - 1, Math.max(0, y - 0.5));
  const left = Math.floor(u);
  const top = Math.floor(v);
  const right = Math.min(left + 1, width - 1);
  const bottom = Math.min(top + 1, height - 1);
  const dx = u - left;
  const dy = v - top;
  const p = pixels[top * width + left] * (1 - dx) + pixels[top * width + right] * dx;
  const q = pixels[bottom * width + left] * (1 - dx) + pixels[bottom * width + right] * dx;
  return p * (1 - dy) + q * dy;
}

function median(values) {
  values.sort((a, b) => a - b);
  return values[values.length >>> 1];
}

function readMarker(image, quad, style) {
  const units = markerCorners({ x: 0, y: 0 }, { size: 1 });
  const project = homography(units, quad.corners);
  if (!project) return null;
  const read = (u, v) => sample(image, project(u, v));
  const band = radius => [-0.2, 0, 0.2].flatMap(offset => [
    read(-radius, offset), read(radius, offset), read(offset, -radius), read(offset, radius),
  ]);
  const ring = band(0.5 - style.border / style.size / 2);
  const moat = band((style.size - 2 * style.border + style.dotSize) / (4 * style.size));
  const black = median(ring);
  const white = median(moat);
  const contrast = white - black;
  if (contrast < 12) return null;
  const threshold = (black + white) / 2;
  const support = ring.filter(value => value < threshold).length + moat.filter(value => value > threshold).length;
  if (support < 20) return null;
  const center = median([read(0, 0), read(-0.07, 0), read(0.07, 0), read(0, -0.07), read(0, 0.07)]);
  const darkness = (white - center) / contrast;
  if (darkness > 0.34 && darkness < 0.65) return null;
  return { ...quad, center: project(0, 0), black, white, orientation: darkness >= 0.65, score: support + contrast / 32 };
}

function findMarkers(image, style) {
  const { width, height, pixels } = image;
  const mask = darkMask(image);
  const queue = new Int32Array(pixels.length);
  const rowLeft = new Int32Array(height);
  const rowRight = new Int32Array(height);
  const maxDimension = Math.max(width, height) * 0.24;
  const markers = [];

  for (let start = 0; start < mask.length; start++) {
    if (!mask[start]) continue;
    mask[start] = 0;
    queue[0] = start;
    let length = 1;
    let left = width;
    let right = -1;
    let top = height;
    let bottom = -1;

    for (let head = 0; head < length; head++) {
      const index = queue[head];
      const x = index % width;
      const y = (index - x) / width;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      if (x > 0 && mask[index - 1]) {
        mask[index - 1] = 0;
        queue[length++] = index - 1;
      }
      if (x + 1 < width && mask[index + 1]) {
        mask[index + 1] = 0;
        queue[length++] = index + 1;
      }
      if (y > 0 && mask[index - width]) {
        mask[index - width] = 0;
        queue[length++] = index - width;
      }
      if (y + 1 < height && mask[index + width]) {
        mask[index + width] = 0;
        queue[length++] = index + width;
      }
    }

    const boxWidth = right - left + 1;
    const boxHeight = bottom - top + 1;
    if (length < 18 || boxWidth < 6 || boxHeight < 6 || boxWidth > maxDimension || boxHeight > maxDimension) continue;
    if (boxWidth > 3.4 * boxHeight || boxHeight > 3.4 * boxWidth) continue;
    if (length / (boxWidth * boxHeight) < 0.13) continue;

    rowLeft.fill(width, top, bottom + 1);
    rowRight.fill(-1, top, bottom + 1);
    for (let i = 0; i < length; i++) {
      const index = queue[i];
      const x = index % width;
      const y = (index - x) / width;
      rowLeft[y] = Math.min(rowLeft[y], x);
      rowRight[y] = Math.max(rowRight[y], x);
    }
    const points = [];
    for (let y = top; y <= bottom; y++) {
      if (rowRight[y] < 0) continue;
      points.push({ x: rowLeft[y] + 0.5, y: y + 0.5 }, { x: rowRight[y] + 0.5, y: y + 0.5 });
    }
    const quad = fitQuad(convexHull(points));
    if (!quad || length > quad.area * 0.98) continue;
    const marker = readMarker(image, quad, style);
    if (marker) markers.push(marker);
  }

  return markers.sort((a, b) => b.score - a.score);
}

function orderedMarkers(markers, origin) {
  const x = markers.reduce((sum, marker) => sum + marker.center.x, 0) / 4;
  const y = markers.reduce((sum, marker) => sum + marker.center.y, 0) / 4;
  const angle = marker => Math.atan2(marker.center.y - y, marker.center.x - x);
  markers.sort((a, b) => angle(a) - angle(b));
  const start = markers.indexOf(origin);
  return markers.slice(start).concat(markers.slice(0, start));
}

function markerFit(project, expected, found, style) {
  const projected = markerCorners(expected, style).map(({ x, y }) => project(x, y));
  // Match the clockwise corner order with an arbitrary starting corner.
  let best = Infinity;
  for (let shift = 0; shift < 4; shift++) {
    const meanError = projected.reduce((sum, point, i) => sum + distance(point, found.corners[(i + shift) % 4]), 0) / 4;
    best = Math.min(best, meanError);
  }
  return best / Math.sqrt(found.area);
}

function selectBoard(candidates, image, format) {
  const ordinary = candidates.filter(marker => !marker.orientation).slice(0, 14);
  const oriented = candidates.filter(marker => marker.orientation).slice(0, 8);
  const { x, y, width, height } = gridBounds(format);
  const gridCorners = [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }];
  let best = null;

  for (const origin of oriented) {
    for (let a = 0; a < ordinary.length - 2; a++) {
      for (let b = a + 1; b < ordinary.length - 1; b++) {
        for (let c = b + 1; c < ordinary.length; c++) {
          const markers = orderedMarkers([origin, ordinary[a], ordinary[b], ordinary[c]], origin);
          const centers = markers.map(marker => marker.center);
          if (centers.some((point, i) => cross(point, centers[(i + 1) % 4], centers[(i + 2) % 4]) <= 0)) continue;
          const project = homography(format.markers, centers);
          if (!project) continue;
          const inside = gridCorners.every(({ x, y }) => {
            const point = project(x, y);
            return point.x >= 0 && point.x < image.width && point.y >= 0 && point.y < image.height;
          });
          if (!inside) continue;
          const errors = markers.map((marker, i) => markerFit(project, format.markers[i], marker, format.markerStyle));
          if (errors.some(error => error > 0.33)) continue;
          const error = errors.reduce((sum, value) => sum + value, 0) / 4;
          if (!best || error < best.error) best = { markers, project, error };
        }
      }
    }
  }
  return best;
}

function gridSamples(image, { project, markers }, format) {
  const { grid } = format;
  const { x, y } = gridBounds(format);
  const strength = new Float32Array(grid.columns * grid.rows);
  const offsets = [-0.2, 0, 0.2];
  const calibration = homography(format.markers, [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }]);
  const interpolate = (key, u, v) => (markers[0][key] * (1 - u) + markers[1][key] * u) * (1 - v)
    + (markers[3][key] * (1 - u) + markers[2][key] * u) * v;
  for (let row = 0; row < grid.rows; row++) {
    for (let column = 0; column < grid.columns; column++) {
      const centerX = x + (column + 0.5) * grid.cellSize;
      const centerY = y + (row + 0.5) * grid.cellSize;
      const region = offsets.flatMap(dy => offsets.map(dx => sample(image, project(centerX + dx * grid.cellSize, centerY + dy * grid.cellSize))));
      const { x: u, y: v } = calibration(centerX, centerY);
      const black = interpolate('black', u, v);
      const white = interpolate('white', u, v);
      strength[row * grid.columns + column] = (median(region) - black) / Math.max(12, white - black);
    }
  }
  return strength;
}

function classifyGrid(samples, { columns, rows }) {
  const bits = new Uint8Array(samples.length);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < columns; col++) {
      const values = [];
      for (let y = Math.max(0, row - 3); y <= Math.min(rows - 1, row + 3); y++) {
        const left = Math.max(0, col - 3);
        const right = Math.min(columns - 1, col + 3);
        for (let x = left; x <= right; x++) values.push(samples[y * columns + x]);
      }
      values.sort((a, b) => a - b);
      const dark = values[Math.floor(values.length * 0.15)];
      const light = values[Math.floor(values.length * 0.85)];
      // Adapt only where the neighborhood contains both shades. Solid runs use marker calibration.
      const midpoint = light - dark > 0.32 && dark < 0.6 && light > 0.42
        ? Math.min(0.73, Math.max(0.27, (dark + light) / 2)) : 0.5;
      const index = row * columns + col;
      bits[index] = Number(samples[index] < midpoint);
    }
  }
  return bits;
}

function rectify(image, project, { width, height }) {
  const pixels = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) pixels[y * width + x] = sample(image, project(x + 0.5, y + 0.5));
  }
  return { pixels, width, height };
}

export function scanFrame(frame, format = FORMAT) {
  const image = luminance(frame);
  const candidates = findMarkers(image, format.markerStyle);
  const board = selectBoard(candidates, image, format);
  if (!board) return { markers: candidates.slice(0, 3) };

  const bits = classifyGrid(gridSamples(image, board, format), format.grid);
  return { markers: board.markers, bits, corrected: rectify(image, board.project, format.screen), ...decodeGrid(bits, format) };
}
