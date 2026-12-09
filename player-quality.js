// 画质档位：和安卓播放器保持一致，从 HLS master playlist 的实际轨道生成，
// 标签用 ${height}p，同一分辨率只保留码率最高的那条，按分辨率倒序。
// 第一项是「自动」，用 index = -1 表示交给 hls.js 自适应。

export function buildQualityOptions(levels) {
  const byHeight = new Map();
  (Array.isArray(levels) ? levels : []).forEach((level, index) => {
    const height = Number(level && level.height) || 0;
    const bitrate = Number(level && level.bitrate) || 0;
    const key = height > 0 ? `h${height}` : `i${index}`;
    const previous = byHeight.get(key);
    if (previous && previous.bitrate >= bitrate) return;
    byHeight.set(key, {
      height,
      bitrate,
      index,
      label: height > 0 ? `${height}p` : `档位 ${index + 1}`,
    });
  });
  return [...byHeight.values()].sort(
    (a, b) => b.height - a.height || b.bitrate - a.bitrate || a.index - b.index,
  );
}

export function qualityLabel(option) {
  return option && option.label ? option.label : '自动';
}
