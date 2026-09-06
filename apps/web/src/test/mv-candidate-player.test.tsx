import { createRef } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import MvCandidatePlayer from '../components/MvCandidatePlayer';

const apiJsonMock = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', () => ({ apiJson: apiJsonMock }));

const audioPreview = { assetId: 'frozen-wav', url: '/submitted.wav', sourceAssetId: 'original-song', sourceStartMs: 97_000, sourceEndMs: 105_000, durationMs: 8000 };
beforeEach(() => {
  apiJsonMock.mockReset();
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(function (this: HTMLMediaElement) { Object.defineProperty(this, 'paused', { configurable: true, value: false }); return Promise.resolve(); });
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(function (this: HTMLMediaElement) { Object.defineProperty(this, 'paused', { configurable: true, value: true }); });
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => undefined);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
function setup() {
  const playerRef = createRef<HTMLVideoElement>();
  const onManualPlay = vi.fn();
  const props = { assetId: 'candidate', url: '/candidate.mp4', playerRef, audioPreview, timelinePlaying: false, requiresOriginalAudio: true, onManualPlay };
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
    rerender(<MvCandidatePlayer {...props} assetId="other-candidate" url="/other.mp4" audioPreview={{ ...audioPreview, assetId: 'other-wav', url: '/other.wav' }} />);
    expect(audio.paused).toBe(true);
    expect(video.paused).toBe(true);
    const nextVideo = props.playerRef.current!, nextAudio = screen.getByLabelText('候选提交时的原曲切片') as HTMLAudioElement;
    expect(nextVideo).not.toBe(video);
    expect(nextVideo).toHaveAttribute('src', '/other.mp4');
    expect(nextAudio).toHaveAttribute('src', '/other.wav');
    fireEvent.play(nextVideo);
    await waitFor(() => expect(nextAudio.paused).toBe(false));
    fireEvent.ended(nextVideo);
    expect(nextAudio.paused).toBe(true);
  });

  it('keeps the same candidate and submitted audio playing across background URL renewals', async () => {
    const { video, audio, props, rerender } = setup();
    await video.play(); fireEvent.play(video);
    await waitFor(() => expect(audio.paused).toBe(false));
    video.currentTime = 3.25;
    vi.mocked(HTMLMediaElement.prototype.pause).mockClear();
    for (const signature of ['second', 'third']) {
      rerender(<MvCandidatePlayer {...props} url={`/candidate.mp4?signature=${signature}`} audioPreview={{ ...audioPreview, url: `/submitted.wav?signature=${signature}` }} />);
      expect(props.playerRef.current).toBe(video);
      expect(video).toHaveAttribute('src', '/candidate.mp4');
      expect(audio).toHaveAttribute('src', '/submitted.wav');
      expect(video.currentTime).toBe(3.25);
      expect(video.paused).toBe(false);
      expect(audio.paused).toBe(false);
    }
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
    expect(HTMLMediaElement.prototype.load).not.toHaveBeenCalled();
  });

  it('accepts a late frozen audio binding without pausing a playing story candidate', async () => {
    const props = { assetId: 'candidate', url: '/candidate.mp4', playerRef: createRef<HTMLVideoElement>(), timelinePlaying: false, onManualPlay: vi.fn() };
    const { rerender } = render(<MvCandidatePlayer {...props} audioPreview={null} />);
    const video = props.playerRef.current!;
    await video.play(); video.currentTime = 2;
    vi.mocked(HTMLMediaElement.prototype.pause).mockClear();
    rerender(<MvCandidatePlayer {...props} audioPreview={audioPreview} />);
    const audio = screen.getByLabelText('候选提交时的原曲切片') as HTMLAudioElement;
    expect(audio).toHaveAttribute('src', '/submitted.wav');
    expect(video.currentTime).toBe(2);
    expect(HTMLMediaElement.prototype.pause).not.toHaveBeenCalled();
    fireEvent.playing(video);
    await waitFor(() => expect(audio.paused).toBe(false));
    expect(audio.currentTime).toBe(2);
  });

  it.each([false, true])('explicitly reloads both frozen assets after an error, including unchanged URLs (%s)', async (sameUrl) => {
    const { video, audio, props } = setup();
    apiJsonMock.mockImplementation(async (path: string) => ({ url: path.includes('frozen-wav') ? (sameUrl ? '/submitted.wav' : '/renewed.wav') : (sameUrl ? '/candidate.mp4' : '/renewed.mp4') }));
    fireEvent.error(video);
    fireEvent.click(screen.getByRole('button', { name: '重新加载候选' }));
    await waitFor(() => expect(HTMLMediaElement.prototype.load).toHaveBeenCalledTimes(2));
    expect(video).toHaveAttribute('src', sameUrl ? '/candidate.mp4' : '/renewed.mp4');
    expect(audio).toHaveAttribute('src', sameUrl ? '/submitted.wav' : '/renewed.wav');
    expect(apiJsonMock).toHaveBeenCalledWith('assets/candidate/url', expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(apiJsonMock).toHaveBeenCalledWith('assets/frozen-wav/url', expect.anything());
    expect(apiJsonMock).not.toHaveBeenCalledWith('assets/original-song/url', expect.anything());
    expect(props.onManualPlay).toHaveBeenCalledTimes(1);
    expect(HTMLMediaElement.prototype.play).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('retains the error and both old sources when a reload fails and allows retry', async () => {
    const { video, audio } = setup();
    apiJsonMock.mockImplementation(async (path: string) => { if (path.includes('frozen-wav')) throw new Error('offline'); return { url: '/renewed.mp4' }; });
    fireEvent.error(audio);
    fireEvent.click(screen.getByRole('button', { name: '重新加载候选' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('候选重新加载失败');
    expect(video).toHaveAttribute('src', '/candidate.mp4');
    expect(audio).toHaveAttribute('src', '/submitted.wav');
    expect(HTMLMediaElement.prototype.load).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '重新加载候选' })).toBeEnabled();
  });

  it('ignores a late reload response after switching candidates', async () => {
    const { video, props, rerender } = setup();
    let resolve!: (value: { url: string }) => void;
    apiJsonMock.mockImplementation(() => new Promise<{ url: string }>(done => { resolve = done; }));
    rerender(<MvCandidatePlayer {...props} audioPreview={null} requiresOriginalAudio={false} />);
    fireEvent.error(video);
    fireEvent.click(screen.getByRole('button', { name: '重新加载候选' }));
    const requestSignal = apiJsonMock.mock.calls[0]![1].signal as AbortSignal;
    rerender(<MvCandidatePlayer {...props} assetId="next" url="/next.mp4" audioPreview={null} requiresOriginalAudio={false} />);
    expect(requestSignal.aborted).toBe(true);
    await act(async () => { resolve({ url: '/late-old-candidate.mp4' }); });
    expect(props.playerRef.current).toHaveAttribute('src', '/next.mp4');
    expect(HTMLMediaElement.prototype.load).not.toHaveBeenCalled();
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
