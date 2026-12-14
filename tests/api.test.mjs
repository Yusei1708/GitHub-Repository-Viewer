import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GITHUB_BASE_URL,
  GITHUB_API_VERSION,
  USER_AGENT,
  validateToken,
  getHeaders,
  getHeaderValue,
  parseNextLink,
  classifyApiError,
  normalizeProfile,
  normalizeRepo,
  filterRepositories,
  sortRepositories,
  sortRepositoriesByPushed,
  formatRelativeTime,
  fetchUserProfile,
  fetchAllUserRepos,
  fetchUserContributions
} from '../api.js';

function withMockFetch(mockImpl, fn) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = mockImpl;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      globalThis.fetch = originalFetch;
    });
}

test('validateToken rejects empty, null, undefined, and non-strings', () => {
  assert.throws(() => validateToken(null));
  assert.throws(() => validateToken(undefined));
  assert.throws(() => validateToken(123));
  assert.throws(() => validateToken(''));
  assert.throws(() => validateToken('   \n\t  '));
  assert.doesNotThrow(() => validateToken('ghp_example123'));
});

test('getHeaders trims token and includes Node User-Agent and API version', () => {
  const headers = getHeaders('  tok_abc  ');
  assert.equal(headers.Authorization, 'Bearer tok_abc');
  assert.equal(headers.Accept, 'application/vnd.github+json');
  assert.equal(headers['X-GitHub-Api-Version'], GITHUB_API_VERSION);
  assert.equal(headers['User-Agent'], USER_AGENT);
});

test('getHeaderValue reads case-insensitively from Headers and plain objects', () => {
  const headersObj = new Headers({ 'X-RateLimit-Remaining': '0', Link: '<https://api.github.com/x>; rel="next"' });
  assert.equal(getHeaderValue(headersObj, 'x-ratelimit-remaining'), '0');
  assert.equal(getHeaderValue(headersObj, 'LINK'), '<https://api.github.com/x>; rel="next"');

  const plain = { 'X-RateLimit-Remaining': '0', 'Retry-After': '30' };
  assert.equal(getHeaderValue(plain, 'x-ratelimit-remaining'), '0');
  assert.equal(getHeaderValue(plain, 'retry-after'), '30');
  assert.equal(getHeaderValue(plain, 'missing'), null);
});

test('parseNextLink handles single, multi-link, multi-rel RFC 8288, and rejects untrusted origins', () => {
  assert.equal(parseNextLink(null), null);
  assert.equal(parseNextLink(''), null);
  assert.equal(parseNextLink('malformed'), null);

  const single = '<https://api.github.com/user/repos?page=2>; rel="next"';
  assert.equal(parseNextLink(single), 'https://api.github.com/user/repos?page=2');

  const multi = '<https://api.github.com/user/repos?page=1>; rel="prev", <https://api.github.com/user/repos?page=3>; rel="next"';
  assert.equal(parseNextLink(multi), 'https://api.github.com/user/repos?page=3');

  const multiRel = '<https://api.github.com/user/repos?page=2>; rel="prefetch next"';
  assert.equal(parseNextLink(multiRel), 'https://api.github.com/user/repos?page=2');

  const unquoted = '<https://api.github.com/user/repos?page=4>; rel=NEXT';
  assert.equal(parseNextLink(unquoted), 'https://api.github.com/user/repos?page=4');

  const evil = '<https://evil.example.com/steal>; rel="next"';
  assert.equal(parseNextLink(evil), null);

  const downgradeHttp = '<http://api.github.com/user/repos?page=2>; rel="next"';
  assert.equal(parseNextLink(downgradeHttp), null);
});

test('classifyApiError handles abort, network, 401, 403/429 rate limits, HTTP-date Retry-After, and 5xx', () => {
  const abortErr = new Error('The operation was aborted');
  abortErr.name = 'AbortError';
  assert.equal(classifyApiError(0, {}, {}, abortErr).type, 'ABORTED');

  assert.equal(classifyApiError(0, {}, {}, new Error('offline')).type, 'NETWORK_ERROR');
  assert.equal(classifyApiError(401).type, 'UNAUTHORIZED');

  const mixedCaseLimit = classifyApiError(403, { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(Math.floor(Date.now() / 1000) + 600) }, {});
  assert.equal(mixedCaseLimit.type, 'RATE_LIMITED');
  assert.match(mixedCaseLimit.message, /Resets at/);

  const headersLimit = classifyApiError(403, new Headers({ 'x-ratelimit-remaining': '0' }), {});
  assert.equal(headersLimit.type, 'RATE_LIMITED');

  const retrySeconds = classifyApiError(429, { 'retry-after': '45' }, {});
  assert.equal(retrySeconds.type, 'RATE_LIMITED');
  assert.match(retrySeconds.message, /Please retry in 45 seconds\./);

  const futureHttpDate = new Date(Date.now() + 600_000).toUTCString();
  const retryDate = classifyApiError(429, { 'Retry-After': futureHttpDate }, {});
  assert.equal(retryDate.type, 'RATE_LIMITED');
  assert.ok(!retryDate.message.includes('GMT seconds'));
  assert.match(retryDate.message, /Please retry/);

  assert.equal(classifyApiError(403, {}, { message: 'Resource not accessible' }).type, 'FORBIDDEN');
  assert.equal(classifyApiError(502).type, 'SERVER_ERROR');
});

