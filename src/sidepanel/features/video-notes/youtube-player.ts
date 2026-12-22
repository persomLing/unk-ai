// Both functions run independently in the top frame. Never rely on a previous
// page's ytInitialPlayerResponse after YouTube's in-place navigation.
type Player = {
  getVideoData?(): { video_id?: string };
  classList: { contains(name: string): boolean };
  querySelector(selector: string): { duration: number; currentTime: number; readyState: number } | null;
};
declare const document: { querySelector(selector: string): Player | null };

export function readYouTubeIdentity() {
  const player = document.querySelector('ytd-reel-video-renderer[is-active] #shorts-player')
    ?? document.querySelector('#movie_player, #shorts-player');
  const videoId = player?.getVideoData?.()?.video_id;
  return { url: location.href, videoId: typeof videoId === 'string' ? videoId.slice(0, 64) : '' };
}

export function seekYouTubeVideo(input: {
  expectedUrl: string; videoId: string; duration: number; deadlineAt: number; startMs: number; inspectOnly: boolean;
}) {
  if (Date.now() >= input.deadlineAt || location.href !== input.expectedUrl) return { outcome: 'changed' };
  const player = document.querySelector('ytd-reel-video-renderer[is-active] #shorts-player')
    ?? document.querySelector('#movie_player, #shorts-player');
  const videoId = player?.getVideoData?.()?.video_id;
  if (!player || !videoId) return { outcome: 'identity-unavailable' };
  if (videoId !== input.videoId) return { outcome: 'changed' };
  const media = player.querySelector('video.html5-main-video');
  if (!media || player.classList.contains('ad-showing') || media.readyState < 1
    || !Number.isFinite(media.duration) || Math.abs(media.duration - input.duration) > 2
    || input.startMs >= media.duration * 1000) return { outcome: 'unavailable' };
  if (input.inspectOnly) return { outcome: 'ready', url: location.href, videoId };
  media.currentTime = input.startMs / 1000;
  if (Math.abs(media.currentTime - input.startMs / 1000) > 1) return { outcome: 'uncertain' };
  return { outcome: 'seeked', startMs: input.startMs };
}
