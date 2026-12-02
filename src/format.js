import { emeraldCrc16 } from './checksum.js';

export const FORMAT = {
  screen: { width: 240, height: 160, physicalWidthMm: 61 },
  grid: { columns: 32, rows: 32, cellSize: 4, bitOrder: 'msb' },
  payloadBytes: 80,
  markerStyle: { size: 16, border: 3, dotSize: 6 },
  // Clockwise, starting at the orientation marker. Positions are marker centers.
  markers: [
    { x: 24, y: 24, orientation: true },
    { x: 216, y: 24 },
    { x: 216, y: 136 },
    { x: 24, y: 136 },
  ],
  checksum: { flag: 0xa5, calculate: emeraldCrc16 },
};

export function gridBounds({ screen, grid }) {
  const width = grid.columns * grid.cellSize;
  const height = grid.rows * grid.cellSize;
  return { x: Math.floor((screen.width - width) / 2), y: Math.floor((screen.height - height) / 2), width, height };
}

export function parseHex(input, expectedBytes = FORMAT.payloadBytes) {
  const hex = input.replace(/\s/g, '');
  const count = Math.floor(hex.length / 2);
  if (/[^\da-f]/i.test(hex)) return { count: null, error: 'Use hexadecimal digits (0–9, A–F) and whitespace.' };
  if (hex.length % 2) return { count, error: 'Complete the last byte with a second hex digit.' };
  if (count !== expectedBytes) return { count, error: `Enter exactly ${expectedBytes} bytes.` };
  const bytes = new Uint8Array(count);
  for (let i = 0; i < count; i++) bytes[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return { count, bytes };
}

export function formatHex(bytes, columns = 0) {
  const hex = Array.from(bytes, byte => byte.toString(16).padStart(2, '0').toUpperCase());
  if (!columns) return hex.join(' ');
  const lines = [];
  for (let start = 0; start < hex.length; start += columns) lines.push(hex.slice(start, start + columns).join(' '));
  return lines.join('\n');
}

export function encodeGrid(bytes, withChecksum, format = FORMAT) {
  const { grid, payloadBytes, checksum } = format;
  if (bytes.length !== payloadBytes) throw new RangeError(`Expected ${payloadBytes} bytes`);
  const gridBytes = new Uint8Array(Math.floor(grid.columns * grid.rows / 8));
  gridBytes.set(bytes);
  if (withChecksum && checksum) {
    const crc = checksum.calculate(bytes);
    gridBytes.set([checksum.flag, crc >>> 8, crc & 0xff], payloadBytes);
  }

  const bits = new Uint8Array(grid.columns * grid.rows);
  for (let i = 0; i < bits.length; i++) {
    const withinByte = i % 8;
    const shift = grid.bitOrder === 'msb' ? 7 - withinByte : withinByte;
    bits[i] = (gridBytes[i >>> 3] >>> shift) & 1;
  }
  return bits;
}

export function decodeGrid(bits, format = FORMAT) {
  const { grid: { bitOrder }, payloadBytes, checksum } = format;
  const gridBytes = new Uint8Array(Math.floor(bits.length / 8));
  for (let i = 0; i < gridBytes.length * 8; i++) {
    const withinByte = i % 8;
    const shift = bitOrder === 'msb' ? 7 - withinByte : withinByte;
    gridBytes[i >>> 3] |= bits[i] << shift;
  }

  const bytes = gridBytes.slice(0, payloadBytes);
  if (!checksum) return { bytes, integrity: 'disabled' };
  const [flag, high, low] = gridBytes.subarray(payloadBytes, payloadBytes + 3);
  if (flag === 0 && high === 0 && low === 0) return { bytes, integrity: 'disabled' };
  if (flag !== checksum.flag) return { bytes, integrity: 'invalid' };
  const receivedCrc = (high << 8) | low;
  const calculatedCrc = checksum.calculate(bytes);
  return { bytes, receivedCrc, calculatedCrc, integrity: receivedCrc === calculatedCrc ? 'passed' : 'failed' };
}

export function markerCorners({ x, y }, { size }) {
  const half = size / 2;
  return [
    { x: x - half, y: y - half }, { x: x + half, y: y - half },
    { x: x + half, y: y + half }, { x: x - half, y: y + half },
  ];
}

export function drawPattern(canvas, bits, { brightness = 1, contrast = 1 } = {}, format = FORMAT) {
  const { screen, grid, markers, markerStyle } = format;
  const { x, y } = gridBounds(format);
  const { size, border, dotSize } = markerStyle;
  canvas.width = screen.width;
  canvas.height = screen.height;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  const shade = bit => {
    const value = Math.min(255, Math.round(255 * brightness * (0.5 + (0.5 - bit) * contrast)));
    return `rgb(${value}, ${value}, ${value})`;
  };
  const white = shade(0);
  const black = shade(1);
  ctx.fillStyle = white;
  ctx.fillRect(0, 0, screen.width, screen.height);
  if (!bits) return;

  ctx.fillStyle = black;
  for (let row = 0; row < grid.rows; row++) {
    for (let column = 0; column < grid.columns; column++) {
      if (bits[row * grid.columns + column]) {
        ctx.fillRect(x + column * grid.cellSize, y + row * grid.cellSize, grid.cellSize, grid.cellSize);
      }
    }
  }
  for (const marker of markers) {
    const left = marker.x - size / 2;
    const top = marker.y - size / 2;
    ctx.fillStyle = black;
    ctx.fillRect(left, top, size, size);
    ctx.fillStyle = white;
    ctx.fillRect(left + border, top + border, size - border * 2, size - border * 2);
    if (marker.orientation) {
      ctx.fillStyle = black;
      ctx.fillRect(marker.x - dotSize / 2, marker.y - dotSize / 2, dotSize, dotSize);
    }
  }
}

export function compareBytes(original, recovered, format = FORMAT) {
  const expected = encodeGrid(original, false, format);
  const actual = encodeGrid(recovered, false, format);
  const differences = new Uint8Array(format.payloadBytes * 8);
  let matchingBytes = 0;
  let matchingBits = 0;
  for (let i = 0; i < original.length; i++) matchingBytes += Number(original[i] === recovered[i]);
  for (let i = 0; i < differences.length; i++) {
    differences[i] = Number(expected[i] !== actual[i]);
    matchingBits += 1 - differences[i];
  }
  return { differences, matchingBytes, matchingBits, accuracy: matchingBits / differences.length * 100 };
}
