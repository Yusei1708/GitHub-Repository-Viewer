/**
 * api.js - GitHub REST & GraphQL API Service & Data Logic for GitHub Repository Viewer
 *
 * Manifest V3 compatible GitHub API client targeting GitHub REST API v2022-11-28
 * and GitHub GraphQL API.
 * Supports Bearer authentication with fine-grained or classic Personal Access Tokens (PAT),
 * strict RFC 8288 Link header auto-pagination restricted to api.github.com,
 * AbortSignal cancellation, cache-bypassing GETs, payload normalization,
 * robust error classification, client-side filtering/sorting, and relative date formatting.
 *
 * Environment Behavior:
 * - In Node.js runtime (tests/verification): attaches User-Agent: GitHub-Chrome-Extension/1.0
 * - In Browser/Extension popup: omits User-Agent to avoid browser console warnings
 */

export const GITHUB_BASE_URL = 'https://api.github.com';
export const GITHUB_GRAPHQL_URL = 'https://api.github.com/graphql';
export const GITHUB_API_VERSION = '2022-11-28';
export const USER_AGENT = 'GitHub-Chrome-Extension/1.0';

export const CONTRIBUTION_LEVEL_MAP = Object.freeze({
  'NONE': 0,
  'FIRST_QUARTILE': 1,
  'SECOND_QUARTILE': 2,
  'THIRD_QUARTILE': 3,
  'FOURTH_QUARTILE': 4
});

/**
 * Checks whether code is currently running in a Node.js runtime environment.
 * @returns {boolean}
 */
export function isNodeEnvironment() {
  return typeof window === 'undefined' ||
    (typeof process !== 'undefined' && Boolean(process.versions) && Boolean(process.versions.node));
}

/**
 * Validates a Personal Access Token string.
 * Rejects null, undefined, non-strings, or empty/whitespace-only tokens before network dispatch.
 * @param {any} token
 * @throws {Error} if token is invalid
 */
export function validateToken(token) {
  if (token === null || token === undefined || typeof token !== 'string' || !token.trim()) {
    throw new Error('Personal Access Token is required and cannot be empty.');
  }
}

/**
 * Generates standard GitHub API request headers.
 * Trims surrounding whitespace from token.
 * Conditionally attaches User-Agent only in Node.js environments.
 *
 * @param {string} [token] - GitHub Personal Access Token
 * @returns {Record<string, string>} Header dictionary
 */
export function getHeaders(token) {
  const cleanToken = (typeof token === 'string') ? token.trim() : '';
  const headers = {
    'Accept': 'application/vnd.github+json',
    'Authorization': `Bearer ${cleanToken}`,
    'X-GitHub-Api-Version': GITHUB_API_VERSION
  };

  if (isNodeEnvironment()) {
    headers['User-Agent'] = USER_AGENT;
  }

  return headers;
}

/**
 * Retrieves a header value case-insensitively from either a Fetch Headers instance
 * or a plain object map.
 *
 * @param {Headers|Record<string, string>|null|undefined} headers
 * @param {string} key
 * @returns {string|null}
 */
export function getHeaderValue(headers, key) {
  if (!headers || !key) return null;

  if (typeof headers.get === 'function') {
    return headers.get(key) ?? headers.get(key.toLowerCase()) ?? null;
  }

  if (typeof headers === 'object') {
    const target = key.toLowerCase();
    for (const k of Object.keys(headers)) {
      if (k.toLowerCase() === target) {
        return headers[k] ?? null;
      }
    }
  }

  return null;
}

/**
 * Parses RFC 8288 Link header to extract the URL for rel="next".
 * Handles single-link, multi-link, space-separated multi-rel tokens (e.g. rel="prefetch next"),
 * quoted/unquoted rel values, and case-insensitive rel tokens.
 * Rejects any URL whose origin is not strictly https://api.github.com so PATs are never leaked.
 *
 * @param {string|null|undefined} linkHeader - Raw Link header from HTTP response
 * @returns {string|null} Next page URL or null if absent/invalid/untrusted
 */
