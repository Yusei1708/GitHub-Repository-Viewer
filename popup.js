/**
 * popup.js - Main Controller for GitHub Repository Viewer Chrome Extension
 *
 * Implements token authentication flow, repository search & filtering/sorting,
 * contributions heatmap with clamped tooltips, AbortController + sessionVersion
 * race-condition protection, error recovery, and secure account disconnection.
 */

import { getStorage, setStorage, clearStorage, STORAGE_KEYS } from './storage.js';
import {
  fetchUserProfile,
  fetchAllUserRepos,
  fetchUserContributions,
  filterRepositories,
  sortRepositories,
  getRepoActivityTimestamp,
  sortRepositoriesByPushed,
  formatRelativeTime,
  CONTRIBUTION_LEVEL_MAP
} from './api.js';

// Standard GitHub Linguist language colors
export const LANGUAGE_COLORS = Object.freeze({
  'JavaScript': '#f1e05a',
  'TypeScript': '#3178c6',
  'Python': '#3572A5',
  'Java': '#b07219',
  'C': '#555555',
  'C++': '#f34b7d',
  'C#': '#178600',
  'Go': '#00ADD8',
  'Rust': '#dea584',
  'Ruby': '#701516',
  'PHP': '#4F5D95',
  'Swift': '#F05138',
  'Kotlin': '#A97BFF',
  'Dart': '#00B4AB',
  'Scala': '#c22d40',
  'R': '#198CE7',
  'Shell': '#89e051',
  'PowerShell': '#012456',
  'HTML': '#e34c26',
  'CSS': '#563d7c',
  'SCSS': '#c6538c',
  'Less': '#1d365d',
  'Vue': '#41b883',
  'Svelte': '#ff3e00',
  'Astro': '#ff5a03',
  'Jupyter Notebook': '#DA5B0B',
  'Dockerfile': '#384d54',
  'Makefile': '#427819',
  'Lua': '#000080',
  'Perl': '#0298c3',
  'Haskell': '#5e5086',
  'Elixir': '#6e4a7e',
  'Clojure': '#db5855',
  'Erlang': '#B83998',
  'Objective-C': '#438eff',
  'SQL': '#e38c00',
  'PLpgSQL': '#336790',
  'YAML': '#cb171e',
  'JSON': '#292929',
  'Markdown': '#083fa1',
  'TeX': '#3D6117',
  'Zig': '#ec915c',
  'Nix': '#7e7eff',
  'HCL': '#844FBA'
});

const DEFAULT_LANGUAGE_COLOR = '#8b949e';

/**
 * Returns the GitHub Linguist hex color for a programming language, or neutral fallback.
 * @param {string|null|undefined} language
 * @returns {string}
 */
export function getLanguageColor(language) {
  if (!language || typeof language !== 'string') return DEFAULT_LANGUAGE_COLOR;
  return LANGUAGE_COLORS[language] || DEFAULT_LANGUAGE_COLOR;
}

/**
 * Formats profile display name without repeating "login (@login)" when name matches login.
 * @param {{ login?: string, name?: string }|null|undefined} profile
 * @returns {string}
 */
export function formatProfileDisplayName(profile) {
  if (!profile || typeof profile !== 'object') return 'GitHub User';
  const login = typeof profile.login === 'string' ? profile.login.trim() : '';
  const name = typeof profile.name === 'string' ? profile.name.trim() : '';

  if (name && login && name.toLowerCase() !== login.toLowerCase()) {
    return `${name} (@${login})`;
  }
  if (login) return `@${login}`;
  if (name) return name;
  return 'GitHub User';
}

/**
 * Formats a calendar day tooltip string.
 * @param {number} count
 * @param {string} dateStr (YYYY-MM-DD)
 * @returns {string} e.g. "No contributions on Nov 5, 2025"
 */
export function formatDayTooltip(count, dateStr) {
  if (!dateStr || typeof dateStr !== 'string') return '';
  const safeCount = (typeof count === 'number' && Number.isFinite(count) && count >= 0) ? count : 0;
  const d = new Date(`${dateStr}T00:00:00`);
  const formattedDate = Number.isNaN(d.getTime())
    ? dateStr
    : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const countStr = safeCount === 0
    ? 'No contributions'
    : `${safeCount} ${safeCount === 1 ? 'contribution' : 'contributions'}`;
  return `${countStr} on ${formattedDate}`;
}

/**
 * Validates that an external URL uses HTTPS before opening it in a browser tab.
 * Rejects javascript:, data:, http:, and malformed URLs.
 * @param {string|null|undefined} url
 * @returns {string|null}
 */