test('normalizeProfile and normalizeRepo strip bloat and preserve required fields', () => {
  const profile = normalizeProfile({
    login: 'octocat',
    name: '  ',
    avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4',
    followers_url: 'https://api.github.com/users/octocat/followers',
    public_repos: 12
  });
  assert.deepEqual(profile, {
    login: 'octocat',
    name: 'octocat',
    avatar_url: 'https://avatars.githubusercontent.com/u/1?v=4',
    html_url: 'https://github.com/octocat',
    public_repos: 12
  });

  const repo = normalizeRepo({
    id: 42,
    name: 'demo',
    full_name: 'org/demo',
    owner: { login: 'org', avatar_url: 'ignored', events_url: 'ignored' },
    html_url: 'https://github.com/org/demo',
    private: true,
    fork: true,
    archived: false,
    description: 'Desc',
    language: 'Python',
    stargazers_count: 15,
    forks_count: 3,
    pushed_at: '2026-12-10T00:00:00Z',
    updated_at: '2026-12-09T00:00:00Z',
    created_at: '2025-01-01T00:00:00Z',
    archive_url: 'bloat',
    blobs_url: 'bloat'
  });
  assert.equal('archive_url' in repo, false);
  assert.deepEqual(repo.owner, { login: 'org' });
  assert.equal(repo.visibility, 'private');
  assert.equal(repo.stargazers_count, 15);
  assert.equal(repo.forks_count, 3);
});

test('filterRepositories searches name, full_name, description, language, special regex chars, and visibility', () => {
  const repos = [
    { name: 'c++_engine', full_name: 'alice/c++_engine', description: 'Fast [a-z] parser', language: 'C++', private: false, visibility: 'public' },
    { name: 'secret-ai', full_name: 'my-org/secret-ai', description: null, language: 'Python', private: true, visibility: 'private' },
    { name: 'internal-lib', full_name: 'my-org/internal-lib', description: 'Core SDK', language: 'TypeScript', private: true, visibility: 'internal' }
  ];

  assert.equal(filterRepositories(repos, 'c++').length, 1);
  assert.equal(filterRepositories(repos, '[a-z]').length, 1);
  assert.equal(filterRepositories(repos, 'my-org').length, 2);
  assert.equal(filterRepositories(repos, 'python').length, 1);
  assert.equal(filterRepositories(repos, '', 'public').length, 1);
  assert.equal(filterRepositories(repos, '', 'private').length, 2);
  assert.equal(filterRepositories(repos, 'python', 'public').length, 0);
});

