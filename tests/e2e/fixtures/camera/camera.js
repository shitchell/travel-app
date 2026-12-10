// Opens the (fake) camera and exposes `window.grabFrame()`: one decoded video frame as
// `{width, height, data}` (RGBA, `data` a plain number array so it crosses page.evaluate).
const video = document.querySelector('video');

const started = (async () => {
  const stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
  video.srcObject = stream;
  await video.play();
  if (video.videoWidth === 0) {
    await new Promise((resolve) =>
      video.addEventListener('loadedmetadata', resolve, { once: true }),
    );
  }
})();

window.grabFrame = async () => {
  await started;
  const width = video.videoWidth;
  const height = video.videoHeight;
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(video, 0, 0, width, height);
  const { data } = ctx.getImageData(0, 0, width, height);
  return { width, height, data: Array.from(data) };
};