export function sanitizeHttpsUrl(url) {
  if (!url || typeof url !== 'string') return null;
  try {
    const parsed = new URL(url.trim());
    if (parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch {
    // Ignore malformed URLs
  }
  return null;
}

// Application state
let currentToken = null;
let userProfile = null;
let cachedRepos = [];
let cachedContributions = null;
let lastSyncedAt = null;
let activeVisibility = 'all';
let activeSort = 'pushed';
let isFetching = false;
let sessionVersion = 0;
let activeAbortController = null;
let errorBannerAction = 'retry';

// DOM Elements
let setupView;
let dashboardView;
let patInput;
let toggleTokenBtn;
let tokenForm;
let saveTokenBtn;
let setupError;
let setupErrorText;
let createTokenLink;
let profileLink;
let profileAvatar;
let profileLogin;
let repoCountBadge;
let refreshBtn;
let disconnectBtn;
let searchInput;
let clearSearchBtn;
let visibilityButtons = [];
let sortSelect;
let errorBanner;
let errorMessage;
let retryBtn;
let loadingSpinner;
let emptyState;
let emptyMessage;
let repoList;
let contribSection;
let contribSummary;
let contribScrollArea;
let contribMonths;
let contribGrid;
let contribTooltip;
let contribLearnLink;

/**
 * Initializes DOM element references once DOM is loaded.
 */
function initElements() {
  setupView = document.getElementById('setup-view');
  dashboardView = document.getElementById('dashboard-view');
  patInput = document.getElementById('pat-input');
  toggleTokenBtn = document.getElementById('toggle-token-btn');
  tokenForm = document.getElementById('token-form');
  saveTokenBtn = document.getElementById('save-token-btn');
  setupError = document.getElementById('setup-error');
  setupErrorText = document.getElementById('setup-error-text');
  createTokenLink = document.getElementById('create-token-link');
  profileLink = document.getElementById('profile-link');
  profileAvatar = document.getElementById('profile-avatar');
  profileLogin = document.getElementById('profile-login');
  repoCountBadge = document.getElementById('repo-count-badge');
  refreshBtn = document.getElementById('refresh-btn');
  disconnectBtn = document.getElementById('disconnect-btn');
  searchInput = document.getElementById('search-input');
  clearSearchBtn = document.getElementById('clear-search-btn');
  visibilityButtons = Array.from(document.querySelectorAll('.filter-pill[data-visibility]'));
  sortSelect = document.getElementById('sort-select');
  errorBanner = document.getElementById('error-banner');
  errorMessage = document.getElementById('error-message');
  retryBtn = document.getElementById('retry-btn');
  loadingSpinner = document.getElementById('loading-spinner');
  emptyState = document.getElementById('empty-state');
  emptyMessage = document.getElementById('empty-message');
  repoList = document.getElementById('repo-list');
  contribSection = document.getElementById('contributions-section');
  contribSummary = document.getElementById('contrib-summary');
  contribScrollArea = document.getElementById('contrib-scroll-area');
  contribMonths = document.getElementById('contrib-months');
  contribGrid = document.getElementById('contrib-grid');
  contribTooltip = document.getElementById('contrib-tooltip');
  contribLearnLink = document.getElementById('contrib-learn-link');
}

/**
 * Safely opens an external HTTPS URL in a new browser tab.
 * @param {string} url
 */
function openExternalUrl(url) {
  const safeUrl = sanitizeHttpsUrl(url);
  if (!safeUrl) return;
  if (typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.create === 'function') {
    chrome.tabs.create({ url: safeUrl, active: true });
  } else if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(safeUrl, '_blank', 'noopener,noreferrer');
  }
}

/**
 * Shows or hides the loading spinner state.
 * @param {boolean} show
 */
function setLoadingState(show) {
  if (!loadingSpinner) return;
  if (show) {
    loadingSpinner.classList.remove('hidden');
    if (emptyState) emptyState.classList.add('hidden');
  } else {
    loadingSpinner.classList.add('hidden');
  }
}

/**
 * Updates the refresh button tooltip with last synced time if available.
 */
function updateRefreshButtonTooltip() {
  if (!refreshBtn) return;
  if (typeof lastSyncedAt === 'number' && Number.isFinite(lastSyncedAt)) {
    const timeStr = new Date(lastSyncedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    refreshBtn.title = `Reload repositories (last synced at ${timeStr})`;
  } else {
    refreshBtn.title = 'Reload repositories';
  }
}

/**
 * Resets token input visibility back to masked password state.
 */
function resetTokenVisibility() {
  if (patInput) patInput.type = 'password';
  if (toggleTokenBtn) {
    toggleTokenBtn.setAttribute('aria-pressed', 'false');
    toggleTokenBtn.setAttribute('aria-label', 'Show token');
    toggleTokenBtn.title = 'Show token';
  }
}

/**
 * Syncs filter pill active styles and sort dropdown value with state.
 */
function syncFilterControlsUI() {
  for (const btn of visibilityButtons) {
    const isActive = btn.dataset.visibility === activeVisibility;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
  }
  if (sortSelect) {
    sortSelect.value = activeSort;
  }
}

/**
 * Display the setup view for entering token.
 */
function showSetupView() {
  if (setupView) setupView.classList.remove('hidden');
  if (dashboardView) dashboardView.classList.add('hidden');
  if (patInput) patInput.value = '';
  resetTokenVisibility();
  if (contribSection) contribSection.classList.add('hidden');
  if (contribTooltip) contribTooltip.classList.add('hidden');
  setLoadingState(false);
  hideSetupError();
  hideErrorBanner();
}

/**
 * Renders the GitHub Contributions Heatmap calendar.
 * Clears and hides the section when calendarData is null or empty.
 * @param {object|null} calendarData
 */
function renderContributions(calendarData) {
  if (!contribSection || !contribGrid) return;

  if (!calendarData || !Array.isArray(calendarData.weeks) || calendarData.weeks.length === 0) {
    contribGrid.innerHTML = '';
    if (contribMonths) contribMonths.innerHTML = '';
    if (contribSummary) contribSummary.textContent = '';
    if (contribTooltip) contribTooltip.classList.add('hidden');
    contribSection.classList.add('hidden');
    return;
  }

  contribSection.classList.remove('hidden');
  contribGrid.innerHTML = '';
  if (contribMonths) contribMonths.innerHTML = '';
  if (contribTooltip) contribTooltip.classList.add('hidden');

  if (contribSummary) {
    const total = typeof calendarData.totalContributions === 'number'
      ? calendarData.totalContributions
      : 0;
    const formattedTotal = total.toLocaleString('en-US');
    contribSummary.textContent = `${formattedTotal} ${total === 1 ? 'contribution' : 'contributions'} in the last year`;
  }

  const weeks = calendarData.weeks;
  const totalWeeks = weeks.length;

  // Render months row
  if (contribMonths) {
    const colWidth = 12.5; // 10px cell + 2.5px gap
    const months = Array.isArray(calendarData.months) ? calendarData.months : [];

    for (let m = 0; m < months.length; m++) {
      const monthInfo = months[m];
      if (!monthInfo || !monthInfo.firstDay) continue;

      const startCol = weeks.findIndex(w =>
        Array.isArray(w.contributionDays) &&
        w.contributionDays.some(d => d && d.date >= monthInfo.firstDay)
      );

      if (startCol === -1) continue;

      // Check distance to next month label to prevent overlapping
      let nextCol = totalWeeks;
      if (m + 1 < months.length && months[m + 1]?.firstDay) {
        const nextStart = weeks.findIndex(w =>
          Array.isArray(w.contributionDays) &&
          w.contributionDays.some(d => d && d.date >= months[m + 1].firstDay)
        );
        if (nextStart !== -1) {
          nextCol = nextStart;
        }
      }

      if (nextCol - startCol >= 2) {
        const label = document.createElement('span');
        label.className = 'contrib-month-label';
        label.textContent = monthInfo.name || '';
        label.style.left = `${startCol * colWidth}px`;
        contribMonths.appendChild(label);
      }
    }
  }

  // Render weeks x 7 days grid
  const fragment = document.createDocumentFragment();

  for (let w = 0; w < totalWeeks; w++) {
    const week = weeks[w];
    const days = Array.isArray(week.contributionDays) ? week.contributionDays : [];

    for (let d = 0; d < 7; d++) {
      const day = days.find(item => item && item.weekday === d);
      const cell = document.createElement('div');
      cell.className = 'contrib-cell';

      if (day) {
        const levelNum = (CONTRIBUTION_LEVEL_MAP && day.contributionLevel)
          ? (CONTRIBUTION_LEVEL_MAP[day.contributionLevel] ?? 0)
          : 0;
        cell.classList.add(`level-${levelNum}`);
        cell.setAttribute('role', 'gridcell');
        cell.tabIndex = 0;
        cell.dataset.date = day.date || '';
        const count = day.contributionCount || 0;
        cell.dataset.count = String(count);
        cell.setAttribute('aria-label', formatDayTooltip(count, day.date));
      } else {
        cell.classList.add('level-0');
        cell.style.visibility = 'hidden';
        cell.setAttribute('aria-hidden', 'true');
      }

      fragment.appendChild(cell);
    }
  }

  contribGrid.appendChild(fragment);

  // Auto-scroll to the rightmost (most recent weeks)
  if (contribScrollArea) {
    requestAnimationFrame(() => {
      contribScrollArea.scrollLeft = contribScrollArea.scrollWidth;
    });
  }
}

/**
 * Displays and clamps floating tooltip within the contributions card bounds.
 * @param {HTMLElement} cell
 */
function showCellTooltip(cell) {
  if (!contribTooltip || !contribSection || !cell) return;
  const count = parseInt(cell.dataset.count || '0', 10);
  const dateStr = cell.dataset.date;
  if (!dateStr) return;

  contribTooltip.textContent = formatDayTooltip(count, dateStr);
  contribTooltip.style.visibility = 'hidden';
  contribTooltip.classList.remove('hidden');

  const cardRect = contribSection.getBoundingClientRect();
  const cellRect = cell.getBoundingClientRect();
  const tooltipWidth = contribTooltip.offsetWidth;
  const tooltipHeight = contribTooltip.offsetHeight;

  const padding = 8;
  const gap = 6;
  const cellCenterX = cellRect.left - cardRect.left + (cellRect.width / 2);
  let left = cellCenterX - (tooltipWidth / 2);
  const maxLeft = Math.max(padding, cardRect.width - tooltipWidth - padding);
  left = Math.min(Math.max(padding, left), maxLeft);

  let top = cellRect.top - cardRect.top - tooltipHeight - gap;
  if (top < 4) {
    top = cellRect.bottom - cardRect.top + gap;
  }

  contribTooltip.style.left = `${left}px`;
  contribTooltip.style.top = `${top}px`;
  contribTooltip.style.visibility = '';
}

/**
 * Hides the contribution day tooltip.
 */
function hideCellTooltip() {
  if (contribTooltip) {
    contribTooltip.classList.add('hidden');
  }
}

/**
 * Creates a small inline SVG icon for repository stats (star or fork).
 * @param {'star'|'fork'} kind
 * @returns {SVGSVGElement}
 */
function createStatIcon(kind) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('width', '12');
  svg.setAttribute('height', '12');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'currentColor');
  svg.setAttribute('aria-hidden', 'true');

  const path = document.createElementNS(ns, 'path');
  if (kind === 'star') {
    path.setAttribute('d', 'M8 .25a.75.75 0 0 1 .673.418l1.882 3.815 4.21.612a.75.75 0 0 1 .416 1.279l-3.046 2.97.719 4.192a.751.751 0 0 1-1.088.791L8 12.347l-3.766 1.98a.75.75 0 0 1-1.088-.79l.72-4.194L.818 6.374a.75.75 0 0 1 .416-1.28l4.21-.611L7.327.668A.75.75 0 0 1 8 .25Z');
  } else {
    path.setAttribute('d', 'M5 5.372v.878c0 .414.336.75.75.75h4.5a.75.75 0 0 0 .75-.75v-.878a2.25 2.25 0 1 1 1.5 0v.878a2.25 2.25 0 0 1-2.25 2.25h-1.5v2.128a2.251 2.251 0 1 1-1.5 0V8.5h-1.5A2.25 2.25 0 0 1 3.5 6.25v-.878a2.25 2.25 0 1 1 1.5 0ZM5 3.25a.75.75 0 1 0-1.5 0 .75.75 0 0 0 1.5 0Zm6.75.75a.75.75 0 1 0 0-1.5.75.75 0 0 0 0 1.5Zm-3 8.75a.75.75 0 1 0-1.5 0 .75.75 0 0 0 1.5 0Z');
  }

  svg.appendChild(path);
  return svg;
}