export function parseNextLink(linkHeader) {
  if (!linkHeader || typeof linkHeader !== 'string') return null;

  const parts = linkHeader.split(/,\s*(?=<)/);
  for (const part of parts) {
    const sections = part.split(';');
    if (sections.length < 2) continue;

    const urlMatch = sections[0].match(/<([^>]+)>/);
    if (!urlMatch) continue;

    const rawUrl = urlMatch[1].trim();
    let hasNextRel = false;

    for (let i = 1; i < sections.length; i++) {
      const relMatch = sections[i].trim().match(/^rel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s;]+))/i);
      if (!relMatch) continue;
      const relValue = (relMatch[1] ?? relMatch[2] ?? relMatch[3] ?? '').trim();
      const tokens = relValue.split(/\s+/).filter(Boolean);
      if (tokens.some(t => t.toLowerCase() === 'next')) {
        hasNextRel = true;
        break;
      }
    }

    if (!hasNextRel) continue;

    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol === 'https:' && parsed.origin === GITHUB_BASE_URL) {
        return parsed.href;
      }
    } catch {
      // Ignore malformed URLs
    }
  }

  return null;
}

/**
 * Classifies API responses and errors into categorized error objects.
 * Accurately detects request aborts, network outages, invalid tokens (401),
 * rate limits (403/429 with numeric or HTTP-date Retry-After), insufficient scopes, and server errors (5xx).
 *
 * @param {number} status - HTTP status code (0 for network exceptions)
 * @param {Headers|object} [headers={}] - Response headers
 * @param {object} [body={}] - Parsed response JSON body
 * @param {Error|null} [networkError=null] - Network/fetch error if caught
 * @returns {{ type: string, message: string, status: number }}
 */
export function classifyApiError(status, headers = {}, body = {}, networkError = null) {
  if (networkError) {
    if (networkError.name === 'AbortError') {
      return {
        type: 'ABORTED',
        message: 'Request aborted.',
        status: 0
      };
    }

    return {
      type: 'NETWORK_ERROR',
      message: 'Network connection error. Please check your internet connection and try again.',
      status: 0
    };
  }

  if (status === 401) {
    return {
      type: 'UNAUTHORIZED',
      message: 'Invalid or expired Personal Access Token. Please verify your token and reconnect.',
      status: 401
    };
  }

  if (status === 403 || status === 429) {
    const remaining = getHeaderValue(headers, 'x-ratelimit-remaining');
    const reset = getHeaderValue(headers, 'x-ratelimit-reset');
    const retryAfter = getHeaderValue(headers, 'retry-after');
    const bodyMsg = (body && typeof body.message === 'string') ? body.message : '';

    const isRateLimit = remaining === '0' ||
      status === 429 ||
      bodyMsg.toLowerCase().includes('rate limit');

    if (isRateLimit) {
      let details = '';
      if (retryAfter) {
        const trimmed = String(retryAfter).trim();
        if (/^\d+$/.test(trimmed)) {
          details = ` Please retry in ${trimmed} seconds.`;
        } else {
          const retryMs = Date.parse(trimmed);
          if (!Number.isNaN(retryMs)) {
            const diffSec = Math.max(0, Math.ceil((retryMs - Date.now()) / 1000));
            if (diffSec <= 120) {
              details = ` Please retry in ${diffSec} seconds.`;
            } else {
              const timeStr = new Date(retryMs).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
              details = ` Please retry after ${timeStr}.`;
            }
          } else {
            details = ' Please retry shortly.';
          }
        }
      } else if (reset) {
        const resetEpoch = parseInt(String(reset), 10);
        if (!Number.isNaN(resetEpoch)) {
          const resetDate = new Date(resetEpoch * 1000);
          const diffMin = Math.max(0, Math.ceil((resetDate.getTime() - Date.now()) / 60000));
          const timeStr = resetDate.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
          details = ` Resets at ${timeStr} (in ~${diffMin} min).`;
        }
      }

      return {
        type: 'RATE_LIMITED',
        message: `GitHub API rate limit exceeded.${details}`,
        status
      };
    }

    return {
      type: 'FORBIDDEN',
      message: bodyMsg || 'Access forbidden: Insufficient token permissions. Please ensure your token has read-only access to User profile and Repositories.',
      status: 403
    };
  }

  if (status >= 500) {
    return {
      type: 'SERVER_ERROR',
      message: `GitHub service error (HTTP ${status}). Please try again later.`,
      status
    };
  }

  return {
    type: 'UNKNOWN',
    message: (body && body.message) || `API error occurred (HTTP ${status}).`,
    status
  };
}

