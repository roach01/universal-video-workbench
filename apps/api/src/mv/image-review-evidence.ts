import { promises as fs } from 'node:fs';
import path from 'node:path';
import { mediaCommand } from '../assets/media-processing.service.js';
import { DomainError } from '../common/domain-error.js';

/** Inspection-only display evidence. Never rewrites or replaces the production asset. */
export async function imageReviewEvidence(filePath: string, directory: string) {
  const { stdout } = await mediaCommand('ffmpeg', [
    '-v', 'error', '-nostdin', '-i', filePath,
    '-vf', 'format=rgba,alphaextract,signalstats,metadata=print:file=-', '-frames:v', '1', '-f', 'null', '-',
  ]);
  const readStat = (key: string) => {
    const value = stdout.match(new RegExp(`^lavfi\\.signalstats\\.${key}=(\\d+)$`, 'm'))?.[1];
    return value === undefined ? NaN : Number(value);
  };
  const alphaMin = readStat('YMIN');
  const alphaMax = readStat('YMAX');
  if (![alphaMin, alphaMax].every(value => Number.isInteger(value) && value >= 0 && value <= 255) || alphaMin > alphaMax) {
    throw new DomainError('MV_REVIEW_IMAGE_ALPHA_UNKNOWN', '无法核验图片透明通道，未将未知显示背景视作原图事实');
  }
  const facts = { alphaMin, alphaMax, hasTransparency: alphaMin < 255 };
  if (!facts.hasTransparency) return { facts, compositeUrl: null };
  const compositePath = path.join(directory, 'candidate-on-neutral-background.png');
  await mediaCommand('ffmpeg', [
    '-v', 'error', '-nostdin', '-i', filePath,
    '-filter_complex', '[0:v]format=rgba,split[fg][bg];[bg]lut=r=220:g=220:b=220:a=255[base];[base][fg]overlay=format=rgb,format=rgb24[out]',
    '-map', '[out]', '-frames:v', '1', compositePath,
  ]);
  return { facts, compositeUrl: `data:image/png;base64,${(await fs.readFile(compositePath)).toString('base64')}` };
}
