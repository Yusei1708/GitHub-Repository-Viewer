import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STORAGE_KEYS,
  isExtensionEnvironment,
  getStorage,
  setStorage,
  removeStorage,
  clearStorage,
  getMockStorage,
  resetMockStorage
} from '../storage.js';

test('in-memory storage supports get, set, remove, clear, undefined parity, and deep-clone isolation', async () => {
  resetMockStorage();
  assert.equal(isExtensionEnvironment(), false);

  await setStorage({
    [STORAGE_KEYS.TOKEN]: 'pat_123',
    [STORAGE_KEYS.PROFILE]: { login: 'octocat', nested: { a: 1 } },
    ignoredKey: undefined
  });

  const all = await getStorage();
  assert.equal(Object.prototype.hasOwnProperty.call(all, 'ignoredKey'), false);
  assert.equal(await getStorage(STORAGE_KEYS.TOKEN), 'pat_123');

  const profile = await getStorage(STORAGE_KEYS.PROFILE);
  profile.nested.a = 999;
  const freshProfile = await getStorage(STORAGE_KEYS.PROFILE);
  assert.equal(freshProfile.nested.a, 1);

  const subset = await getStorage([STORAGE_KEYS.TOKEN, 'missing']);
  assert.deepEqual(subset, { [STORAGE_KEYS.TOKEN]: 'pat_123' });

  const withDefaults = await getStorage({ [STORAGE_KEYS.TOKEN]: 'fallback', missing: 42 });
  assert.deepEqual(withDefaults, { [STORAGE_KEYS.TOKEN]: 'pat_123', missing: 42 });

  await setStorage('single_key', 'val');
  assert.equal(await getStorage('single_key'), 'val');

  await removeStorage('single_key');
  assert.equal(await getStorage('single_key'), undefined);

  await clearStorage();
  assert.deepEqual(getMockStorage(), {});
});

test('setStorage validates arguments', async () => {
  await assert.rejects(() => setStorage(null), TypeError);
  await assert.rejects(() => setStorage(['a', 'b']), TypeError);
});

test('chrome.storage.local adapter handles callbacks and runtime.lastError without leaking token', async () => {
  const originalChrome = globalThis.chrome;
  const store = {};
  let nextError = null;

  globalThis.chrome = {
    runtime: {
      get lastError() {
        return nextError;
      }
    },
    storage: {
      local: {
        get(query, cb) {
          if (typeof query === 'string') {
            cb({ [query]: store[query] });
          } else if (Array.isArray(query)) {
            const out = {};
            for (const k of query) {
              if (k in store) out[k] = store[k];
            }
            cb(out);
          } else {
            cb({ ...store });
          }
        },
        set(items, cb) {
          if (!nextError) {
            Object.assign(store, items);
          }
          cb();
        },
        remove(keys, cb) {
          for (const k of keys) delete store[k];
          cb();
        },
        clear(cb) {
          for (const k of Object.keys(store)) delete store[k];
          cb();
        }
      }
    }
  };

  try {
    assert.equal(isExtensionEnvironment(), true);
    await setStorage({ [STORAGE_KEYS.TOKEN]: 'secret_pat_value' });
    assert.equal(await getStorage(STORAGE_KEYS.TOKEN), 'secret_pat_value');

    nextError = { message: 'QUOTA_BYTES quota exceeded' };
    await assert.rejects(
      () => setStorage({ [STORAGE_KEYS.TOKEN]: 'secret_pat_value' }),
      err => {
        assert.match(err.message, /QUOTA_BYTES/);
        assert.equal(err.message.includes('secret_pat_value'), false);
        return true;
      }
    );
    nextError = null;

    await removeStorage(STORAGE_KEYS.TOKEN);
    assert.equal(await getStorage(STORAGE_KEYS.TOKEN), undefined);

    await setStorage({ a: 1, b: 2 });
    await clearStorage();
    assert.deepEqual(await getStorage(), {});
  } finally {
    globalThis.chrome = originalChrome;
  }
});