test('sortRepositories sorts without mutating input across pushed, updated, stars, and name', () => {
  const repos = [
    { name: 'zeta', stargazers_count: 5, pushed_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-05T00:00:00Z' },
    { name: 'alpha', stargazers_count: 20, pushed_at: '2026-12-03T00:00:00Z', updated_at: '2026-12-03T00:00:00Z' },
    { name: 'Beta', stargazers_count: 2, pushed_at: '2026-12-10T00:00:00Z', updated_at: '2026-12-01T00:00:00Z' }
  ];
  const snapshot = repos.map(r => r.name);

  assert.deepEqual(sortRepositoriesByPushed(repos).map(r => r.name), ['Beta', 'alpha', 'zeta']);
  assert.deepEqual(sortRepositories(repos, 'updated').map(r => r.name), ['zeta', 'alpha', 'Beta']);
  assert.deepEqual(sortRepositories(repos, 'stars').map(r => r.name), ['alpha', 'zeta', 'Beta']);
  assert.deepEqual(sortRepositories(repos, 'name').map(r => r.name), ['alpha', 'Beta', 'zeta']);
  assert.deepEqual(repos.map(r => r.name), snapshot);
});

test('formatRelativeTime formats all boundary intervals cleanly', () => {
  const now = Date.UTC(2026, 11, 14, 12, 0, 0);
  assert.equal(formatRelativeTime(null, now), 'N/A');
  assert.equal(formatRelativeTime('not-a-date', now), 'N/A');
  assert.equal(formatRelativeTime(new Date(now + 10_000).toISOString(), now), 'just now');
  assert.equal(formatRelativeTime(new Date(now - 59_000).toISOString(), now), 'just now');
  assert.equal(formatRelativeTime(new Date(now - 60_000).toISOString(), now), '1m ago');
  assert.equal(formatRelativeTime(new Date(now - 3_600_000).toISOString(), now), '1h ago');
  assert.equal(formatRelativeTime(new Date(now - 86_400_000).toISOString(), now), 'yesterday');
  assert.equal(formatRelativeTime(new Date(now - 5 * 86_400_000).toISOString(), now), '5d ago');
  assert.equal(formatRelativeTime(new Date(now - 30 * 86_400_000).toISOString(), now), 'Nov 14, 2026');
});

test('fetchUserProfile uses cache:no-cache, passes signal, normalizes profile, and rejects invalid JSON', async () => {
  let seenInit;
  await withMockFetch(async (url, init) => {
    seenInit = init;
    assert.equal(url, `${GITHUB_BASE_URL}/user`);
    return new Response(JSON.stringify({ login: 'yusei', name: 'Yusei', extra_bloat: 'x' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    });
  }, async () => {
    const controller = new AbortController();
    const profile = await fetchUserProfile('tok_test', { signal: controller.signal });
    assert.equal(seenInit.cache, 'no-cache');
    assert.equal(seenInit.signal, controller.signal);
    assert.equal(profile.login, 'yusei');
    assert.equal('extra_bloat' in profile, false);
  });

  await withMockFetch(async () => new Response('<html>bad</html>', { status: 200 }), async () => {
    await assert.rejects(() => fetchUserProfile('tok_test'), err => err.type === 'INVALID_RESPONSE');
  });
});

test('fetchAllUserRepos paginates trusted links, ignores untrusted links, and propagates abort', async () => {
  const seenUrls = [];
  await withMockFetch(async (url, init) => {
    seenUrls.push(url);
    assert.equal(init.cache, 'no-cache');
    if (seenUrls.length === 1) {
      return new Response(JSON.stringify([{ id: 1, name: 'r1', pushed_at: '2026-12-01T00:00:00Z', unused: 123 }]), {
        status: 200,
        headers: {
          Link: '<https://api.github.com/user/repos?page=2>; rel="next"'
        }
      });
    }
    return new Response(JSON.stringify([{ id: 2, name: 'r2', pushed_at: '2026-12-10T00:00:00Z' }]), {
      status: 200,
      headers: {
        Link: '<https://evil.example.com/pwn>; rel="next"'
      }
    });
  }, async () => {
    const repos = await fetchAllUserRepos('tok_test');
    assert.equal(seenUrls.length, 2);
    assert.deepEqual(repos.map(r => r.name), ['r2', 'r1']);
    assert.equal('unused' in repos[1], false);
  });

  const controller = new AbortController();
  controller.abort();
  await withMockFetch(async (_url, init) => {
    assert.equal(init.signal.aborted, true);
    const err = new Error('Aborted');
    err.name = 'AbortError';
    throw err;
  }, async () => {
    await assert.rejects(
      () => fetchAllUserRepos('tok_test', { signal: controller.signal }),
      err => err.type === 'ABORTED'
    );
  });
});

test('fetchUserContributions handles viewer/user queries and GraphQL errors', async () => {
  await withMockFetch(async (_url, init) => {
    const payload = JSON.parse(init.body);
    assert.equal(payload.variables.login, 'yusei');
    return new Response(JSON.stringify({
      data: {
        user: {
          contributionsCollection: {
            contributionCalendar: {
              totalContributions: 123,
              months: [{ name: 'Dec', year: 2026, firstDay: '2026-12-01', totalWeeks: 2 }],
              weeks: [{ contributionDays: [{ date: '2026-12-01', weekday: 2, contributionCount: 3, contributionLevel: 'FIRST_QUARTILE' }] }]
            }
          }
        }
      }
    }), { status: 200 });
  }, async () => {
    const res = await fetchUserContributions('tok_test', 'yusei');
    assert.equal(res.totalContributions, 123);
    assert.equal(res.weeks.length, 1);
  });

  await withMockFetch(async () => new Response(JSON.stringify({
    errors: [{ type: 'FORBIDDEN', message: 'Bad credentials' }]
  }), { status: 200 }), async () => {
    await assert.rejects(() => fetchUserContributions('tok_test'), err => err.type === 'FORBIDDEN');
  });
});