/**
 * Strips unused fields from a GitHub user profile response to minimize storage footprint.
 *
 * @param {object} raw - Raw GitHub /user payload
 * @returns {{ login: string, name: string, avatar_url: string, html_url: string, public_repos: number }}
 */
export function normalizeProfile(raw) {
  const login = (raw && typeof raw.login === 'string') ? raw.login : '';
  const displayName = (raw && typeof raw.name === 'string' && raw.name.trim()) ? raw.name.trim() : login;

  return {
    login,
    name: displayName,
    avatar_url: (raw && typeof raw.avatar_url === 'string') ? raw.avatar_url : '',
    html_url: (raw && typeof raw.html_url === 'string' && raw.html_url)
      ? raw.html_url
      : (login ? `https://github.com/${login}` : 'https://github.com'),
    public_repos: (raw && typeof raw.public_repos === 'number') ? raw.public_repos : 0
  };
}

/**
 * Strips unused URL/metadata bloat from a GitHub repository object (~94% smaller cache).
 *
 * @param {object} raw - Raw GitHub repository object
 * @returns {object} Minimal normalized repository object
 */
export function normalizeRepo(raw) {
  const isPrivate = Boolean(raw?.private);
  const visibility = (typeof raw?.visibility === 'string' && raw.visibility)
    ? raw.visibility
    : (isPrivate ? 'private' : 'public');

  return {
    id: raw?.id ?? null,
    name: typeof raw?.name === 'string' ? raw.name : '',
    full_name: typeof raw?.full_name === 'string' ? raw.full_name : (typeof raw?.name === 'string' ? raw.name : ''),
    owner: raw?.owner?.login ? { login: raw.owner.login } : null,
    html_url: typeof raw?.html_url === 'string' ? raw.html_url : '',
    private: isPrivate,
    visibility,
    fork: Boolean(raw?.fork),
    archived: Boolean(raw?.archived),
    description: typeof raw?.description === 'string' ? raw.description : null,
    language: typeof raw?.language === 'string' ? raw.language : null,
    stargazers_count: typeof raw?.stargazers_count === 'number' ? raw.stargazers_count : 0,
    forks_count: typeof raw?.forks_count === 'number' ? raw.forks_count : 0,
    pushed_at: typeof raw?.pushed_at === 'string' ? raw.pushed_at : null,
    updated_at: typeof raw?.updated_at === 'string' ? raw.updated_at : null,
    created_at: typeof raw?.created_at === 'string' ? raw.created_at : null
  };
}

/**
 * Safely parses a JSON response body, throwing a structured INVALID_RESPONSE error on malformed JSON.
 *
 * @param {Response} response
 * @returns {Promise<any>}
 */
async function parseJsonResponse(response) {
  try {
    return await response.json();
  } catch (parseErr) {
    const err = new Error('Received an invalid response from GitHub API. Please try again.');
    err.type = 'INVALID_RESPONSE';
    err.status = response.status;
    err.originalError = parseErr;
    throw err;
  }
}

/**
 * Builds a structured API Error from a caught fetch error (network or AbortError).
 *
 * @param {Error} networkErr
 * @returns {Error}
 */
function buildNetworkError(networkErr) {
  const errorInfo = classifyApiError(0, {}, {}, networkErr);
  const err = new Error(errorInfo.message);
  err.type = errorInfo.type;
  err.status = 0;
  err.originalError = networkErr;
  return err;
}

/**
 * Builds a structured API Error from an HTTP non-OK response.
 *
 * @param {Response} response
 * @returns {Promise<Error>}
 */
async function buildHttpError(response) {
  const body = await response.json().catch(() => ({}));
  const errorInfo = classifyApiError(response.status, response.headers, body);
  const err = new Error(errorInfo.message);
  err.type = errorInfo.type;
  err.status = response.status;
  err.details = errorInfo;
  return err;
}

/**
 * Pure function to filter repositories in-memory by visibility and search query
 * across name, full_name (owner/repo), description, and language.
 * Safe against special regex characters (c++, .*, [a-z], etc.) and handles null fields.
 *
 * @param {Array<object>} repos - Array of repository objects
 * @param {string} query - User search query
 * @param {'all'|'public'|'private'} [visibility='all'] - Optional visibility filter
 * @returns {Array<object>} Filtered repository list
 */
