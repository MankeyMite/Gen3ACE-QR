import assert from 'node:assert/strict';
import test from 'node:test';
import { createCamera } from '../src/camera.js';

function cameraFixture(t, getUserMedia) {
  const track = new EventTarget();
  track.stop = t.mock.fn();
  const stream = { getVideoTracks: () => [track], getTracks: () => [track] };
  const request = t.mock.fn(options => getUserMedia ? getUserMedia(options, stream) : Promise.resolve(stream));
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: request } });
  t.after(() => delete navigator.mediaDevices);

  const drawImage = t.mock.fn();
  const canvas = { getContext: () => ({ drawImage }) };
  globalThis.document = { createElement: () => canvas };
  globalThis.HTMLMediaElement = { HAVE_CURRENT_DATA: 2 };
  t.after(() => {
    delete globalThis.document;
    delete globalThis.HTMLMediaElement;
  });

  const video = { srcObject: null, play: async () => {}, readyState: 2, videoWidth: 1280, videoHeight: 720 };
  const camera = createCamera(video);
  t.after(() => camera.stop());
  return { camera, track, request, stream, canvas, video, drawImage };
}

test('camera requests rear-facing video, captures a frame and releases all tracks when stopped', { timeout: 2000 }, async t => {
  const { camera, track, request, stream, canvas, video, drawImage } = cameraFixture(t);
  const frame = Promise.withResolvers();
  assert.equal(await camera.start({ onFrame: frame.resolve, onEnded: frame.reject }), true);
  assert.equal(request.mock.calls[0].arguments[0].video.facingMode.ideal, 'environment');
  assert.equal(request.mock.calls[0].arguments[0].audio, false);
  assert.equal(video.srcObject, stream);
  assert.equal(await frame.promise, canvas);
  assert.deepEqual(drawImage.mock.calls[0].arguments, [video, 0, 0, 800, 450]);
  camera.stop();
  assert.equal(video.srcObject, null);
  assert.equal(track.stop.mock.callCount(), 1);
});

test('closing the decoder during a camera permission prompt stops the late stream', async t => {
  const permission = Promise.withResolvers();
  const { camera, stream, track, video } = cameraFixture(t, () => permission.promise);
  const onFrame = t.mock.fn();
  const started = camera.start({ onFrame, onEnded: () => {} });
  camera.stop();
  permission.resolve(stream);
  assert.equal(await started, false);
  assert.equal(video.srcObject, null);
  assert.equal(track.stop.mock.callCount(), 1);
  assert.equal(onFrame.mock.callCount(), 0);
});
