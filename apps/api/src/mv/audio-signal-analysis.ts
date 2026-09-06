/** Deterministic PCM measurements. These do not identify verses, voices, lyrics or beats. */
export function measureAudioSignal(pcm: Buffer, sampleRate: number, durationMs: number) {
  if (!Number.isInteger(sampleRate) || sampleRate < 1000 || durationMs <= 0 || pcm.length < 4 || pcm.length % 4) throw new Error('Invalid PCM audio');
  const samples = pcm.length / 4;
  const decodedDurationMs = samples * 1000 / sampleRate;
  if (Math.abs(decodedDurationMs - durationMs) > 250) throw new Error('Decoded audio duration differs from the master');
  const frameMs = 20;
  const frameSamples = Math.round(sampleRate * frameMs / 1000);
  const power: number[] = [];
  for (let start = 0; start < samples; start += frameSamples) {
    let sum = 0;
    const end = Math.min(samples, start + frameSamples);
    for (let i = start; i < end; i++) {
      const value = pcm.readFloatLE(i * 4);
      if (!Number.isFinite(value)) throw new Error('Non-finite audio sample');
      sum += value * value;
    }
    power.push(sum / (end - start));
  }
  const db = (value: number) => Math.max(-100, 10 * Math.log10(Math.max(value, 1e-10)));
  const rounded = (value: number) => Math.round(value * 10) / 10;
  const average = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
  const frameDb = power.map(db);
  const envelope = [];
  for (let i = 0; i < power.length; i += 50) {
    const startMs = i * frameMs;
    if (startMs >= durationMs) break;
    envelope.push({ startMs, endMs: Math.min(durationMs, startMs + 1000), rmsDbFS: rounded(db(average(power.slice(i, i + 50)))) });
  }
  const attacks: Array<{ timeMs: number; riseDb: number; rmsDbFS: number }> = [];
  for (let i = 3; i < frameDb.length - 1; i++) {
    const rise = frameDb[i]! - average(frameDb.slice(i - 3, i));
    if (frameDb[i]! < -50 || rise < 4 || frameDb[i + 1]! > frameDb[i]! + 2 || i * frameMs >= durationMs) continue;
    const point = { timeMs: i * frameMs, riseDb: rounded(rise), rmsDbFS: rounded(frameDb[i]!) };
    const previous = attacks.at(-1);
    if (previous && point.timeMs - previous.timeMs < 180) {
      if (point.riseDb > previous.riseDb) attacks[attacks.length - 1] = point;
    } else attacks.push(point);
  }
  const attackCandidates = [...attacks].sort((a, b) => b.riseDb - a.riseDb).slice(0, 160).sort((a, b) => a.timeMs - b.timeMs);
  const changes: Array<{ timeMs: number; changeDb: number; beforeDbFS: number; afterDbFS: number }> = [];
  for (let i = 2; i < envelope.length - 2; i++) {
    const before = db(average(power.slice((i - 2) * 50, i * 50)));
    const after = db(average(power.slice(i * 50, (i + 2) * 50)));
    if (Math.max(before, after) < -50 || Math.abs(after - before) < 3) continue;
    const point = { timeMs: i * 1000, changeDb: rounded(after - before), beforeDbFS: rounded(before), afterDbFS: rounded(after) };
    const previous = changes.at(-1);
    if (previous && point.timeMs - previous.timeMs < 3000) {
      if (Math.abs(point.changeDb) > Math.abs(previous.changeDb)) changes[changes.length - 1] = point;
    } else changes.push(point);
  }
  return {
    method: 'pcm_rms_energy.v1' as const,
    sampleRate, decodedDurationMs: Math.round(decodedDurationMs), analysisFrameMs: frameMs,
    envelopeFrameMs: 1000, envelope,
    attackCandidates,
    energyChanges: changes.sort((a, b) => Math.abs(b.changeDb) - Math.abs(a.changeDb)).slice(0, 32).sort((a, b) => a.timeMs - b.timeMs),
    candidateSelection: 'Energy attacks above 4 dB relative to the preceding 60 ms; strongest 160 retained. Energy changes compare adjacent 2-second windows. These are signal events, not musical beats.',
  };
}
