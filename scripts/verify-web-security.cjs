'use strict';

const assert = require('assert/strict');
const { spawn } = require('child_process');
const fsp = require('fs/promises');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const sharp = require('sharp');
const {
  extractImageUrlsFromHtml,
  fetchValidatedRemoteResponse,
  sanitizeRemoteImageUrl,
} = require('../lib/htmlImageCollector.cjs');
const {
  fileHasPdfHeader,
  resolveWebSplitOptions,
} = require('../server.cjs');

function mockResponse(status, headers = {}) {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers(headers),
    body: { cancel: async () => {} },
  };
}

async function availablePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(error => error ? reject(error) : resolve(address.port));
    });
  });
}

function requestServer(port, { method = 'GET', pathname = '/', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      hostname: '127.0.0.1',
      port,
      path: pathname,
      method,
      headers: {
        ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {}),
        ...headers,
      },
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    request.once('error', reject);
    if (body) request.write(body);
    request.end();
  });
}

async function waitForServer(port, child, output) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode !== null) {
      throw new Error(`server exited before verification\n${output.text}`);
    }
    try {
      const response = await requestServer(port, { pathname: '/health' });
      if (response.status === 200) return;
    } catch (_) {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`server did not become ready\n${output.text}`);
}

async function verifyHtmlExtractionAndRedirects() {
  const html = `
    <img src="/shared.png" srcset="/small.png 1x, https://cdn.example/large.png 2x, /shared.png 3x">
    <picture>
      <source srcset="/picture.webp 1x, https://cdn.example/large.png 2x">
      <img src="/fallback.png">
    </picture>
    <div style="color: red; background-image: url('/inline-bg.png')"></div>
    <style>
      .hero { background-image: url("https://cdn.example/hero.jpg"), url('/inline-bg.png'); }
    </style>
  `;
  const extracted = extractImageUrlsFromHtml(html, 'https://app.example/page/index.html');
  const expected = [
    'https://app.example/shared.png',
    'https://app.example/small.png',
    'https://cdn.example/large.png',
    'https://app.example/fallback.png',
    'https://app.example/picture.webp',
    'https://app.example/inline-bg.png',
    'https://cdn.example/hero.jpg',
  ];
  assert.deepEqual(extracted, expected);
  assert.equal(new Set(extracted).size, extracted.length, 'HTML image URLs must be deduplicated');
  assert.throws(() => sanitizeRemoteImageUrl('file:///private/image.png'), /허용되지 않는 URL/);

  const lookups = [];
  const requests = [];
  const dnsLookup = async hostname => {
    lookups.push(hostname);
    return [{ address: '93.184.216.34', family: 4 }];
  };
  const fetchImpl = async url => {
    requests.push(url);
    return requests.length === 1
      ? mockResponse(302, { location: 'https://images.example/final.png' })
      : mockResponse(200, { 'content-type': 'image/png' });
  };
  const followed = await fetchValidatedRemoteResponse({
    urlObject: new URL('https://start.example/image.png'),
    dnsLookup,
    fetchImpl,
  });
  assert.equal(followed.finalUrl.toString(), 'https://images.example/final.png');
  assert.deepEqual(lookups, ['start.example', 'images.example']);
  assert.deepEqual(requests, [
    'https://start.example/image.png',
    'https://images.example/final.png',
  ]);

  const privateLookups = [];
  const privateRequests = [];
  await assert.rejects(fetchValidatedRemoteResponse({
    urlObject: new URL('https://start.example/image.png'),
    dnsLookup: async hostname => {
      privateLookups.push(hostname);
      return [{ address: hostname === 'private.example' ? '10.0.0.8' : '93.184.216.34', family: 4 }];
    },
    fetchImpl: async url => {
      privateRequests.push(url);
      return mockResponse(302, { location: 'https://private.example/secret.png' });
    },
  }), /허용되지 않는 URL/);
  assert.deepEqual(privateLookups, ['start.example', 'private.example']);
  assert.equal(privateRequests.length, 1, 'private redirect target must be blocked before fetch');

  let fileRedirectFetches = 0;
  await assert.rejects(fetchValidatedRemoteResponse({
    urlObject: new URL('https://start.example/image.png'),
    dnsLookup,
    fetchImpl: async () => {
      fileRedirectFetches += 1;
      return mockResponse(302, { location: 'file:///private/image.png' });
    },
  }), /허용되지 않는 URL/);
  assert.equal(fileRedirectFetches, 1, 'file redirect target must never be fetched');
}

