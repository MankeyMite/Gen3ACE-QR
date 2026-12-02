import assert from 'node:assert/strict';
import test from 'node:test';
import { emeraldCrc16 } from '../src/checksum.js';
import { compareBytes, decodeGrid, drawPattern, encodeGrid, FORMAT, formatHex, gridBounds, parseHex } from '../src/format.js';
import { scanFrame } from '../src/vision.js';

const example = Uint8Array.from({ length: 80 }, (_, i) => (i * 73 + (i * i >>> 2) + 0x98) & 0xff);

function renderScreen(bits, settings, format) {
  let pixels;
  const canvas = {
    getContext() {
      pixels = new Uint8Array(this.width * this.height);
      return {
        fillRect: (x, y, width, height) => {
          const shade = Number(/\d+/.exec(context.fillStyle)[0]);
          for (let row = y; row < y + height; row++) pixels.fill(shade, row * this.width + x, row * this.width + x + width);
        },
        set fillStyle(value) { context.fillStyle = value; },
      };
    },
  };
  const context = {};
  drawPattern(canvas, bits, settings, format);
  return { width: canvas.width, height: canvas.height, pixels };
}

function rgba(width, height, read) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = data[i + 1] = data[i + 2] = read(x + 0.5, y + 0.5);
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

function simulatedPhoto(screen, { angle, scale, tilt = 0.16, noise = 0, reflection = 0, light = 0 }) {
  const width = 680;
  const height = 540;
  const cosine = Math.cos(angle);
  const sine = Math.sin(angle);
  let seed = 17;
  return rgba(width, height, (x, y) => {
    const u = (x - width / 2) / scale;
    const v = (y - height / 2) / scale;
    const rotX = cosine * u + sine * v;
    const rotY = -sine * u + cosine * v;
    const w = 1 + tilt * rotX / 120 - tilt * rotY / 150;
    const screenX = (rotX + 0.1 * rotY) / w + 120;
    const screenY = rotY / w + 80;
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const grain = (seed / 2 ** 32 - 0.5) * noise;
    if (screenX < 0 || screenX >= screen.width || screenY < 0 || screenY >= screen.height) return 38 + grain;
    const pixel = screen.pixels[Math.floor(screenY) * screen.width + Math.floor(screenX)];
    const glare = reflection * Math.exp(-((screenX - 129) ** 2 + (screenY - 57) ** 2) / 450);
    return pixel * (1 - light * (1 - x / width)) + glare + grain + 12;
  });
}

test('hex parser accepts precisely 80 bytes with whitespace or continuous digits', () => {
  assert.deepEqual(parseHex(formatHex(example, 10)).bytes, example);
  assert.deepEqual(parseHex(formatHex(example).replaceAll(' ', '')).bytes, example);
  assert.equal(parseHex('FF'.repeat(79)).bytes, undefined);
  assert.equal(parseHex('FF'.repeat(81)).bytes, undefined);
  assert.equal(parseHex('F'.repeat(159)).bytes, undefined);
  assert.equal(parseHex('GG'.repeat(80)).count, null);
});

test('grid encodes MSB first and uses only the first 20 rows for the payload', () => {
  const bytes = new Uint8Array(80);
  bytes[0] = 0x91;
  bytes[79] = 1;
  const bits = encodeGrid(bytes, false);
  assert.deepEqual(Array.from(bits.subarray(0, 8)), [1, 0, 0, 1, 0, 0, 0, 1]);
  assert.equal(bits[639], 1);
  assert.ok(bits.slice(640).every(bit => bit === 0));
  assert.equal(decodeGrid(bits).integrity, 'disabled');
  const lsbFormat = { ...FORMAT, grid: { ...FORMAT.grid, bitOrder: 'lsb' } };
  const lsbBits = encodeGrid(bytes, true, lsbFormat);
  assert.deepEqual(Array.from(lsbBits.subarray(0, 8)), [1, 0, 0, 0, 1, 0, 0, 1]);
  assert.deepEqual(decodeGrid(lsbBits, lsbFormat).bytes, bytes);
});

test('screen raster is 240 × 160 and the grid is centered with exact 4 × 4 cells', () => {
  const payload = new Uint8Array(80);
  payload[0] = 0x80;
  const { width, height, pixels } = renderScreen(encodeGrid(payload, false));
  assert.deepEqual([width, height], [240, 160]);
  assert.deepEqual(gridBounds(FORMAT), { x: 56, y: 16, width: 128, height: 128 });
  for (let y = 15; y <= 20; y++) {
    for (let x = 55; x <= 60; x++) {
      assert.equal(pixels[y * width + x], y >= 16 && y < 20 && x >= 56 && x < 60 ? 0 : 255);
    }
  }
  assert.equal(pixels[24 * width + 24], 0);
  assert.equal(pixels[24 * width + 216], 255);
});

