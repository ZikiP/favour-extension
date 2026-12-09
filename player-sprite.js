// 雪碧图预览：按播放时间从整张 seek 图里裁出对应帧，挂到进度条上方。

export function createSpritePreview({ node, canvas, label, sprite, urlTemplate, referer }) {
  const cache = new Map();
  const context = canvas.getContext('2d');

  function sheetUrl(index) {
    return String(urlTemplate || '').replace(/\{sheet\}/g, String(index));
  }

  async function loadSheet(index) {
    if (cache.has(index)) return cache.get(index);
    const url = sheetUrl(index);
    if (!url) return null;
    const task = (async () => {
      try {
        const init = { credentials: 'omit' };
        if (referer) {
          init.referrer = referer;
          init.referrerPolicy = 'unsafe-url';
        }
        const response = await fetch(url, init);
        if (!response.ok) return null;
        return await createImageBitmap(await response.blob());
      } catch {
        return null;
      }
    })();
    cache.set(index, task);
    return task;
  }

  async function showAt(time, duration) {
    if (!sprite || !urlTemplate || !duration || !Number.isFinite(duration) || duration <= 0) return false;
    const frame = Math.min(
      sprite.frameCount - 1,
      Math.max(0, Math.floor((time / duration) * sprite.frameCount)),
    );
    const perSheet = sprite.cols * sprite.rows;
    const sheetIndex = Math.floor(frame / perSheet);
    const withinSheet = frame % perSheet;
    const col = withinSheet % sprite.cols;
    const row = Math.floor(withinSheet / sprite.cols);
    const bitmap = await loadSheet(sheetIndex);
    if (!bitmap) return false;

    context.clearRect(0, 0, canvas.width, canvas.height);
    context.drawImage(
      bitmap,
      col * sprite.width,
      row * sprite.height,
      sprite.width,
      sprite.height,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    label.textContent = formatTime(time);
    node.hidden = false;
    return true;
  }

  function hide() {
    node.hidden = true;
  }

  return { showAt, hide };
}

export function formatTime(seconds) {
  const value = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const hours = Math.floor(value / 3600);
  const minutes = Math.floor((value % 3600) / 60);
  const rest = value % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${pad(minutes)}:${pad(rest)}`;
}
