import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  LANGUAGE_COLORS,
  getLanguageColor,
  formatProfileDisplayName,
  formatDayTooltip,
  sanitizeHttpsUrl
} from '../popup.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

test('formatProfileDisplayName avoids duplicate "login (@login)"', () => {
  assert.equal(formatProfileDisplayName(null), 'GitHub User');
  assert.equal(formatProfileDisplayName({ login: 'octocat', name: 'octocat' }), '@octocat');
  assert.equal(formatProfileDisplayName({ login: 'Yusei1708', name: 'yusei1708' }), '@Yusei1708');
  assert.equal(formatProfileDisplayName({ login: 'Yusei1708', name: 'Yūsei.' }), 'Yūsei. (@Yusei1708)');
  assert.equal(formatProfileDisplayName({ login: 'octocat' }), '@octocat');
});

test('formatDayTooltip formats zero, singular, plural, and invalid inputs', () => {
  assert.equal(formatDayTooltip(0, ''), '');
  assert.equal(formatDayTooltip(0, '2026-12-14'), 'No contributions on Dec 14, 2026');
  assert.equal(formatDayTooltip(1, '2026-12-14'), '1 contribution on Dec 14, 2026');
  assert.equal(formatDayTooltip(7, '2026-12-14'), '7 contributions on Dec 14, 2026');
  assert.equal(formatDayTooltip(-5, '2026-12-14'), 'No contributions on Dec 14, 2026');
});

test('sanitizeHttpsUrl accepts https URLs and rejects unsafe protocols', () => {
  assert.equal(sanitizeHttpsUrl('https://github.com/Yusei1708'), 'https://github.com/Yusei1708');
  assert.equal(sanitizeHttpsUrl('  https://avatars.githubusercontent.com/u/1  '), 'https://avatars.githubusercontent.com/u/1');
  assert.equal(sanitizeHttpsUrl('javascript:alert(1)'), null);
  assert.equal(sanitizeHttpsUrl('data:text/html,<script>'), null);
  assert.equal(sanitizeHttpsUrl('http://github.com/foo'), null);
  assert.equal(sanitizeHttpsUrl('not a url'), null);
  assert.equal(sanitizeHttpsUrl(null), null);
});

test('getLanguageColor returns distinct GitHub Linguist colors and neutral fallback', () => {
  assert.equal(getLanguageColor('Python'), LANGUAGE_COLORS.Python);
  assert.equal(getLanguageColor('TypeScript'), '#3178c6');
  assert.equal(getLanguageColor('Rust'), '#dea584');
  assert.equal(getLanguageColor('UnknownLang'), '#8b949e');
  assert.equal(getLanguageColor(null), '#8b949e');
});

test('DOM IDs, CSS selectors, manifest.json, and icon assets are consistent', () => {
  const html = fs.readFileSync(path.join(rootDir, 'popup.html'), 'utf8');
  const css = fs.readFileSync(path.join(rootDir, 'popup.css'), 'utf8');
  const js = fs.readFileSync(path.join(rootDir, 'popup.js'), 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'manifest.json'), 'utf8'));

  const htmlIds = new Set([...html.matchAll(/id=['"]([^'"]+)['"]/g)].map(m => m[1]));
  const jsIds = [...js.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)].map(m => m[1]);

  for (const id of jsIds) {
    assert.equal(htmlIds.has(id), true, `Missing DOM element id="${id}" in popup.html`);
  }

  for (const requiredClass of ['.btn-spinner', '.toggle-token-btn', '.filter-pill', '.sort-select', '.contrib-summary', '.repo-badges', '.repo-tag', '.repo-stat']) {
    assert.equal(css.includes(requiredClass), true, `Missing CSS rule for ${requiredClass}`);
  }

  assert.equal(manifest.manifest_version, 3);
  assert.equal(manifest.action.default_popup, 'popup.html');
  assert.ok(Array.isArray(manifest.permissions) && manifest.permissions.includes('storage'));
  assert.ok(Array.isArray(manifest.host_permissions) && manifest.host_permissions.includes('https://api.github.com/*'));

  for (const iconPath of Object.values(manifest.icons)) {
    assert.equal(fs.existsSync(path.join(rootDir, iconPath)), true, `Missing icon file ${iconPath}`);
  }
});
