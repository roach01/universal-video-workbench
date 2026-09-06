import { createRef } from 'react';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MvCandidatePlayer from '../components/MvCandidatePlayer';

const audioPreview = { assetId: 'frozen-wav', url: '/submitted.wav', sourceAssetId: 'original-song', sourceStartMs: 97_000, sourceEndMs: 105_000, durationMs: 8000 };
beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) { Object.defineProperty(this, 'paused', { configurable: true, value: false }); return Promise.resolve(); });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) { Object.defineProperty(this, 'paused', { configurable: true, value: true }); });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
function setup() {
  const playerRef = createRef<HTMLVideoElement>();
  const onManualPlay = vi.fn();
  const props = { url: '/candidate.mp4', playerRef, audioPreview, timelinePlaying: false, requiresOriginalAudio: true, onManualPlay };
  const view = render(<MvCandidatePlayer {...props} />);
  return { ...view, props, video: playerRef.current!, audio: view.container.querySelector('audio')! };
}
describe('frozen candidate audio playback', () => {
  it('plays the submitted slice at video time zero even for a nonzero song interval and follows seek/rate/pause', async () => {
    const { video, audio, props } = setup();
    expect(video.muted).toBe(true);
    video.currentTime = 1.25;
    fireEvent.play(video);
    await waitFor(() => expect(audio.paused).toBe(false));
    expect(audio.currentTime).toBe(1.25);
    expect(props.onManualPlay).toHaveBeenCalled();
    video.currentTime = 3.4;
    fireEvent.seeking(video);
    expect(audio.paused).toBe(true);
    expect(audio.currentTime).toBe(3.4);
    video.playbackRate = 1.5;
    fireEvent.rateChange(video);
    expect(audio.playbackRate).toBe(1.5);
    fireEvent.pause(video);
    expect(audio.paused).toBe(true);
    video.muted = false;
    fireEvent.volumeChange(video);
    expect(video.muted).toBe(true);
  });
  it('pauses original audio during buffering and stops both media on switching candidates', async () => {
    const { video, audio, props, rerender } = setup();
    fireEvent.play(video);
    await waitFor(() => expect(audio.paused).toBe(false));
    fireEvent.waiting(video);
    expect(audio.paused).toBe(true);
    fireEvent.playing(video);
    await waitFor(() => expect(audio.paused).toBe(false));
    rerender(<MvCandidatePlayer {...props} url="/other.mp4" audioPreview={{ ...audioPreview, assetId: 'other-wav', url: '/other.wav' }} />);
    expect(audio.paused).toBe(true);
    expect(video.paused).toBe(true);
    fireEvent.play(video);
    await waitFor(() => expect(audio.paused).toBe(false));
    fireEvent.ended(video);
    expect(audio.paused).toBe(true);
  });
  it('never substitutes the generated vocal when the frozen audio is missing or fails', async () => {
    const { video, audio, props, rerender } = setup();
    fireEvent.error(audio);
    expect(video.paused).toBe(true);
    expect(video.muted).toBe(true);
    rerender(<MvCandidatePlayer {...props} audioPreview={null} />);
    fireEvent.play(video);
    expect(video.paused).toBe(true);
    expect(video.muted).toBe(true);
  });
  it('allows silent story preview without making up an original audio binding', () => {
    const { video, props, rerender } = setup();
    rerender(<MvCandidatePlayer {...props} audioPreview={null} requiresOriginalAudio={false} />);
    const pause = vi.spyOn(video, 'pause'); pause.mockClear();
    fireEvent.play(video);
    expect(pause).not.toHaveBeenCalled();
    expect(video.muted).toBe(true);
  });
  it('releases the candidate audio when entering the full edit preview', async () => {
    const { video, audio, props, rerender } = setup();
    fireEvent.play(video);
    await waitFor(() => expect(audio.paused).toBe(false));
    rerender(<MvCandidatePlayer {...props} timelinePlaying />);
    expect(audio.paused).toBe(true);
    fireEvent.playing(video);
    expect(audio.paused).toBe(true);
  });
});
