// 本地字幕：编码兜底 + srt/vtt/ass/ssa 解析。只做解析和选句，显示交给播放器层。

const TIME_RE = /(\d{1,3}:\d{2}(?::\d{2})?[.,]\d{1,3})\s*-->\s*(\d{1,3}:\d{2}(?::\d{2})?[.,]\d{1,3})/;

function timeToMs(raw) {
  const parts = String(raw).replace(',', '.').split(':').map(Number);
  if (parts.some((value) => !Number.isFinite(value))) return 0;
  let seconds = 0;
  for (const part of parts) seconds = seconds * 60 + part;
  return Math.round(seconds * 1000);
}

async function decode(buffer, name) {
  const bytes = new Uint8Array(buffer);
  const encodings = ['utf-8', 'gb18030', 'utf-16le', 'utf-16be'];
  for (const encoding of encodings) {
    try {
      const text = new TextDecoder(encoding, { fatal: true }).decode(bytes);
      if (TIME_RE.test(text) || /Dialogue:\s*\d+/i.test(text)) return text;
    } catch {
      // 换下一种编码
    }
  }
  return new TextDecoder('utf-8').decode(bytes);
}

function cleanText(raw) {
  return String(raw || '')
    .replace(/<[^>]+>/g, '')
    .replace(/\{\\[^}]*\}/g, '')
    .replace(/\{[^}]*\}/g, '')
    .replace(/\\N/gi, '\n')
    .replace(/\\n/g, '\n')
    .replace(/\\h/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .trim();
}

function parseAss(text) {
  const cues = [];
  for (const line of text.replace(/\r\n?/g, '\n').split('\n')) {
    if (!/^Dialogue:/i.test(line)) continue;
    const parts = line.replace(/^Dialogue:\s*/i, '').split(',');
    if (parts.length < 10) continue;
    const start = timeToMs(parts[1]);
    const end = timeToMs(parts[2]);
    const body = cleanText(parts.slice(9).join(','));
    if (!body || end <= start) continue;
    cues.push({ start, end, text: body });
  }
  return cues.sort((a, b) => a.start - b.start);
}

function parseSimple(text) {
  const cues = [];
  const blocks = text.replace(/\r\n?/g, '\n').split(/\n\s*\n/);
  for (const block of blocks) {
    const lines = block.split('\n');
    let timeIndex = lines.findIndex((line) => TIME_RE.test(line));
    if (timeIndex < 0) continue;
    const match = TIME_RE.exec(lines[timeIndex]);
    const start = timeToMs(match[1]);
    const end = timeToMs(match[2]);
    const body = cleanText(lines.slice(timeIndex + 1).join('\n'));
    if (!body || end <= start) continue;
    cues.push({ start, end, text: body });
  }
  return cues.sort((a, b) => a.start - b.start);
}

export async function loadSubtitleFile(file) {
  const text = await decode(await file.arrayBuffer(), file.name);
  const cues = /^\[Script Info\]/im.test(text) ? parseAss(text) : parseSimple(text);
  return { cues, name: file.name };
}

export function cueAt(cues, timeMs) {
  if (!cues || !cues.length) return null;
  let low = 0;
  let high = cues.length - 1;
  let found = null;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (cues[mid].start <= timeMs) {
      found = cues[mid];
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return found && found.end > timeMs ? found : null;
}
