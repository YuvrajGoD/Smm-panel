import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveRouteChunkKey } from './routePrefetch';

test('resolveRouteChunkKey maps app routes to expected code-split chunk keys', () => {
  assert.equal(resolveRouteChunkKey('/'), null);
  assert.equal(resolveRouteChunkKey('/services?category=Instagram'), 'services');
  assert.equal(resolveRouteChunkKey('/api#endpoints'), 'api');
  assert.equal(resolveRouteChunkKey('/signup'), 'signup');
  assert.equal(resolveRouteChunkKey('/dashboard'), 'dashboard');
  assert.equal(resolveRouteChunkKey('/admin'), 'admin');
  assert.equal(resolveRouteChunkKey('/blog'), 'blog');
  assert.equal(resolveRouteChunkKey('/blog/how-to-grow-reels'), 'blog');
  assert.equal(resolveRouteChunkKey('/instagram-smm-panel'), 'platform');
  assert.equal(resolveRouteChunkKey('/youtube-views'), 'platform');
  assert.equal(resolveRouteChunkKey('/twitter-trending-services'), 'platform');
  assert.equal(resolveRouteChunkKey('/terms'), 'info');
  assert.equal(resolveRouteChunkKey('/how-it-works'), 'info');
  assert.equal(resolveRouteChunkKey('/unknown-route'), null);
});
