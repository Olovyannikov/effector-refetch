import assert from 'node:assert/strict';
import test from 'node:test';
import { getEventListeners } from 'node:events';
import { createQuery, createRequestFx } from 'effector-refetch';
import server from './dist/server/server.js';
import { load } from './src/load.ts';

async function render(path) {
  const request = new Request('http://localhost' + path, { headers: { accept: 'text/html' } });
  const response = await server.fetch(request);
  return { status: response.status, html: await response.text() };
}

test('simultaneous searches render separate HTML and snapshots', async () => {
  const [marg, ada] = await Promise.all([render('/users?q=Marg'), render('/users?q=Ada')]);
  assert.equal(marg.status, 200);
  assert.match(marg.html, />Margaret<\/a>/);
  assert.doesNotMatch(marg.html, />Ada<\/a>/);
  assert.equal(ada.status, 200);
  assert.match(ada.html, />Ada<\/a>/);
  assert.doesNotMatch(ada.html, />Margaret<\/a>/);
});

test('direct loads render only the detail route and reject missing users', async () => {
  const detail = await render('/users/2');
  assert.equal(detail.status, 200);
  assert.match(detail.html, /<h1>Ada<\/h1>/);
  assert.doesNotMatch(detail.html, /<ul>/);
  for (const id of ['bad', '0', '1e0', '999']) {
    assert.equal((await render('/users/' + id)).status, 404, id);
  }
});

test(
  'a superseded loader cancels only its own request and disposes listeners',
  { timeout: 3000 },
  async () => {
    const signals = [];
    const query = createQuery({
      name: 'probe',
      effect: createRequestFx((q, { signal }) => {
        signals.push(signal);
        if (q === 'Ada') return q;
        return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
      }),
    });
    const current = new AbortController();
    const old = new AbortController();
    const pending = load(query, 'old', old.signal);
    const success = load(query, 'Ada', current.signal);
    old.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    assert.equal(signals[0].aborted, true);
    assert.equal(signals[1].aborted, false);
    assert.deepEqual((await success).values, {
      'er/probe/$params': 'Ada',
      'er/probe/$status': 'done',
      'er/probe/$data': 'Ada',
    });
    await assert.rejects(load(query, 'skipped', old.signal), { name: 'AbortError' });
    assert.equal(signals.length, 2);
    assert.equal(getEventListeners(current.signal, 'abort').length, 0);
    assert.equal(getEventListeners(old.signal, 'abort').length, 0);
  },
);
