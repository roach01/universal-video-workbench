import { useEffect, useRef, useState, type RefObject } from 'react';
import type { CandidateProvenanceDto } from '@uvb/contracts';

/** Candidate video time is relative to the exact submitted WAV, whose first sample is time zero. */
export default function MvCandidatePlayer({ url, playerRef, audioPreview, timelinePlaying, onManualPlay, requiresOriginalAudio = false }: {
  url: string;
  playerRef: RefObject<HTMLVideoElement | null>;
  audioPreview: CandidateProvenanceDto['audioPreview'];
  timelinePlaying: boolean;
  requiresOriginalAudio?: boolean;
  onManualPlay: () => void;
}) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [error, setError] = useState('');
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
  useEffect(() => {
    setError('');
    const video = playerRef.current, audio = audioRef.current;
    return () => { playRevision.current += 1; cancelAnimationFrame(activeFrame.current); video?.pause(); audio?.pause(); };
  }, [url, audioPreview?.url, playerRef]);
  useEffect(() => { if (timelinePlaying) stopAudio(); }, [timelinePlaying]);
  return <>
    <video ref={playerRef} src={url} muted controls={!timelinePlaying}
      onVolumeChange={(event) => { event.currentTarget.muted = true; }}
      onPlay={() => void startAudio()} onPlaying={() => void startAudio()}
      onPause={stopAudio} onEnded={stopAudio} onWaiting={stopAudio}
      onSeeking={() => { stopAudio(); seekAudio(); }}
      onSeeked={() => { seekAudio(); if (!playerRef.current?.paused) void startAudio(); }}
      onRateChange={() => { if (!timelineRef.current) seekAudio(); }}
      onError={() => { stopAudio(); setError('视频候选暂时无法播放'); }} />
    {audioPreview && <audio aria-label="候选提交时的原曲切片" ref={audioRef} src={audioPreview.url} preload="auto"
      onEnded={() => { playerRef.current?.pause(); stopAudio(); }}
      onError={() => { playerRef.current?.pause(); stopAudio(); setError('原曲切片不可用，无法进行对口型审片'); }} />}
    {error && <small role="alert" className="form-error">{error}</small>}
  </>;
}