/**
 * Applies active search query, visibility filter, and sort order, then renders repositories.
 */
function applyFiltersAndRender() {
  const query = searchInput ? searchInput.value : '';
  if (clearSearchBtn) {
    clearSearchBtn.classList.toggle('hidden', query.length === 0);
  }

  const filtered = filterRepositories(cachedRepos, query, activeVisibility);
  const sorted = sortRepositories(filtered, activeSort);
  renderRepos(sorted);
}

/**
 * Display the dashboard view and render profile, contributions, and repositories.
 */
function showDashboardView(profile, repos, contributions = null) {
  if (setupView) setupView.classList.add('hidden');
  if (dashboardView) dashboardView.classList.remove('hidden');

  if (profile) {
    const safeAvatar = sanitizeHttpsUrl(profile.avatar_url);
    if (profileAvatar) {
      profileAvatar.src = safeAvatar || 'icons/icon48.png';
    }
    if (profileLogin) {
      profileLogin.textContent = formatProfileDisplayName(profile);
    }
    if (profileLink) {
      const safeProfileUrl = sanitizeHttpsUrl(profile.html_url)
        || (profile.login ? `https://github.com/${encodeURIComponent(profile.login)}` : 'https://github.com');
      profileLink.href = safeProfileUrl;
    }
  }

  updateRefreshButtonTooltip();
  renderContributions(contributions);
  syncFilterControlsUI();
  applyFiltersAndRender();
}