test('CRC uses Emerald parameters and detects changes at either end of the payload', () => {
  assert.equal(emeraldCrc16(new Uint8Array()), 0xeede);
  // Values obtained with the game's table-driven update parameters.
  assert.equal(emeraldCrc16(Uint8Array.of(0x21)), 0xffee);
  assert.equal(emeraldCrc16(Uint8Array.of(0x20)), 0xee67);
  const bits = encodeGrid(example, true);
  assert.equal(decodeGrid(bits).integrity, 'passed');
  assert.ok(bits.slice(664).every(bit => bit === 0));
  for (const position of [0, 639]) {
    const changed = bits.slice();
    changed[position] ^= 1;
    assert.equal(decodeGrid(changed).integrity, 'failed');
  }
  bits[640] ^= 1;
  assert.equal(decodeGrid(bits).integrity, 'invalid');
});

test('comparison reports exact matching bytes, bits, accuracy and mismatch positions', () => {
  const altered = example.slice();
  altered[0] ^= 0xc0;
  altered[79] ^= 1;
  const comparison = compareBytes(example, altered);
  assert.equal(comparison.matchingBytes, 78);
  assert.equal(comparison.matchingBits, 637);
  assert.equal(comparison.accuracy, 637 / 640 * 100);
  assert.deepEqual(Array.from(comparison.differences.keys()).filter(i => comparison.differences[i]), [0, 1, 639]);
});

test('vision recovers the complete native raster and handles solid byte runs', () => {
  for (const bytes of [example, new Uint8Array(80), new Uint8Array(80).fill(0xff)]) {
    const { pixels, width, height } = renderScreen(encodeGrid(bytes, false));
    const result = scanFrame(rgba(width, height, (x, y) => pixels[Math.floor(y) * width + Math.floor(x)]));
    assert.equal(result.markers.length, 4);
    assert.equal(result.markers[0].orientation, true);
    assert.deepEqual(result.bytes, bytes);
    assert.equal(result.integrity, 'disabled');
    assert.equal(result.corrected.pixels.length, width * height);
  }
});

test('vision recovers a perspective-warped pattern under rotation, glare, reduced contrast and noise', () => {
  const raster = renderScreen(encodeGrid(example, true), { brightness: 0.65, contrast: 0.56 });
  for (const angle of [0.31, -0.82, Math.PI / 2 + 0.1, Math.PI + 0.23]) {
    const frame = simulatedPhoto(raster, { angle, scale: 1.65, noise: 18, reflection: 31, light: 0.43 });
    const result = scanFrame(frame);
    assert.equal(result.markers.length, 4, `markers at angle ${angle}`);
    assert.deepEqual(result.bytes, example, `payload at angle ${angle}`);
    assert.equal(result.integrity, 'passed', `CRC at angle ${angle}`);
  }
});

test('vision reads a smaller board occupying about a quarter of the image width', () => {
  const raster = renderScreen(encodeGrid(example, true), { brightness: 0.9, contrast: 0.7 });
  const frame = simulatedPhoto(raster, { angle: 0.23, scale: 0.74, noise: 10, reflection: 21, light: 0.23 });
  const result = scanFrame(frame);
  assert.equal(result.integrity, 'passed');
  assert.deepEqual(result.bytes, example);
});

test('vision uses the configured grid, marker geometry, bit order, and checksum', () => {
  const format = {
    ...FORMAT,
    grid: { columns: 40, rows: 21, cellSize: 3, bitOrder: 'lsb' },
    markerStyle: { size: 18, border: 4, dotSize: 6 },
    markers: [{ x: 27, y: 28, orientation: true }, { x: 212, y: 29 }, { x: 210, y: 137 }, { x: 23, y: 130 }],
    checksum: { flag: 0x32, calculate: bytes => bytes.reduce((result, byte) => result + byte, 0) },
  };
  const raster = renderScreen(encodeGrid(example, true, format), {}, format);
  const result = scanFrame(simulatedPhoto(raster, { angle: -0.4, scale: 1.65 }), format);
  assert.deepEqual(result.bytes, example);
  assert.equal(result.integrity, 'passed');
});

test('vision rejects a blank image and a frame missing the orientation marker', () => {
  assert.equal(scanFrame(rgba(240, 160, () => 175)).bytes, undefined);
  const { pixels, width, height } = renderScreen(encodeGrid(example, true));
  const result = scanFrame(rgba(width, height, (x, y) => x < 35 && y < 35 ? 255 : pixels[Math.floor(y) * width + Math.floor(x)]));
  assert.equal(result.bytes, undefined);
  assert.equal(result.markers.length, 3);
});
