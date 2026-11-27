// Turns a YouTube or Vimeo link into the address of its embeddable player.
// Only these two sites are allowed, and the video id is checked, so nothing else can ever be embedded.
// Returns null for any other link.
export function toEmbedUrl(link) {
  if (!link) return null;
  let url;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  const host = url.hostname.replace(/^(www|m)\./, '');

  let youtubeId = null;
  if (host === 'youtu.be') youtubeId = url.pathname.slice(1);
  else if (host === 'youtube.com') {
    if (url.pathname === '/watch') youtubeId = url.searchParams.get('v');
    else youtubeId = url.pathname.match(/^\/(?:embed|shorts|live)\/([\w-]{11})/)?.[1] ?? null;
  }
  if (youtubeId && /^[\w-]{11}$/.test(youtubeId)) {
    return `https://www.youtube-nocookie.com/embed/${youtubeId}`;
  }

  let vimeoId = null;
  if (host === 'vimeo.com') vimeoId = url.pathname.match(/^\/(\d{6,12})(?:\/|$)/)?.[1] ?? null;
  else if (host === 'player.vimeo.com')
    vimeoId = url.pathname.match(/^\/video\/(\d{6,12})/)?.[1] ?? null;
  if (vimeoId) return `https://player.vimeo.com/video/${vimeoId}`;

  return null;
}
