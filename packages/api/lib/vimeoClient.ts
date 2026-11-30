/**
 * @file packages/api/lib/vimeoClient.ts
 * @copyright Robert E. Taylor, Extropic Systems, 2025
 * @license MIT
 * @description Vimeo API client for extracting video IDs from showcases and enabling video playback.
 */

import axios from 'axios';

const VIMEO_API_BASE = process.env.VIMEO_API_BASE_URL || 'https://api.vimeo.com';
const VIMEO_BEARER_TOKEN = process.env.VIMEO_BEARER_TOKEN;

// Optional second Vimeo account (e.g. a team whose showcases the primary token cannot read).
// Its token reaches showcases via /users/{owner}/albums/{id} rather than /me/albums/{id}.
const VIMEO_TEAM_BEARER_TOKEN = process.env.VIMEO_TEAM_BEARER_TOKEN;
const VIMEO_TEAM_OWNER_ID = process.env.VIMEO_TEAM_OWNER_ID;

interface VimeoAccount {
  token: string;
  albumsBase: string;
}

// Accounts are tried in order; a 403/404 from one moves on to the next.
const VIMEO_ACCOUNTS: VimeoAccount[] = [];
if (VIMEO_BEARER_TOKEN) {
  VIMEO_ACCOUNTS.push({ token: VIMEO_BEARER_TOKEN, albumsBase: '/me/albums' });
}
if (VIMEO_TEAM_BEARER_TOKEN && VIMEO_TEAM_OWNER_ID) {
  VIMEO_ACCOUNTS.push({ token: VIMEO_TEAM_BEARER_TOKEN, albumsBase: `/users/${VIMEO_TEAM_OWNER_ID}/albums` });
} else if (VIMEO_TEAM_BEARER_TOKEN || VIMEO_TEAM_OWNER_ID) {
  console.warn('VIMEO_TEAM_BEARER_TOKEN and VIMEO_TEAM_OWNER_ID must both be set to use the second Vimeo account');
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// Gap between consecutive Vimeo write calls for one video, to stay under Vimeo's rate limits.
const VIMEO_CALL_GAP_MS = Number(process.env.VIMEO_CALL_GAP_MS ?? 500);
const VIMEO_MAX_RETRIES = 3;

/**
 * Run a Vimeo request, retrying on 429 (rate limited) and honouring Retry-After.
 */
async function withRateLimitRetry<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (error: any) {
      if (error?.response?.status !== 429 || attempt >= VIMEO_MAX_RETRIES) throw error;
      const retryAfter = Number(error.response.headers?.['retry-after']);
      const waitMs = Math.min(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2000 * (attempt + 1), 15000);
      console.warn(`Vimeo rate limited (429); retrying in ${waitMs}ms`);
      await sleep(waitMs);
    }
  }
}

const isAccessDenied = (error: any) => error?.response?.status === 403 || error?.response?.status === 404;

// Parse VIMEO_ALLOWED_DOMAINS as comma-separated list or JSON array
let VIMEO_ALLOWED_DOMAINS: string[] = [];
if (process.env.VIMEO_ALLOWED_DOMAINS) {
  try {
    // Try parsing as JSON array first
    VIMEO_ALLOWED_DOMAINS = JSON.parse(process.env.VIMEO_ALLOWED_DOMAINS);
    if (!Array.isArray(VIMEO_ALLOWED_DOMAINS)) {
      throw new Error('Not an array');
    }
  } catch {
    // If not JSON, treat as comma-separated string
    VIMEO_ALLOWED_DOMAINS = process.env.VIMEO_ALLOWED_DOMAINS
      .split(',')
      .map(d => d.trim())
      .filter(d => d.length > 0);
  }
}

if (VIMEO_ACCOUNTS.length === 0) {
  console.warn('VIMEO_BEARER_TOKEN environment variable is not set');
}

if (VIMEO_ALLOWED_DOMAINS.length === 0) {
  console.warn('VIMEO_ALLOWED_DOMAINS environment variable is not set or empty');
}

/**
 * A showcase whose video names don't map cleanly to languages. Raised in multi-language
 * mode so a misnamed video stops processing instead of silently replacing another language.
 */
export class ShowcaseLanguageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ShowcaseLanguageError';
  }
}

/**
 * Language detection from video name, ignoring case ("GERMAN", "german" and "German" all match).
 * The first entry whose spellings appear in the name wins. Returns null when none appears.
 */
