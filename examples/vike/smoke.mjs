import assert from 'node:assert/strict';
import test from 'node:test';
import { renderPage } from 'vike/server';
import './dist/server/entry.mjs';

async function render(urlOriginal) {
  const page = await renderPage({ urlOriginal });
  return { status: page.httpResponse.statusCode, html: await page.httpResponse.getBody(), data: page.data };
}

test('simultaneous searches render isolated snapshots without server policy or unrelated parameters', async () => {
  const [first, second] = await Promise.all([render('/users?q=Marg&other=private'), render('/users?q=Ada')]);
  for (const [page, q, id, name] of [
    [first, 'Marg', 1, 'Margaret'],
    [second, 'Ada', 2, 'Ada'],
  ]) {
    assert.equal(page.status, 200);
    assert.deepEqual(page.data.values, {
      'er/users-list/$params': q,
      'er/users-list/$status': 'done',
      'er/users-list/$data': [{ id, name }],
    });
    assert.ok(page.html.includes(`<li><a href="/users/${id}">${name}</a></li>`));
  }
});

test('direct detail loads render a user or an HTTP 404', async () => {
  const user = await render('/users/2');
  assert.equal(user.status, 200);
  assert.match(user.html, /<h1>Ada<\/h1>/);
  for (const path of ['/users/42', '/users/bad', '/users/0']) {
    assert.equal((await render(path)).status, 404);
  }
});
