export function captureFrame(source, width, height, maxSide = 800) {
  const scale = Math.min(1, maxSide / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  canvas.getContext('2d', { willReadFrequently: true }).drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export function createCamera(video) {
  let stream = null;
  let timeout = null;
  let session = 0;

  function stop() {
    session++;
    clearTimeout(timeout);
    stream?.getTracks().forEach(track => track.stop());
    stream = null;
    video.srcObject = null;
  }

  async function start({ onFrame, onEnded }) {
    stop();
    const current = session;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Camera access requires HTTPS (or localhost on this device).');
    }
    const requested = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
    });
    if (current !== session) {
      requested.getTracks().forEach(track => track.stop());
      return false;
    }
    stream = requested;
    for (const track of stream.getVideoTracks()) {
      track.addEventListener('ended', () => {
        if (current !== session) return;
        stop();
        onEnded();
      }, { once: true });
    }
    video.srcObject = stream;
    try {
      await video.play();
    } catch (error) {
      if (session !== current) return false;
      stop();
      throw error;
    }

    async function tick() {
      if (current !== session) return;
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth && video.videoHeight) {
        try {
          await onFrame(captureFrame(video, video.videoWidth, video.videoHeight));
        } catch {
          if (current !== session) return;
          stop();
          onEnded('The browser could not process the camera frame.');
          return;
        }
      }
      if (current === session) timeout = setTimeout(tick, 125);
    }

    if (current !== session) return false;
    timeout = setTimeout(tick, 0);
    return true;
  }

  return { start, stop };
}