const LANGUAGE_NAME_SPELLINGS: Array<[string, string[]]> = [
  ['English', ['english', 'foundations of compassion refuge sept 12 2012']],
  ['Portuguese', ['portuguese', 'portugese']],
  ['Spanish', ['spanish']],
  ['Italian', ['italian', 'itailan']],
  ['German', ['german']],
  ['Czech', ['czech']],
  ['French', ['french']],
  ['Chinese', ['chinese', 'mandarin', 'cantonese']],
];

function detectLanguage(name: string): string | null {
  const folded = String(name ?? '').toLowerCase();
  for (const [language, spellings] of LANGUAGE_NAME_SPELLINGS) {
    if (spellings.some((spelling) => folded.includes(spelling))) return language;
  }
  return null;
}

/**
 * Extract video IDs from a showcase
 * @param showcaseId - The Vimeo showcase ID
 * @param perLanguage - If true, treats showcase as per-language (all videos in one language). 
 *                     If false, treats showcase as multi-language (one video per day with multiple language tracks).
 * @returns Array of video objects with videoId, name, and language
 */
export async function getShowcaseVideos(
  showcaseId: string,
  perLanguage: boolean = false
): Promise<Array<{ videoId: string; name: string; language: string; index?: number }>> {
  if (VIMEO_ACCOUNTS.length === 0) {
    throw new Error('VIMEO_BEARER_TOKEN environment variable is not set');
  }

  try {
    let response;
    let lastError: any;
    for (const account of VIMEO_ACCOUNTS) {
      try {
        response = await withRateLimitRetry(() => axios.get(`${VIMEO_API_BASE}${account.albumsBase}/${showcaseId}/videos?per_page=100`, {
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${account.token}`,
          },
        }));
        break;
      } catch (error: any) {
        lastError = error;
        if (!isAccessDenied(error)) throw error;
        console.warn(`Showcase ${showcaseId} not accessible via ${account.albumsBase} (${error.response.status})`);
      }
    }
    if (!response) throw lastError;

    const result = response.data;

    if (!result.data || result.data.length === 0) {
      throw new Error('Showcase has no videos');
    }

    const resultList: Array<{ videoId: string; name: string; language: string; index?: number }> = [];

    if (perLanguage) {
      // Per-language mode: all videos in showcase are the same language
      // We need to determine the language from the first video or parameter
      // For now, we'll extract from the first video name
      // Names in single-language showcases often carry no language at all, so English is the default here
      let language = 'English';
      if (result.data.length > 0) {
        const detected = detectLanguage(result.data[0].name);
        if (detected) {
          language = detected;
        } else {
          console.log('ASSUMING ENGLISH: no language in video name:', result.data[0].name);
        }
      }

      // All videos get the same language.
      // Order by video name, comparing embedded numbers numerically ("2026 07 11 ... day 1 am"
      // before "day 1 pm" before "day 2 am"; "day 10" after "day 2"). Neither showcase order
      // nor video id reliably follows teaching order. Ties fall back to ascending id.
      const videoIdOf = (entry: any) => Number(entry.uri.replace('/videos/', ''));
      const ordered = [...result.data].sort((a: any, b: any) =>
        String(a.name ?? '').localeCompare(String(b.name ?? ''), undefined, { numeric: true, sensitivity: 'base' })
        || videoIdOf(a) - videoIdOf(b));
      ordered.forEach((entry: any, index: number) => {
        resultList.push({
          videoId: entry.uri.replace('/videos/', ''),
          name: entry.name,
          language,
          index,
        });
      });
    } else {
      // Multi-language mode: one video per language, and each name must say which language.
      // A name with no recognisable language (e.g. a typo) or two videos for the same language
      // would otherwise overwrite another language's slot, so refuse the whole showcase.
      const unknown: string[] = [];
      const seen = new Map<string, string[]>();
      for (const entry of result.data) {
        const videoId = entry.uri.replace('/videos/', '');
        const language = detectLanguage(entry.name);
        if (!language) {
          unknown.push(`${videoId} "${entry.name}"`);
          continue;
        }
        seen.set(language, [...(seen.get(language) || []), `${videoId} "${entry.name}"`]);
        resultList.push({
          videoId,
          name: entry.name,
          language,
        });
      }
      const problems: string[] = [];
      if (unknown.length > 0) {
        problems.push(`no language found in the name of ${unknown.join(', ')}`);
      }
      seen.forEach((videos, language) => {
        if (videos.length > 1) problems.push(`more than one ${language} video: ${videos.join(', ')}`);
      });
      if (problems.length > 0) {
        throw new ShowcaseLanguageError(
          `Showcase ${showcaseId}: ${problems.join('; ')}. Fix the video names in Vimeo, then process the showcase again.`
        );
      }
    }

    return resultList;
  } catch (error: any) {
    console.error('Error fetching showcase videos:', error);
    if (error instanceof ShowcaseLanguageError) throw error;
    if (error.response) {
      throw new Error(`Vimeo API error: ${error.response.status} ${error.response.statusText} - ${JSON.stringify(error.response.data)}`);
    }
    throw new Error(`Failed to fetch showcase videos: ${error.message}`);
  }
}

/**
 * Extract video IDs from showcase and return as embeddedVideoList format
 * @param showcaseId - The Vimeo showcase ID
 * @param perLanguage - If true, treats showcase as per-language
 * @returns For per-language: Array of {index, language, videoId}. For multi-language: Object { language: videoId, ... }
 */
export async function extractShowcaseToVideoList(
  showcaseId: string,
  perLanguage: boolean = false
): Promise<Record<string, string> | Array<{ index: number; language: string; videoId: string }>> {
  const videos = await getShowcaseVideos(showcaseId, perLanguage);

  if (perLanguage) {
    // Per-language mode: return array of videos with indices
    // Frontend will place each video at embeddedVideoList[video.index][language] = videoId
    return videos
      .filter(v => v.index !== undefined)
      .map(v => ({
        index: v.index!,
        language: v.language,
        videoId: v.videoId,
      }));
  } else {
    // Multi-language mode: each video is a different language for the same day
    const result: Record<string, string> = {};
    for (const video of videos) {
      result[video.language] = video.videoId;
    }
    return result;
  }
}

/**
 * Enable video playback by setting playbar and privacy settings
 * @param videoId - The Vimeo video ID
 */
export async function enableVideoPlayback(videoId: string): Promise<void> {
  if (VIMEO_ACCOUNTS.length === 0) {
    throw new Error('VIMEO_BEARER_TOKEN environment variable is not set');
  }

  if (VIMEO_ALLOWED_DOMAINS.length === 0) {
    throw new Error('VIMEO_ALLOWED_DOMAINS environment variable is not set or empty');
  }

  const url = `${VIMEO_API_BASE}/videos/${videoId}`;

  // First, set the playbar and embed settings
  const payload = {
    embed: {
      playbar: true, // Enable playbar (includes shuttle/scrub control)
      volume: true,
      buttons: {
        watchlater: false,
        share: false,
        embed: false,
        hd: false,
        fullscreen: true,
        scaling: true,
        like: false,
      },
      logos: {
        vimeo: false,
      },
      title: {
        name: 'hide',
        owner: 'hide',
        portrait: 'hide',
      },
    },
  };

  try {
    // Set embed settings, using whichever account owns/can edit the video
    let token: string | undefined;
    let lastError: any;
    for (const account of VIMEO_ACCOUNTS) {
      try {
        await withRateLimitRetry(() => axios.patch(url, payload, {
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${account.token}`,
          },
        }));
        token = account.token;
        break;
      } catch (error: any) {
        lastError = error;
        if (!isAccessDenied(error)) throw error;
      }
    }
    if (!token) throw lastError;

    // Set allowed domains - enable all domains in the list
    for (const domain of VIMEO_ALLOWED_DOMAINS) {
      const domainUrl = `${VIMEO_API_BASE}/videos/${videoId}/privacy/domains/${encodeURIComponent(domain)}`;
      try {
        await sleep(VIMEO_CALL_GAP_MS);
        await withRateLimitRetry(() => axios.put(domainUrl, {}, {
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${token}`,
          },
        }));
      } catch (error: any) {
        // Log but don't fail if one domain fails - continue with others
        console.warn(`Failed to enable domain ${domain} for video ${videoId}:`, error.response?.status, error.response?.statusText);
        // If it's not a 404 or similar, we might want to throw
        if (error.response && error.response.status >= 500) {
          throw error;
        }
      }
    }
  } catch (error: any) {
    console.error('Error enabling video playback:', error);
    if (error.response) {
      throw new Error(`Vimeo API error: ${error.response.status} ${error.response.statusText} - ${JSON.stringify(error.response.data)}`);
    }
    throw new Error(`Failed to enable video playback: ${error.message}`);
  }
}