/**
 * Renders a list of repositories into the DOM.
 * @param {Array<object>} reposToRender
 */
function renderRepos(reposToRender) {
  if (!repoList) return;
  repoList.innerHTML = '';

  const total = cachedRepos.length;
  const count = reposToRender.length;
  const hasFilter = Boolean(searchInput && searchInput.value.trim()) || activeVisibility !== 'all';

  if (repoCountBadge) {
    repoCountBadge.textContent = (hasFilter || total > count)
      ? `${count} of ${total} ${total === 1 ? 'repo' : 'repos'}`
      : `${total} ${total === 1 ? 'repo' : 'repos'}`;
  }

  if (count === 0) {
    if (emptyState) {
      emptyState.classList.remove('hidden');
      if (emptyMessage) {
        emptyMessage.textContent = hasFilter
          ? 'No repositories match your current search or filter.'
          : 'No repositories found for this account.';
      }
    }
    return;
  }

  if (emptyState) {
    emptyState.classList.add('hidden');
  }

  const userLoginLower = (userProfile && typeof userProfile.login === 'string')
    ? userProfile.login.toLowerCase()
    : '';

  const fragment = document.createDocumentFragment();

  for (const repo of reposToRender) {
    const li = document.createElement('li');
    li.className = 'repo-card';

    const header = document.createElement('div');
    header.className = 'repo-card-header';

    const ownerLogin = repo?.owner?.login ? String(repo.owner.login) : '';
    const showFullName = Boolean(
      repo.full_name &&
      ownerLogin &&
      userLoginLower &&
      ownerLogin.toLowerCase() !== userLoginLower
    );
    const displayRepoName = showFullName ? repo.full_name : (repo.name || repo.full_name || 'Unnamed Repository');

    const fallbackUrl = `https://github.com/${repo.full_name || repo.name || ''}`;
    const safeRepoUrl = sanitizeHttpsUrl(repo.html_url) || sanitizeHttpsUrl(fallbackUrl) || 'https://github.com';

    const link = document.createElement('a');
    link.className = 'repo-name-link';
    link.href = safeRepoUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    link.textContent = displayRepoName;
    link.title = repo.full_name || displayRepoName;

    link.addEventListener('click', (e) => {
      e.preventDefault();
      openExternalUrl(link.href);
    });

    const badges = document.createElement('div');
    badges.className = 'repo-badges';

    if (repo.fork) {
      const forkTag = document.createElement('span');
      forkTag.className = 'repo-tag';
      forkTag.textContent = 'Fork';
      badges.appendChild(forkTag);
    }

    if (repo.archived) {
      const archivedTag = document.createElement('span');
      archivedTag.className = 'repo-tag archived';
      archivedTag.textContent = 'Archived';
      badges.appendChild(archivedTag);
    }

    const badge = document.createElement('span');
    const vis = repo.visibility === 'internal'
      ? 'internal'
      : (repo.private ? 'private' : 'public');
    badge.className = `visibility-badge ${vis}`;
    badge.textContent = vis === 'internal' ? 'Internal' : (vis === 'private' ? 'Private' : 'Public');
    badges.appendChild(badge);

    header.appendChild(link);
    header.appendChild(badges);
    li.appendChild(header);

    if (repo.description) {
      const desc = document.createElement('p');
      desc.className = 'repo-description';
      desc.textContent = repo.description;
      li.appendChild(desc);
    }

    const footer = document.createElement('div');
    footer.className = 'repo-footer';

    if (repo.language) {
      const lang = document.createElement('span');
      lang.className = 'repo-lang';
      const dot = document.createElement('span');
      dot.className = 'lang-dot';
      dot.style.backgroundColor = getLanguageColor(repo.language);
      lang.appendChild(dot);
      lang.appendChild(document.createTextNode(repo.language));
      footer.appendChild(lang);
    }

    if (typeof repo.stargazers_count === 'number' && repo.stargazers_count > 0) {
      const stars = document.createElement('span');
      stars.className = 'repo-stat';
      stars.title = `${repo.stargazers_count} stars`;
      stars.appendChild(createStatIcon('star'));
      stars.appendChild(document.createTextNode(repo.stargazers_count.toLocaleString('en-US')));
      footer.appendChild(stars);
    }

    if (typeof repo.forks_count === 'number' && repo.forks_count > 0) {
      const forks = document.createElement('span');
      forks.className = 'repo-stat';
      forks.title = `${repo.forks_count} forks`;
      forks.appendChild(createStatIcon('fork'));
      forks.appendChild(document.createTextNode(repo.forks_count.toLocaleString('en-US')));
      footer.appendChild(forks);
    }

    const updated = document.createElement('span');
    updated.className = 'repo-updated';
    const activityTimestamp = getRepoActivityTimestamp(repo);
    const activityPrefix = repo.pushed_at ? 'Pushed' : 'Updated';
    updated.textContent = `${activityPrefix} ${formatRelativeTime(activityTimestamp)}`;
    if (activityTimestamp) {
      const activityDate = new Date(activityTimestamp);
      if (!Number.isNaN(activityDate.getTime())) {
        updated.title = `${activityPrefix}: ${activityDate.toLocaleString()}`;
      }
    }
    footer.appendChild(updated);

    li.appendChild(footer);
    fragment.appendChild(li);
  }

  repoList.appendChild(fragment);
}

