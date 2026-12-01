import test from 'node:test';
import assert from 'node:assert/strict';
import { buildApiUrl, buildWsUrl, resolveBackendOrigin } from './network.ts';

test('resolveBackendOrigin accepts valid http/https origins and rejects non-URL strings', () => {
  assert.equal(resolveBackendOrigin(''), '');
  assert.equal(resolveBackendOrigin('yuma5656'), '');
  assert.equal(resolveBackendOrigin('http://yuma5656'), '');
  assert.equal(resolveBackendOrigin('ftp://example.com'), '');
  assert.equal(resolveBackendOrigin('not a url'), '');
  assert.equal(
    resolveBackendOrigin('https://ais-pre-example.asia-northeast1.run.app/'),
    'https://ais-pre-example.asia-northeast1.run.app',
  );
  assert.equal(resolveBackendOrigin('http://localhost:3000/'), 'http://localhost:3000');
  assert.equal(resolveBackendOrigin('http://127.0.0.1:3000'), 'http://127.0.0.1:3000');
});

test('buildApiUrl uses relative paths when VITE_BACKEND_URL is unset or invalid and absolute when configured', () => {
  assert.equal(buildApiUrl('/api/health', ''), '/api/health');
  assert.equal(buildApiUrl('/api/health', 'yuma5656'), '/api/health');
  assert.equal(
    buildApiUrl('/api/health', 'https://ais-pre-example.asia-northeast1.run.app/'),
    'https://ais-pre-example.asia-northeast1.run.app/api/health',
  );
});

test('buildWsUrl maps https->wss and falls back to same-origin /ws when VITE_BACKEND_URL is unset or invalid', () => {
  assert.equal(
    buildWsUrl({ protocol: 'https:', host: 'napoleon-5.web.app' }, ''),
    'wss://napoleon-5.web.app/ws',
  );
  assert.equal(
    buildWsUrl({ protocol: 'https:', host: 'ais-pre-example.asia-northeast1.run.app' }, 'yuma5656'),
    'wss://ais-pre-example.asia-northeast1.run.app/ws',
  );
  assert.equal(
    buildWsUrl({ protocol: 'http:', host: 'localhost:3000' }, ''),
    'ws://localhost:3000/ws',
  );
  assert.equal(
    buildWsUrl({ protocol: 'http:', host: 'localhost:3000' }, 'yuma5656'),
    'ws://localhost:3000/ws',
  );
  assert.equal(
    buildWsUrl(
      { protocol: 'https:', host: 'napoleon-5.web.app' },
      'https://ais-pre-example.asia-northeast1.run.app/',
    ),
    'wss://ais-pre-example.asia-northeast1.run.app/ws',
  );
});
