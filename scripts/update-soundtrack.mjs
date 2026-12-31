// Writes the latest songs from ListenBrainz to assets/soundtrack.json, which
// layouts/partials/header.html bakes into the sidebar at build time.
//
// Never fails the build: if ListenBrainz is down, keeps the songs already on
// the live site, and failing that the copy committed to the repo.
//
// Run locally with: node scripts/update-soundtrack.mjs
import { appendFile, readFile, writeFile } from 'node:fs/promises';

const USER = 'davecurry';
const SHOW = 5;
const FILE = new URL('../assets/soundtrack.json', import.meta.url);
const LIVE = process.env.SOUNDTRACK_LIVE_URL ?? 'https://davecurry.net/soundtrack.json';
const API = process.env.SOUNDTRACK_API_URL ?? 'https://api.listenbrainz.org';

async function getJSON(url) {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'davecurry.net soundtrack (https://davecurry.net)' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`${res.status} from ${new URL(url).host}`);
  return res.json();
}

async function cover(spotifyUrl, mapping) {
  if (spotifyUrl) {
    try {
      const { thumbnail_url } = await getJSON(`https://open.spotify.com/oembed?url=${encodeURIComponent(spotifyUrl)}`);
      if (thumbnail_url?.startsWith('https://')) return thumbnail_url;
    } catch (e) {
      console.warn(`No Spotify cover: ${e.message}`);
    }
  }
  const { caa_release_mbid: release, caa_id: id } = mapping ?? {};
  return release && id ? `https://coverartarchive.org/release/${release}/${id}-250.jpg` : '';
}

async function latestSongs() {
  const { payload } = await getJSON(`${API}/1/user/${USER}/listens?count=50`);
  const songs = new Map(); // one card per song, so repeats don't fill the stack
  for (const { track_metadata: t } of payload.listens) {
    const key = `${t.track_name}\n${t.artist_name}`.toLowerCase();
    if (t.track_name && t.artist_name && !songs.has(key)) songs.set(key, t);
    if (songs.size === SHOW) break;
  }
  if (songs.size < SHOW) throw new Error(`only ${songs.size} songs`);

  return Promise.all([...songs.values()].map(async (t) => {
    const link = t.additional_info?.spotify_id ?? '';
    const track = link.startsWith('https://open.spotify.com/track/') ? link : '';
    return {
      name: t.track_name,
      artist: t.artist_name,
      url: track || `https://open.spotify.com/search/${encodeURIComponent(`${t.track_name} ${t.artist_name}`)}`,
      image: await cover(track, t.mbid_mapping),
    };
  }));
}

const valid = (s) => Array.isArray(s) && s.length > 1 && s.every((x) => x.name && x.artist && x.url);

const live = await getJSON(LIVE).then((s) => (valid(s) ? s : null), () => null);
let songs;
let fresh = true;
try {
  songs = await latestSongs();
} catch (e) {
  console.warn(`ListenBrainz unavailable (${e.message}); keeping the previous songs.`);
  fresh = false;
  songs = live ?? JSON.parse(await readFile(FILE, 'utf8'));
}

await writeFile(FILE, JSON.stringify(songs, null, 2) + '\n');
songs.forEach((s) => console.log(`${s.name} - ${s.artist}`));

// Covers are left out of the comparison: their URLs can change on their own.
const ids = (list) => JSON.stringify(list?.map((s) => [s.name, s.artist]));
const changed = fresh && ids(songs) !== ids(live);
console.log(`changed: ${changed}`);
if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