/**
 * Filter repositories according to active search query.
 */
function handleSearch() {
  applyFiltersAndRender();
}

/**
 * Clears the active search query and resets view.
 */
function handleClearSearch() {
  if (searchInput) {
    searchInput.value = '';
    searchInput.focus();
  }
  applyFiltersAndRender();
}

/**
 * Displays error banner with Retry or Reconnect capability.
 * @param {string} msg
 * @param {{ isAuthError?: boolean }} [options={}]
 */
function showErrorBanner(msg, options = {}) {
  if (!errorBanner) return;
  if (errorMessage) {
    errorMessage.textContent = msg || 'An unexpected error occurred.';
  }
  errorBannerAction = options?.isAuthError ? 'reconnect' : 'retry';
  if (retryBtn) {
    retryBtn.textContent = options?.isAuthError ? 'Reconnect' : 'Retry';
  }
  errorBanner.classList.remove('hidden');
}

/**
 * Hides the error banner.
 */
function hideErrorBanner() {
  errorBannerAction = 'retry';
  if (retryBtn) retryBtn.textContent = 'Retry';
  if (errorBanner) {
    errorBanner.classList.add('hidden');
  }
}

/**
 * Displays setup view error text.
 * @param {string} msg
 */
function showSetupError(msg) {
  if (!setupError) return;
  if (setupErrorText) {
    setupErrorText.textContent = msg || 'Invalid token. Please check and try again.';
  }
  setupError.classList.remove('hidden');
}

