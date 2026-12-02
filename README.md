# PokéQR
https://mankeymite.github.io/Gen3ACE-QR/

PokéQR transfers raw 80-byte Generation III Pokémon records through a custom black-and-white pattern. The encoder accepts any 80-byte record as hex. The decoder performs all camera and image processing in the browser, with a local photo picker for still images.

## Run locally

With Node.js installed, run `node tools/serve.mjs` and open [the local preview](http://127.0.0.1:8080/). No dependency installation or build step is required. Run `node --test` to check the format, CRC, decoder, and camera lifecycle.

In the **Encoder**, paste hex or generate random bytes, then select **Test pattern in decoder**. This passes the rendered pixels through the same marker detection and decoding code used for camera frames. The verification panel should show 80/80 bytes, 640/640 bits, and 100% accuracy. Change the brightness and contrast to test weaker signals. The **61 × 41 mm** setting uses CSS physical units, so the apparent size depends on display calibration and browser zoom.

## Publish to GitHub Pages and scan from a phone

1. Push these files to a GitHub repository. In its Pages settings, select **Deploy from a branch**, choose the source branch and **/(root)**, and save. The app uses relative asset paths so it also works under a repository subpath. [GitHub Pages publishing instructions](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)
2. Open the Pages HTTPS URL on both devices. Mobile browser camera access requires a secure context. The local preview address works for a camera on the same computer. [Camera access requirements](https://developer.mozilla.org/en-US/docs/Web/API/MediaDevices/getUserMedia)
3. On the PC, leave a pattern visible in **Encoder** with CRC16 enabled. On the phone, open **Decoder**, select **Start rear camera**, and frame all four markers. The decoder freezes the capture and releases the camera when CRC16 passes. With CRC16 disabled, it looks for three consecutive readings with identical bytes before freezing.
4. On the phone, expand **Compare with original hex** and paste the exact original data from the PC. Check for **80/80 bytes**, **640/640 bits**, **100% accuracy**, and **CRC16 Passed**. See the marker outlines, perspective-corrected image, and reconstructed grid in the scan results. Mismatched payload cells are highlighted in coral. Select **Copy recovered hex** to copy the 80 decoded bytes.

## Optical format

Coordinates start at `(0, 0)` at the upper-left of the simulated 240 × 160 LCD. A black pixel is `1` and a white pixel is `0`.

| Region | Layout |
| --- | --- |
| Data grid | 32 × 32 cells of 4 × 4 LCD pixels, beginning at `(56, 16)` |
| Rows 1–20 | 80 unmodified bytes. Read left to right, top to bottom, most significant bit first in each byte. |
| Row 21 | With CRC enabled, `A5` followed by the CRC high byte and low byte. The remaining eight cells are white. With CRC disabled, all 32 cells are white. |
| Rows 22–32 | Reserved and white in this prototype. |
| Markers | Four 16 × 16 squares centered at `(24, 24)`, `(216, 24)`, `(216, 136)`, and `(24, 136)`. Each has a 3-pixel black frame and white interior. The first has a centered 6 × 6 black square for orientation. |

CRC16 covers all 80 bytes. Its reflected polynomial is `0x8408`, initial value `0x1121`, and final XOR `0xFFFF`. This matches Emerald’s table-driven routine. The choice of algorithm lives in `src/checksum.js` and the on-screen representation lives in `src/format.js`. [Emerald’s `CalcCRC16WithTable`](https://github.com/pret/pokeemerald/blob/master/src/util.c#L230)

Update `FORMAT` in `src/format.js` to change the grid, bit order, marker geometry, or checksum function. The detector expects four non-overlapping markers outside the grid in clockwise order, beginning with the orientation marker. `src/vision.js` finds marks using adaptive thresholding and connected components, fits a perspective transform, and reads the centers of cells. Marker luminance and nearby cell samples set local thresholds. `src/camera.js` handles the camera stream and frame capture. CRC detects corruption. Strong glare or blur can obscure bits and require a new capture.