async function verifyPureServerGuards(tempRoot) {
  const validPdf = path.join(tempRoot, 'valid.ai');
  const invalidAi = path.join(tempRoot, 'invalid.ai');
  await fsp.writeFile(validPdf, Buffer.from('%PDF-1.7\n% verify'));
  await fsp.writeFile(invalidAi, Buffer.from('%!PS-Adobe-3.0'));
  assert.equal(fileHasPdfHeader(validPdf), true);
  assert.equal(fileHasPdfHeader(invalidAi), false);

  const originalOptions = { strategy: 'ai-flow', maxPixels: 900 };
  const originalWarn = console.warn;
  let fallback;
  try {
    console.warn = () => {};
    fallback = await resolveWebSplitOptions(
      ['input.png'],
      originalOptions,
      async () => { throw new Error('simulated Gemini failure'); },
    );
  } finally {
    console.warn = originalWarn;
  }
  assert.equal(fallback.strategy, 'flow');
  assert.equal(fallback.aiFlowFallback?.reason, 'gemini_failed');
  assert.deepEqual(originalOptions, { strategy: 'ai-flow', maxPixels: 900 });

  const viteConfig = await fsp.readFile(path.join(__dirname, '..', 'vite.config.ts'), 'utf8');
  assert.match(viteConfig, /['"]\/video-frame-png['"]\s*:/);
}

async function verifyRunningServer(tempRoot) {
  const port = await availablePort();
  const output = { text: '' };
  const child = spawn(process.execPath, ['server.cjs'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(port),
      APP_URL: 'https://configured.example',
      WEB_ALLOWED_ORIGINS: 'https://extra.example',
      ASSISTANT_RATE_LIMIT_MAX: '2',
      ASSISTANT_RATE_LIMIT_WINDOW_MS: '60000',
      ASSISTANT_TRUST_PROXY_HOPS: '0',
      ALLOW_LOCAL_IMAGE_URLS: 'false',
      NVIDIA_NIM_API_KEY: 'not-used-by-invalid-payload-test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.stdout.on('data', chunk => { output.text += chunk.toString(); });
  child.stderr.on('data', chunk => { output.text += chunk.toString(); });

  try {
    await waitForServer(port, child, output);

    for (const pathname of ['/assistant/plan', '/assistant/turn']) {
      const forbidden = await requestServer(port, {
        method: 'OPTIONS',
        pathname,
        headers: {
          Origin: 'https://evil.example',
          'Access-Control-Request-Method': 'POST',
        },
      });
      assert.equal(forbidden.status, 403);
      assert.equal(forbidden.headers['access-control-allow-origin'], undefined);
    }

    const sameOrigin = await requestServer(port, {
      pathname: '/health',
      headers: {
        Host: 'app.example',
        Origin: 'http://app.example',
      },
    });
    assert.equal(sameOrigin.status, 200);
    assert.equal(sameOrigin.headers['access-control-allow-origin'], 'http://app.example');

    const tailscaleCrossPort = await requestServer(port, {
      pathname: '/health',
      headers: {
        Host: 'koohawn.tail8458b1.ts.net:8080',
        Origin: 'http://koohawn.tail8458b1.ts.net:3000',
      },
    });
    assert.equal(tailscaleCrossPort.status, 200);
    assert.equal(tailscaleCrossPort.headers['access-control-allow-origin'], 'http://koohawn.tail8458b1.ts.net:3000');

    const differentTailscaleHost = await requestServer(port, {
      pathname: '/health',
      headers: {
        Host: 'koohawn.tail8458b1.ts.net:8080',
        Origin: 'http://other.tail8458b1.ts.net:3000',
      },
    });
    assert.equal(differentTailscaleHost.status, 403, 'a different tailnet hostname must not be authorized by the cross-port exception');

    const localDevelopment = await requestServer(port, {
      pathname: '/health',
      headers: { Origin: 'http://localhost:3000' },
    });
    assert.equal(localDevelopment.status, 200);
    assert.equal(localDevelopment.headers['access-control-allow-origin'], 'http://localhost:3000');

    const spoofedForwardedOrigin = await requestServer(port, {
      pathname: '/health',
      headers: {
        Origin: 'https://spoofed.example',
        'X-Forwarded-Host': 'spoofed.example',
        'X-Forwarded-Proto': 'https',
      },
    });
    assert.equal(spoofedForwardedOrigin.status, 403, 'untrusted forwarded headers must not authorize CORS');

    const assistantRequest = () => requestServer(port, {
      method: 'POST',
      pathname: '/assistant/plan',
      headers: { Origin: 'http://localhost:3000', 'Content-Type': 'application/json' },
      body: '{}',
    });
    assert.equal((await assistantRequest()).status, 400);
    assert.equal((await assistantRequest()).status, 400);
    const limited = await assistantRequest();
    assert.equal(limited.status, 429);
    assert.equal(JSON.parse(limited.body).error.code, 'rate_limited');
    assert.ok(Number(limited.headers['retry-after']) >= 1);

    const invalidOutline = new FormData();
    invalidOutline.append('file', new Blob(['%!PS-Adobe-3.0\nnot a PDF-compatible AI']), 'fake.ai');
    const outlineResponse = await fetch(`http://127.0.0.1:${port}/process-outline`, {
      method: 'POST',
      headers: { Origin: 'http://localhost:3000' },
      body: invalidOutline,
    });
    assert.equal(outlineResponse.status, 400);
    assert.match((await outlineResponse.json()).error, /%PDF-/);

    const secretPng = path.join(tempRoot, 'server-secret.png');
    await sharp({ create: { width: 1, height: 1, channels: 4, background: '#ffffff' } }).png().toFile(secretPng);
    const htmlForm = new FormData();
    htmlForm.append('operation', 'html');
    htmlForm.append('options', JSON.stringify({ createCombinedImage: false }));
    htmlForm.append('htmlText', `<img src="${pathToFileURL(secretPng)}">`);
    const htmlResponse = await fetch(`http://127.0.0.1:${port}/image-process`, {
      method: 'POST',
      headers: { Origin: 'http://localhost:3000' },
      body: htmlForm,
    });
    assert.equal(htmlResponse.status, 400, 'HTTP HTML collection must not read a file: image');
  } finally {
    child.kill();
  }
}

async function main() {
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'gani-web-security-verify-'));
  try {
    await verifyHtmlExtractionAndRedirects();
    await verifyPureServerGuards(tempRoot);
    await verifyRunningServer(tempRoot);
    console.log('web security verification passed');
  } finally {
    await fsp.rm(tempRoot, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