/**
 * Hides setup view error text.
 */
function hideSetupError() {
  if (setupError) {
    setupError.classList.add('hidden');
  }
}

/**
 * Handles user token submission.
 * @param {Event} e
 */
async function handleConnect(e) {
  if (e) e.preventDefault();
  if (isFetching) return;

  const rawToken = patInput ? patInput.value.trim() : '';
  if (!rawToken) {
    showSetupError('Please enter a valid Personal Access Token.');
    if (patInput) patInput.focus();
    return;
  }

  const mySession = sessionVersion;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  activeAbortController = controller;
  const signal = controller ? controller.signal : undefined;

  isFetching = true;
  hideSetupError();
  if (saveTokenBtn) {
    saveTokenBtn.disabled = true;
    const spinner = saveTokenBtn.querySelector('.btn-spinner');
    if (spinner) spinner.classList.remove('hidden');
  }

  try {
    const profile = await fetchUserProfile(rawToken, { signal });
    if (mySession !== sessionVersion) return;

    const [reposResult, contribResult] = await Promise.allSettled([
      fetchAllUserRepos(rawToken, 10, { signal }),
      fetchUserContributions(rawToken, profile.login, { signal })
    ]);
    if (mySession !== sessionVersion) return;

    if (reposResult.status === 'rejected') {
      throw reposResult.reason;
    }

    const repos = reposResult.value;
    const contributions = contribResult.status === 'fulfilled' ? contribResult.value : null;
    const syncedAt = Date.now();

    currentToken = rawToken;
    userProfile = profile;
    cachedRepos = repos;
    cachedContributions = contributions;
    lastSyncedAt = syncedAt;

    await setStorage({
      [STORAGE_KEYS.TOKEN]: rawToken,
      [STORAGE_KEYS.PROFILE]: profile,
      [STORAGE_KEYS.REPOS]: repos,
      [STORAGE_KEYS.CONTRIBUTIONS]: contributions,
      [STORAGE_KEYS.UPDATED_AT]: syncedAt
    });
    if (mySession !== sessionVersion) return;

    if (patInput) patInput.value = '';
    resetTokenVisibility();
    showDashboardView(userProfile, cachedRepos, cachedContributions);
  } catch (err) {
    if (err?.type === 'ABORTED' || mySession !== sessionVersion) return;
    showSetupError(err?.message || 'Failed to authenticate token with GitHub.');
  } finally {
    if (mySession === sessionVersion) {
      isFetching = false;
      activeAbortController = null;
      if (saveTokenBtn) {
        saveTokenBtn.disabled = false;
        const spinner = saveTokenBtn.querySelector('.btn-spinner');
        if (spinner) spinner.classList.add('hidden');
      }
    }
  }
}

