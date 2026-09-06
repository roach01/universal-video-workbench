import { useEffect, useRef, useState, type RefObject } from 'react';
import type { CandidateProvenanceDto } from '@uvb/contracts';
import { apiJson } from '../lib/api';

type CandidatePlayerProps = {
  assetId: string;
  url: string;
  playerRef: RefObject<HTMLVideoElement | null>;
  audioPreview: CandidateProvenanceDto['audioPreview'];
  timelinePlaying: boolean;
  requiresOriginalAudio?: boolean;
  onManualPlay: () => void;
};

export default function MvCandidatePlayer(props: CandidatePlayerProps) {
  return <CandidateMedia key={props.assetId} {...props} />;
}

/** Candidate video time is relative to the exact submitted WAV, whose first sample is time zero. */
function CandidateMedia({ assetId, url, playerRef, audioPreview, timelinePlaying, onManualPlay, requiresOriginalAudio = false }: CandidatePlayerProps) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [error, setError] = useState('');
  // Signed URLs are access credentials, not media versions. Keep an active
  // candidate stable when background queries refresh those credentials.
  const [videoUrl, setVideoUrl] = useState(url);
  const [audioSource, setAudioSource] = useState({ assetId: audioPreview?.assetId, url: audioPreview?.url });
  if (audioSource.assetId !== audioPreview?.assetId) setAudioSource({ assetId: audioPreview?.assetId, url: audioPreview?.url });
  const [reloading, setReloading] = useState(false);
  const [reloadVersion, setReloadVersion] = useState(0);
  const reloadRequest = useRef<AbortController | null>(null);
  const playRevision = useRef(0);
  const activeFrame = useRef(0);
  const timelineRef = useRef(timelinePlaying);
  timelineRef.current = timelinePlaying;

  function stopAudio() {
    playRevision.current += 1;
    audioRef.current?.pause();
    cancelAnimationFrame(activeFrame.current);
  }
  function seekAudio() {
    const video = playerRef.current, audio = audioRef.current;
    if (!video || !audio || !audioPreview) return;
    audio.playbackRate = video.playbackRate;
    audio.currentTime = Math.max(0, Math.min(video.currentTime, audioPreview.durationMs / 1000));
  }
  async function startAudio() {
    if (timelineRef.current) return;
    const video = playerRef.current, audio = audioRef.current;
    if (!video) return;
    video.muted = true;
    if (!audio || !audioPreview) { if (requiresOriginalAudio) video.pause(); else onManualPlay(); return; }
    if (video.currentTime >= audioPreview.durationMs / 1000) { video.pause(); stopAudio(); return; }
    onManualPlay();
    seekAudio();
    const revision = ++playRevision.current;
    try {
      await audio.play();
      if (revision !== playRevision.current) return;
      setError('');
      cancelAnimationFrame(activeFrame.current);
      const tick = () => {
        if (revision !== playRevision.current || video.paused || timelineRef.current) return;
        if (video.currentTime >= audioPreview.durationMs / 1000) { video.pause(); stopAudio(); return; }
        if (Math.abs(audio.currentTime - video.currentTime) > 0.08) audio.currentTime = video.currentTime;
        activeFrame.current = requestAnimationFrame(tick);
      };
      activeFrame.current = requestAnimationFrame(tick);
    } catch {
      if (revision !== playRevision.current) return;
      video.pause(); stopAudio(); setError('原曲切片播放失败，请稍后重新加载候选');
    }
  }
  async function reloadMedia() {
    if (reloadRequest.current) return;
    const controller = new AbortController();
    reloadRequest.current = controller;
    onManualPlay();
    playerRef.current?.pause(); stopAudio();
    setReloading(true);
    try {
      const [video, audio] = await Promise.all([
        apiJson<{ url: string }>(`assets/${encodeURIComponent(assetId)}/url`, { signal: controller.signal }),
        audioPreview ? apiJson<{ url: string }>(`assets/${encodeURIComponent(audioPreview.assetId)}/url`, { signal: controller.signal }) : Promise.resolve(null),
      ]);
      if (controller.signal.aborted) return;
      setVideoUrl(video.url);
      if (audio && audioPreview) setAudioSource({ assetId: audioPreview.assetId, url: audio.url });
      setError('');
      setReloadVersion(version => version + 1);
    } catch {
      if (!controller.signal.aborted) setError('候选重新加载失败，请重试');
    } finally {
      if (!controller.signal.aborted) { reloadRequest.current = null; setReloading(false); }
    }
  }
  useEffect(() => {
    const video = playerRef.current;
    return () => { reloadRequest.current?.abort(); playRevision.current += 1; cancelAnimationFrame(activeFrame.current); video?.pause(); };
  }, [playerRef]);
  useEffect(() => {
    const audio = audioRef.current;
    return () => { playRevision.current += 1; cancelAnimationFrame(activeFrame.current); audio?.pause(); };
  }, [audioPreview?.assetId]);
  useEffect(() => {
    if (!reloadVersion) return;
    // Explicit reload must also retry media when the server returns the same URL.
    playerRef.current?.load(); audioRef.current?.load();
  }, [reloadVersion, playerRef]);
  useEffect(() => { if (timelinePlaying) stopAudio(); }, [timelinePlaying]);
  return <>
    <video ref={playerRef} src={videoUrl} muted controls={!timelinePlaying}
      onVolumeChange={(event) => { event.currentTarget.muted = true; }}
      onPlay={() => void startAudio()} onPlaying={() => void startAudio()}
      onPause={stopAudio} onEnded={stopAudio} onWaiting={stopAudio}
      onSeeking={() => { stopAudio(); seekAudio(); }}
      onSeeked={() => { seekAudio(); if (!playerRef.current?.paused) void startAudio(); }}
      onRateChange={() => { if (!timelineRef.current) seekAudio(); }}
      onError={() => { stopAudio(); setError('视频候选暂时无法播放'); }} />
    {audioPreview && <audio aria-label="候选提交时的原曲切片" ref={audioRef} src={audioSource.url} preload="auto"
      onEnded={() => { playerRef.current?.pause(); stopAudio(); }}
      onError={() => { playerRef.current?.pause(); stopAudio(); setError('原曲切片不可用，无法进行对口型审片'); }} />}
    {error && <small role="alert" className="form-error">{error} <button type="button" className="button ghost" disabled={reloading} onClick={() => void reloadMedia()}>{reloading ? '正在重新加载…' : '重新加载候选'}</button></small>}
  </>;
}
