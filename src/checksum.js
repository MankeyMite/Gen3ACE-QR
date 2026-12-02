// Reflected CRC used by Emerald's CalcCRC16WithTable (pret/pokeemerald, src/util.c).
export function emeraldCrc16(bytes) {
  let crc = 0x1121;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0x8408 : 0);
    }
  }
  return crc ^ 0xffff;
}