/**
 * Refreshes repositories and user profile from GitHub API.
 */
async function handleRefresh() {
  if (isFetching) return;

  const mySession = sessionVersion;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  activeAbortController = controller;
  const signal = controller ? controller.signal : undefined;

  isFetching = true;
  if (refreshBtn) refreshBtn.classList.add('spinning');
  hideErrorBanner();

  const shouldShowSpinner = cachedRepos.length === 0 && !userProfile;
  if (shouldShowSpinner) {
    setLoadingState(true);
  }

  try {
    const token = currentToken || await getStorage(STORAGE_KEYS.TOKEN);
    if (mySession !== sessionVersion) return;

    if (!token) {
      showSetupView();
      return;
    }

    const profile = await fetchUserProfile(token, { signal });
    if (mySession !== sessionVersion) return;

    const [reposResult, contribResult] = await Promise.allSettled([
      fetchAllUserRepos(token, 10, { signal }),
      fetchUserContributions(token, profile.login, { signal })
    ]);
    if (mySession !== sessionVersion) return;

    userProfile = profile;
    if (contribResult.status === 'fulfilled') {
      cachedContributions = contribResult.value;
    }

    if (reposResult.status === 'rejected') {
      const repoErr = reposResult.reason;
      if (repoErr?.type === 'ABORTED') return;

      showDashboardView(userProfile, cachedRepos, cachedContributions);
      showErrorBanner(
        repoErr?.message || 'Failed to refresh repositories from GitHub.',
        { isAuthError: repoErr?.type === 'UNAUTHORIZED' }
      );

      try {
        await setStorage({
          [STORAGE_KEYS.PROFILE]: userProfile,
          [STORAGE_KEYS.CONTRIBUTIONS]: cachedContributions
        });
      } catch {
        // Best-effort partial cache update
      }
      return;
    }

    cachedRepos = reposResult.value;
    lastSyncedAt = Date.now();
    showDashboardView(userProfile, cachedRepos, cachedContributions);

    try {
      await setStorage({
        [STORAGE_KEYS.PROFILE]: userProfile,
        [STORAGE_KEYS.REPOS]: cachedRepos,
        [STORAGE_KEYS.CONTRIBUTIONS]: cachedContributions,
        [STORAGE_KEYS.UPDATED_AT]: lastSyncedAt
      });
    } catch {
      showErrorBanner('Repositories refreshed, but failed to save offline cache.');
    }
  } catch (err) {
    if (err?.type === 'ABORTED' || mySession !== sessionVersion) return;
    // Preserve cached repos display on error
    showErrorBanner(err?.message || 'Failed to refresh repositories from GitHub.', {
      isAuthError: err?.type === 'UNAUTHORIZED'
    });
  } finally {
    if (mySession === sessionVersion) {
      isFetching = false;
      activeAbortController = null;
      if (refreshBtn) refreshBtn.classList.remove('spinning');
      setLoadingState(false);
    }
  }
}

/**
 * Disconnects GitHub account, aborts pending fetches, purges all local storage & DOM, and resets UI.
 */
async function handleDisconnect() {
  sessionVersion++;
  if (activeAbortController) {
    activeAbortController.abort();
    activeAbortController = null;
  }
  isFetching = false;
  if (refreshBtn) refreshBtn.classList.remove('spinning');
  setLoadingState(false);

  try {
    await clearStorage();
  } catch {
    // Storage clear is idempotent
  }

  currentToken = null;
  userProfile = null;
  cachedRepos = [];
  cachedContributions = null;
  lastSyncedAt = null;
  activeVisibility = 'all';
  activeSort = 'pushed';

  if (repoList) repoList.innerHTML = '';
  if (contribGrid) contribGrid.innerHTML = '';
  if (contribMonths) contribMonths.innerHTML = '';
  if (contribSummary) contribSummary.textContent = '';
  if (contribSection) contribSection.classList.add('hidden');
  if (contribTooltip) contribTooltip.classList.add('hidden');
  if (profileAvatar) profileAvatar.src = 'icons/icon48.png';
  if (profileLogin) profileLogin.textContent = '';
  if (profileLink) profileLink.href = 'https://github.com';
  if (repoCountBadge) repoCountBadge.textContent = '';
  if (searchInput) searchInput.value = '';
  if (clearSearchBtn) clearSearchBtn.classList.add('hidden');
  if (emptyState) emptyState.classList.add('hidden');
  syncFilterControlsUI();
  updateRefreshButtonTooltip();
  hideErrorBanner();

  showSetupView();
}