export function filterRepositories(repos, query, visibility = 'all') {
  if (!Array.isArray(repos)) return [];

  const q = (typeof query === 'string') ? query.trim().toLowerCase() : '';
  const vis = (visibility === 'public' || visibility === 'private') ? visibility : 'all';

  if (!q && vis === 'all') return repos;

  return repos.filter(repo => {
    if (!repo || typeof repo !== 'object') return false;

    if (vis === 'public') {
      if (repo.private || repo.visibility === 'private' || repo.visibility === 'internal') {
        return false;
      }
    } else if (vis === 'private') {
      if (!repo.private && repo.visibility !== 'private' && repo.visibility !== 'internal') {
        return false;
      }
    }

    if (!q) return true;

    const name = (typeof repo.name === 'string') ? repo.name.toLowerCase() : '';
    const fullName = (typeof repo.full_name === 'string') ? repo.full_name.toLowerCase() : '';
    const desc = (typeof repo.description === 'string') ? repo.description.toLowerCase() : '';
    const lang = (typeof repo.language === 'string') ? repo.language.toLowerCase() : '';
    return name.includes(q) || fullName.includes(q) || desc.includes(q) || lang.includes(q);
  });
}

/**
 * Returns the primary activity timestamp for a repository, preferring pushed_at
 * (latest commit/push) and falling back to updated_at or created_at for empty repos.
 *
 * @param {object|null|undefined} repo - Repository object
 * @returns {string|null} ISO timestamp string or null
 */
export function getRepoActivityTimestamp(repo) {
  if (!repo || typeof repo !== 'object') return null;
  return repo.pushed_at || repo.updated_at || repo.created_at || null;
}

/**
 * Sorts repositories according to the selected sort criterion without mutating the input array.
 *
 * @param {Array<object>} repos - Array of repository objects
 * @param {'pushed'|'updated'|'stars'|'name'} [sortBy='pushed']
 * @returns {Array<object>} New sorted repository array
 */
export function sortRepositories(repos, sortBy = 'pushed') {
  if (!Array.isArray(repos)) return [];

  const toEpoch = (isoStr) => {
    if (!isoStr || typeof isoStr !== 'string') return 0;
    const ms = new Date(isoStr).getTime();
    return Number.isNaN(ms) ? 0 : ms;
  };

  const compareNames = (a, b) => {
    const nameDiff = (a?.name || '').toLowerCase().localeCompare((b?.name || '').toLowerCase());
    if (nameDiff !== 0) return nameDiff;
    return (a?.full_name || '').toLowerCase().localeCompare((b?.full_name || '').toLowerCase());
  };

  const comparePushed = (a, b) => {
    const primaryDiff = toEpoch(getRepoActivityTimestamp(b)) - toEpoch(getRepoActivityTimestamp(a));
    if (primaryDiff !== 0) return primaryDiff;
    const updatedDiff = toEpoch(b?.updated_at) - toEpoch(a?.updated_at);
    if (updatedDiff !== 0) return updatedDiff;
    return compareNames(a, b);
  };

  return [...repos].sort((a, b) => {
    if (sortBy === 'updated') {
      const aTime = a?.updated_at || a?.pushed_at || a?.created_at;
      const bTime = b?.updated_at || b?.pushed_at || b?.created_at;
      const diff = toEpoch(bTime) - toEpoch(aTime);
      return diff !== 0 ? diff : compareNames(a, b);
    }

    if (sortBy === 'stars') {
      const starsDiff = (b?.stargazers_count || 0) - (a?.stargazers_count || 0);
      return starsDiff !== 0 ? starsDiff : comparePushed(a, b);
    }

    if (sortBy === 'name') {
      return compareNames(a, b);
    }

    return comparePushed(a, b);
  });
}

/**
 * Sorts repositories by most recent commit push (pushed_at descending)
 * without mutating the input array.
 *
 * @param {Array<object>} repos - Array of repository objects
 * @returns {Array<object>} New sorted repository array
 */
export function sortRepositoriesByPushed(repos) {
  return sortRepositories(repos, 'pushed');
}

