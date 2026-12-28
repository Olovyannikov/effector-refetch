import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, test } from 'node:test';
import next from 'next';

const app = next({ dev: false });
const server = createServer(app.getRequestHandler());
let origin;

before(async () => {
  await app.prepare();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + server.address().port;
});

after(async () => {
  server.close();
  await app.close();
});

test('each request renders its own search and returns a snapshot that can clear it', async () => {
  const [marg, ada, empty] = await Promise.all(
    ['/?q=Marg&q=Ada', '/?q=Ada', '/'].map(async (path) => (await fetch(origin + path)).text()),
  );
  assert.match(marg, /value="Marg"/);
  assert.match(marg, /Margaret Hamilton/);
  assert.doesNotMatch(marg, /Ada Lovelace/);
  assert.match(ada, /value="Ada"/);
  assert.match(ada, /Ada Lovelace/);
  assert.doesNotMatch(ada, /Margaret Hamilton/);
  // EffectorNext merges snapshots on navigation. Omitting the empty value leaves the old search visible.
  assert.ok(empty.replaceAll('\\', '').includes('"app/$search":""'));
});

test('direct loads serve a profile or HTTP 404', async () => {
  const response = await fetch(origin + '/users/1');
  assert.equal(response.status, 200);
  assert.match(await response.text(), /Ada Lovelace/);
  for (const id of ['bad', '0', '1e0', '999']) {
    assert.equal((await fetch(origin + '/users/' + id)).status, 404, id);
  }
});

test('the browser API uses the same filter as the server component', async () => {
  const response = await fetch(origin + '/api/users?q=Marg&q=Ada');
  assert.deepEqual(await response.json(), [
    { id: 3, name: 'Margaret Hamilton', email: 'margaret@apollo.nasa' },
  ]);
});