/**
 * Main application initialization.
 */
async function init() {
  initElements();

  // Attach event listeners
  if (tokenForm) {
    tokenForm.addEventListener('submit', handleConnect);
  }

  if (toggleTokenBtn && patInput) {
    toggleTokenBtn.addEventListener('click', () => {
      const reveal = patInput.type === 'password';
      patInput.type = reveal ? 'text' : 'password';
      toggleTokenBtn.setAttribute('aria-pressed', reveal ? 'true' : 'false');
      toggleTokenBtn.setAttribute('aria-label', reveal ? 'Hide token' : 'Show token');
      toggleTokenBtn.title = reveal ? 'Hide token' : 'Show token';
    });
  }

  if (createTokenLink) {
    createTokenLink.addEventListener('click', (e) => {
      e.preventDefault();
      openExternalUrl(createTokenLink.href);
    });
  }

  if (profileLink) {
    profileLink.addEventListener('click', (e) => {
      e.preventDefault();
      openExternalUrl(profileLink.href);
    });
  }

  if (disconnectBtn) {
    disconnectBtn.addEventListener('click', handleDisconnect);
  }

  if (refreshBtn) {
    refreshBtn.addEventListener('click', handleRefresh);
  }

  if (retryBtn) {
    retryBtn.addEventListener('click', () => {
      if (errorBannerAction === 'reconnect') {
        handleDisconnect();
      } else {
        handleRefresh();
      }
    });
  }

  if (searchInput) {
    searchInput.addEventListener('input', handleSearch);
  }

  if (clearSearchBtn) {
    clearSearchBtn.addEventListener('click', handleClearSearch);
  }

  for (const btn of visibilityButtons) {
    btn.addEventListener('click', () => {
      const vis = btn.dataset.visibility;
      if (vis === 'all' || vis === 'public' || vis === 'private') {
        activeVisibility = vis;
        syncFilterControlsUI();
        applyFiltersAndRender();
      }
    });
  }

  if (sortSelect) {
    sortSelect.addEventListener('change', () => {
      activeSort = sortSelect.value || 'pushed';
      applyFiltersAndRender();
    });
  }

  if (contribGrid) {
    contribGrid.addEventListener('mouseover', (e) => {
      const cell = e.target.closest('.contrib-cell[data-date]');
      if (cell) showCellTooltip(cell);
    });

    contribGrid.addEventListener('mouseout', (e) => {
      const cell = e.target.closest('.contrib-cell[data-date]');
      if (cell && (!e.relatedTarget || !cell.contains(e.relatedTarget))) {
        hideCellTooltip();
      }
    });

    contribGrid.addEventListener('focusin', (e) => {
      const cell = e.target.closest('.contrib-cell[data-date]');
      if (cell) showCellTooltip(cell);
    });

    contribGrid.addEventListener('focusout', (e) => {
      const cell = e.target.closest('.contrib-cell[data-date]');
      if (cell && (!e.relatedTarget || !cell.contains(e.relatedTarget))) {
        hideCellTooltip();
      }
    });
  }

  if (contribScrollArea) {
    contribScrollArea.addEventListener('scroll', hideCellTooltip, { passive: true });
  }

  if (contribLearnLink) {
    contribLearnLink.addEventListener('click', (e) => {
      e.preventDefault();
      openExternalUrl(contribLearnLink.href);
    });
  }

  // Load existing credentials and cached data
  try {
    const token = await getStorage(STORAGE_KEYS.TOKEN);
    if (token) {
      currentToken = token;
      userProfile = await getStorage(STORAGE_KEYS.PROFILE);
      cachedRepos = sortRepositoriesByPushed((await getStorage(STORAGE_KEYS.REPOS)) || []);
      cachedContributions = (await getStorage(STORAGE_KEYS.CONTRIBUTIONS)) || null;
      lastSyncedAt = (await getStorage(STORAGE_KEYS.UPDATED_AT)) || null;

      showDashboardView(userProfile, cachedRepos, cachedContributions);

      // Silently refresh in background to keep data fresh
      handleRefresh().catch(() => {});
    } else {
      showSetupView();
    }
  } catch {
    showSetupView();
  }
}

// Start application only in browser DOM environment
if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
}
