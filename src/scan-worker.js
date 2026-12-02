import { scanFrame } from './vision.js';

self.addEventListener('message', ({ data: { id, frame } }) => {
  try {
    const result = scanFrame(frame);
    const transfer = result.bytes ? [result.bytes.buffer, result.bits.buffer, result.corrected.pixels.buffer] : [];
    self.postMessage({ id, result }, transfer);
  } catch (error) {
    self.postMessage({ id, error: String(error) });
  }
});