/**
 * Formats an ISO 8601 date string into human-readable relative time.
 * Accepts an optional reference timestamp for deterministic testing.
 *
 * Output formats:
 * - < 60 seconds: "just now"
 * - < 60 minutes: "Xm ago"
 * - < 24 hours: "Xh ago"
 * - 1 day: "yesterday"
 * - < 30 days: "Xd ago"
 * - >= 30 days: "MMM DD, YYYY" (e.g. "Sep 20, 2026")
 * - invalid/null: "N/A"
 *
 * @param {string|null|undefined} isoString - ISO date string (e.g. repo.pushed_at or repo.updated_at)
 * @param {number} [nowTimestamp=Date.now()] - Reference epoch milliseconds
 * @returns {string}
 */
export function formatRelativeTime(isoString, nowTimestamp = Date.now()) {
  if (!isoString || typeof isoString !== 'string') return 'N/A';

  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return 'N/A';

  const diffMs = nowTimestamp - date.getTime();
  if (diffMs < 0) return 'just now'; // Clamp future dates due to slight clock skew

  const diffSec = Math.floor(diffMs / 1000);
  const diffMin = Math.floor(diffSec / 60);
  const diffHr = Math.floor(diffMin / 60);
  const diffDays = Math.floor(diffHr / 24);

  if (diffSec < 60) return 'just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  if (diffHr < 24) return `${diffHr}h ago`;
  if (diffDays === 1) return 'yesterday';
  if (diffDays < 30) return `${diffDays}d ago`;

  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/**
 * Fetches authenticated user profile from GET https://api.github.com/user.
 * Bypasses browser HTTP max-age caching to ensure fresh data on refresh.
 *
 * @param {string} token - GitHub PAT
 * @param {{ signal?: AbortSignal }} [options={}]
 * @returns {Promise<{ login: string, name: string, avatar_url: string, html_url: string, public_repos: number }>}
 */
export async function fetchUserProfile(token, options = {}) {
  validateToken(token);
  const cleanToken = token.trim();
  const url = `${GITHUB_BASE_URL}/user`;

  let response;
  try {
    response = await fetch(url, {
      method: 'GET',
      headers: getHeaders(cleanToken),
      cache: 'no-cache',
      signal: options?.signal
    });
  } catch (networkErr) {
    throw buildNetworkError(networkErr);
  }

  if (!response.ok) {
    throw await buildHttpError(response);
  }

  const raw = await parseJsonResponse(response);
  if (!raw || typeof raw !== 'object' || typeof raw.login !== 'string') {
    const err = new Error('Received an invalid user profile response from GitHub API.');
    err.type = 'INVALID_RESPONSE';
    err.status = response.status;
    throw err;
  }

  return normalizeProfile(raw);
}

/**
 * Fetches all accessible repositories for the authenticated user from GET /user/repos.
 * Traverses RFC 8288 Link headers for pagination up to maxPages and normalizes payloads.
 *
 * @param {string} token - GitHub PAT
 * @param {number|{ maxPages?: number, signal?: AbortSignal }} [maxPagesOrOptions=10] - Page cap or options
 * @param {{ signal?: AbortSignal }} [options={}]
 * @returns {Promise<Array<object>>} Accumulated normalized list of repositories
 */
export async function fetchAllUserRepos(token, maxPagesOrOptions = 10, options = {}) {
  validateToken(token);
  const cleanToken = token.trim();

  let max = 10;
  let opts = options;
  if (typeof maxPagesOrOptions === 'object' && maxPagesOrOptions !== null) {
    opts = maxPagesOrOptions;
    if (typeof opts.maxPages === 'number' && opts.maxPages > 0) {
      max = opts.maxPages;
    }
  } else if (typeof maxPagesOrOptions === 'number' && maxPagesOrOptions > 0) {
    max = maxPagesOrOptions;
  }

  let url = `${GITHUB_BASE_URL}/user/repos?per_page=100&sort=pushed&direction=desc`;
  const allRepos = [];
  let pageCount = 0;

  while (url && pageCount < max) {
    pageCount++;

    let response;
    try {
      response = await fetch(url, {
        method: 'GET',
        headers: getHeaders(cleanToken),
        cache: 'no-cache',
        signal: opts?.signal
      });
    } catch (networkErr) {
      throw buildNetworkError(networkErr);
    }

    if (!response.ok) {
      throw await buildHttpError(response);
    }

    const repos = await parseJsonResponse(response);
    if (!Array.isArray(repos)) {
      const err = new Error('Received an invalid repository list from GitHub API.');
      err.type = 'INVALID_RESPONSE';
      err.status = response.status;
      throw err;
    }

    if (repos.length === 0) {
      break;
    }

    for (const repo of repos) {
      if (repo && typeof repo === 'object') {
        allRepos.push(normalizeRepo(repo));
      }
    }

    const linkHeader = getHeaderValue(response.headers, 'link');
    url = parseNextLink(linkHeader);
  }

  return sortRepositoriesByPushed(allRepos);
}

/**
 * Fetches user contribution calendar from GitHub GraphQL API.
 * Uses viewer if username is not provided, or user(login: $login) if username is provided.
 *
 * @param {string} token - GitHub PAT
 * @param {string|null} [username=null] - GitHub username/handle
 * @param {{ signal?: AbortSignal }} [options={}]
 * @returns {Promise<{
 *   totalContributions: number,
 *   months: Array<{ name: string, year: number, firstDay: string, totalWeeks: number }>,
 *   weeks: Array<{ contributionDays: Array<{ date: string, weekday: number, contributionCount: number, contributionLevel: string }> }>
 * }>}
 */
export async function fetchUserContributions(token, username = null, options = {}) {
  validateToken(token);
  const cleanToken = token.trim();

  const query = username
    ? `query($login: String!) {
        user(login: $login) {
          contributionsCollection {
            contributionCalendar {
              totalContributions
              months {
                name
                year
                firstDay
                totalWeeks
              }
              weeks {
                contributionDays {
                  date
                  weekday
                  contributionCount
                  contributionLevel
                }
              }
            }
          }
        }
      }`
    : `query {
        viewer {
          contributionsCollection {
            contributionCalendar {
              totalContributions
              months {
                name
                year
                firstDay
                totalWeeks
              }
              weeks {
                contributionDays {
                  date
                  weekday
                  contributionCount
                  contributionLevel
                }
              }
            }
          }
        }
      }`;

  const headers = {
    ...getHeaders(cleanToken),
    'Content-Type': 'application/json'
  };

  const bodyPayload = {
    query,
    variables: username ? { login: username } : {}
  };

  let response;
  try {
    response = await fetch(GITHUB_GRAPHQL_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify(bodyPayload),
      signal: options?.signal
    });
  } catch (networkErr) {
    throw buildNetworkError(networkErr);
  }

  if (!response.ok) {
    throw await buildHttpError(response);
  }

  const json = await parseJsonResponse(response);
  if (json.errors && Array.isArray(json.errors) && json.errors.length > 0) {
    const firstErr = json.errors[0];
    const errMsg = firstErr.message || 'GraphQL query returned errors';
    const err = new Error(errMsg);
    err.type = firstErr.type || 'GRAPHQL_ERROR';
    err.status = 200;
    throw err;
  }

  const data = json.data || {};
  const target = data.user || data.viewer;
  const calendar = target?.contributionsCollection?.contributionCalendar;

  if (!calendar) {
    const err = new Error('Contribution calendar data unavailable for this user.');
    err.type = 'NOT_FOUND';
    err.status = 200;
    throw err;
  }

  return {
    totalContributions: typeof calendar.totalContributions === 'number' ? calendar.totalContributions : 0,
    months: Array.isArray(calendar.months) ? calendar.months : [],
    weeks: Array.isArray(calendar.weeks) ? calendar.weeks : []
  };
}

export default {
  GITHUB_BASE_URL,
  GITHUB_GRAPHQL_URL,
  GITHUB_API_VERSION,
  USER_AGENT,
  CONTRIBUTION_LEVEL_MAP,
  isNodeEnvironment,
  validateToken,
  getHeaders,
  getHeaderValue,
  parseNextLink,
  classifyApiError,
  normalizeProfile,
  normalizeRepo,
  filterRepositories,
  getRepoActivityTimestamp,
  sortRepositories,
  sortRepositoriesByPushed,
  formatRelativeTime,
  fetchUserProfile,
  fetchAllUserRepos,
  fetchUserContributions
};
