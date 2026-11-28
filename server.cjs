const express = require('express');
const cors = require('cors');
const multer = require('multer');
const { Worker } = require('worker_threads');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const JSZip = require('jszip');
const sharp = require('sharp');
const { probeVideo } = require('./lib/videoProbe.cjs');
const { VIDEO_GIF_LIMITS, validateVideoGifPayload } = require('./lib/videoGifPayload.cjs');
const { runVideoGifWorker } = require('./lib/videoGifWorkerClient.cjs');
const { createVideoFramePng } = require('./lib/videoFramePng.cjs');
const { readGifMetadata } = require('./lib/gifMetadata.cjs');
const {
  NimWorkPlannerError,
  requestNimAssistantTurn,
  requestNimWorkPlan,
} = require('./lib/nimWorkPlanner.cjs');
const { publicAiReviewError, toAiReviewError } = require('./lib/aiReview/errors.cjs');
const { HARD_MAX_PAYLOAD_BYTES, runAiReview } = require('./lib/aiReview/reviewService.cjs');
const { runDocumentReview } = require('./lib/aiReview/documentReviewService.cjs');
const { readPreflightBridgeJob } = require('./lib/aiReview/bridge/preflightBridgeJobStore.cjs');
const { runComparisonDocumentReview } = require('./lib/aiReview/comparisonDocumentReviewService.cjs');
const { readComparisonDocumentBridgeJob } = require('./lib/aiReview/bridge/comparisonDocumentBridgeJobStore.cjs');
const { runReferenceOrganizer } = require('./lib/aiReview/referenceOrganizerService.cjs');
const { readReferenceOrganizerBridgeJob } = require('./lib/aiReview/bridge/referenceOrganizerBridgeJobStore.cjs');
const { runPreflightOcrWorker } = require('./lib/preflightOcrWorkerClient.cjs');

function loadLocalEnvFile() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;

  const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const match = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/);
    if (!match) continue;
    const key = match[1];
    let value = match[2].trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!process.env[key]) process.env[key] = value;
  }
}

loadLocalEnvFile();

const app = express();
const PORT = process.env.PORT || 8080;

const DEFAULT_ASSISTANT_RATE_LIMIT_MAX = 30;
const DEFAULT_ASSISTANT_RATE_LIMIT_WINDOW_MS = 60 * 1000;
const ASSISTANT_RATE_LIMIT_MAX_KEYS = 10_000;

function boundedInteger(value, fallback, minimum, maximum) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= minimum && parsed <= maximum ? parsed : fallback;
}

function normalizeHttpOrigin(value) {
  try {
    const parsed = new URL(String(value || '').trim());
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) return '';
    return parsed.origin;
  } catch (_) {
    return '';
  }
}

function firstForwardedValue(value) {
  return String(value || '').split(',')[0].trim();
}

function normalizeWebHostname(hostname) {
  return String(hostname || '')
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '');
}

function isLoopbackWebHostname(hostname) {
  const normalized = normalizeWebHostname(hostname);
  return normalized === 'localhost'
    || normalized.endsWith('.localhost')
    || normalized === '127.0.0.1'
    || normalized === '::1';
}

function isTailscaleWebHostname(hostname) {
  const normalized = normalizeWebHostname(hostname);
  if (normalized.endsWith('.ts.net') || normalized.startsWith('fd7a:115c:a1e0:')) return true;
  const parts = normalized.split('.');
  if (parts.length !== 4) return false;
  const octets = parts.map(part => Number(part));
  if (octets.some((octet, index) => !Number.isInteger(octet)
    || octet < 0 || octet > 255 || String(octet) !== parts[index])) return false;
  return octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127;
}

function requestTargetHostname(req) {
  try {
    const host = firstForwardedValue(req.get('host'));
    return normalizeWebHostname(new URL(`http://${host}`).hostname);
  } catch (_) {
    return '';
  }
}

function requestTargetIsLoopback(req) {
  try {
    const host = firstForwardedValue(req.get('host'));
    return isLoopbackWebHostname(new URL(`http://${host}`).hostname);
  } catch (_) {
    return false;
  }
}

const configuredWebOrigins = new Set(
  [
    process.env.APP_URL,
    ...String(process.env.WEB_ALLOWED_ORIGINS || '').split(','),
  ]
    .map(normalizeHttpOrigin)
    .filter(Boolean),
);
const trustWebProxyHeaders = process.env.WEB_TRUST_PROXY === 'true'
  || Boolean(process.env.K_SERVICE || process.env.RENDER);

function requestOriginCandidates(req) {
  const hosts = new Set([
    firstForwardedValue(req.get('host')),
    ...(trustWebProxyHeaders ? [firstForwardedValue(req.get('x-forwarded-host'))] : []),
  ].filter(Boolean));
  const protocols = new Set([
    req.socket?.encrypted ? 'https' : 'http',
    ...(trustWebProxyHeaders
      ? [firstForwardedValue(req.get('x-forwarded-proto')).toLowerCase()]
      : []),
  ].filter(protocol => protocol === 'http' || protocol === 'https'));
  const candidates = new Set();

  for (const host of hosts) {
    for (const protocol of protocols) {
      const candidate = normalizeHttpOrigin(`${protocol}://${host}`);
      if (candidate) candidates.add(candidate);
    }
  }
  return candidates;
}

function isRequestOriginAllowed(req, origin = req.get('origin')) {
  if (!origin) return true;
  const normalized = normalizeHttpOrigin(origin);
  if (!normalized) return false;
  if (configuredWebOrigins.has(normalized)) return true;
  if (requestOriginCandidates(req).has(normalized)) return true;

  const originHostname = normalizeWebHostname(new URL(normalized).hostname);
  const targetHostname = requestTargetHostname(req);
  if (isTailscaleWebHostname(originHostname)
    && targetHostname === originHostname) {
    return true;
  }
  return isLoopbackWebHostname(originHostname)
    && requestTargetIsLoopback(req)
    && isLocalRequest(req);
}

function rejectForbiddenOrigin(res) {
  res.set('Cache-Control', 'no-store');
  return res.status(403).json({
    error: { code: 'origin_forbidden', message: 'Request origin is not allowed.' },
  });
}

function webCorsMiddleware(req, res, next) {
  const origin = req.get('origin');
  if (origin && !isRequestOriginAllowed(req, origin)) {
    return rejectForbiddenOrigin(res);
  }

  return cors({
    origin: origin || false,
    credentials: false,
    maxAge: 600,
    exposedHeaders: [
      'X-File-Name',
      'X-Gif-Width',
      'X-Gif-Frames',
      'X-Gif-Duration-Ms',
      'X-Video-Frame-Width',
      'X-Video-Frame-Height',
      'X-Video-Gif-Frames',
      'X-Video-Gif-Duration-Ms',
      'X-Video-Gif-Width',
      'X-Video-Gif-Height',
      'Content-Length',
    ],
  })(req, res, next);
}

const assistantRateLimitMax = boundedInteger(
  process.env.ASSISTANT_RATE_LIMIT_MAX,
  DEFAULT_ASSISTANT_RATE_LIMIT_MAX,
  1,
  1000,
);
const assistantRateLimitWindowMs = boundedInteger(
  process.env.ASSISTANT_RATE_LIMIT_WINDOW_MS,
  DEFAULT_ASSISTANT_RATE_LIMIT_WINDOW_MS,
  1000,
  60 * 60 * 1000,
);
const assistantTrustProxyHops = boundedInteger(
  process.env.ASSISTANT_TRUST_PROXY_HOPS,
  process.env.K_SERVICE || process.env.RENDER ? 1 : 0,
  0,
  10,
);
const assistantRateLimits = new Map();

function normalizeClientIp(value) {
  const normalized = String(value || 'unknown').trim().replace(/^\[|\]$/g, '');
  return normalized.startsWith('::ffff:') ? normalized.slice(7) : normalized;
}

function assistantClientIp(req) {
  if (assistantTrustProxyHops > 0) {
    const forwarded = String(req.get('x-forwarded-for') || '')
      .split(',')
      .map(value => normalizeClientIp(value))
      .filter(Boolean);
    const trustedIndex = forwarded.length - assistantTrustProxyHops;
    if (trustedIndex >= 0) return forwarded[trustedIndex];
  }
  return normalizeClientIp(req.socket?.remoteAddress || req.ip);
}

function cleanupAssistantRateLimits(now = Date.now()) {
  for (const [key, entry] of assistantRateLimits.entries()) {
    if (entry.resetAt <= now) assistantRateLimits.delete(key);
  }
}

function assistantRequestGuard(req, res, next) {
  if (req.method !== 'POST') return next();
  if (!isRequestOriginAllowed(req)) return rejectForbiddenOrigin(res);

  const now = Date.now();
  const key = assistantClientIp(req);
  let entry = assistantRateLimits.get(key);
  if (!entry || entry.resetAt <= now) {
    cleanupAssistantRateLimits(now);
    if (!assistantRateLimits.has(key) && assistantRateLimits.size >= ASSISTANT_RATE_LIMIT_MAX_KEYS) {
      assistantRateLimits.delete(assistantRateLimits.keys().next().value);
    }
    entry = { count: 0, resetAt: now + assistantRateLimitWindowMs };
    assistantRateLimits.set(key, entry);
  }

  const remaining = Math.max(0, assistantRateLimitMax - entry.count - 1);
  res.set({
    'Cache-Control': 'no-store',
    'X-RateLimit-Limit': String(assistantRateLimitMax),
    'X-RateLimit-Remaining': String(remaining),
    'X-RateLimit-Reset': String(Math.ceil(entry.resetAt / 1000)),
  });
  if (entry.count >= assistantRateLimitMax) {
    res.set('Retry-After', String(Math.max(1, Math.ceil((entry.resetAt - now) / 1000))));
    return res.status(429).json({
      error: { code: 'rate_limited', message: 'Too many assistant requests. Please try again shortly.' },
    });
  }

  entry.count += 1;
  return next();
}

app.use(webCorsMiddleware);
const aiReviewRoutes = ['/ai-review/comparison', '/ai-review/comparison-package', '/ai-review/preflight', '/ai-review/preflight-package', '/ai-review/reference-organize'];
app.use(['/assistant/plan', '/assistant/turn', ...aiReviewRoutes], assistantRequestGuard);
const aiReviewJsonParser = express.json({ limit: HARD_MAX_PAYLOAD_BYTES });
app.use(aiReviewRoutes, (req, res, next) => {
  aiReviewJsonParser(req, res, error => {
    if (!error) return next();
    console.warn(`[AI Review] JSON rejected: type=${String(error?.type || 'unknown')} status=${String(error?.status || 'unknown')} length=${String(req.headers['content-length'] || 'unknown')}`);
    const safeError = error?.type === 'entity.too.large'
      ? toAiReviewError({ code: 'ai_review.payload_too_large' })
      : toAiReviewError({ code: 'ai_review.invalid_input' });
    return res.status(safeError.statusCode).json({ error: publicAiReviewError(safeError) });
  });
});
app.use(express.json());

// In-memory task queue to bypass Render's 30-second timeout
const tasks = new Map();

const VIDEO_GIF_JOB_ID_PATTERN = /^[A-Za-z0-9_-]{16,80}$/;
const VIDEO_GIF_PROGRESS_TTL_MS = 60 * 1000;
const VIDEO_GIF_ACTIVE_TTL_MS = 30 * 60 * 1000;
const VIDEO_GIF_MAX_JOBS = 200;
const videoGifProgressJobs = new Map();

function cleanupVideoGifProgressJobs(now = Date.now()) {
  for (const [jobId, job] of videoGifProgressJobs.entries()) {
    const terminal = ['completed', 'error', 'canceled'].includes(job.status);
    const ttl = terminal ? VIDEO_GIF_PROGRESS_TTL_MS : VIDEO_GIF_ACTIVE_TTL_MS;
    if (now - job.updatedAt > ttl) videoGifProgressJobs.delete(jobId);
  }
}

function createVideoGifProgressJob(jobId) {
  cleanupVideoGifProgressJobs();
  if (!VIDEO_GIF_JOB_ID_PATTERN.test(jobId || '')) {
    throw Object.assign(new Error('jobId는 16~80자의 안전한 영문자, 숫자, _ 또는 - 조합이어야 합니다.'), { statusCode: 400 });
  }
  if (videoGifProgressJobs.has(jobId)) {
    throw Object.assign(new Error('이미 사용 중인 영상 GIF jobId입니다.'), { statusCode: 409 });
  }
  if (videoGifProgressJobs.size >= VIDEO_GIF_MAX_JOBS) {
    throw Object.assign(new Error('영상 GIF 작업이 많습니다. 잠시 후 다시 시도해 주세요.'), { statusCode: 503 });
  }
  const job = { jobId, status: 'queued', phase: 'queued', progress: 0, encodedMs: 0, updatedAt: Date.now() };
  videoGifProgressJobs.set(jobId, job);
  return job;
}

function updateVideoGifProgressJob(jobId, patch) {
  const job = videoGifProgressJobs.get(jobId);
  if (!job) return;
  const progress = Number(patch.progress);
  const encodedMs = Number(patch.encodedMs);
  Object.assign(job, {
    status: typeof patch.status === 'string' ? patch.status : job.status,
    phase: typeof patch.phase === 'string' ? patch.phase : job.phase,
    progress: Number.isFinite(progress) ? Math.max(0, Math.min(1, progress)) : job.progress,
    encodedMs: Number.isFinite(encodedMs) ? Math.max(0, Math.round(encodedMs)) : job.encodedMs,
    updatedAt: Date.now(),
  });
}

const videoGifProgressCleanupTimer = setInterval(cleanupVideoGifProgressJobs, 30 * 1000);
videoGifProgressCleanupTimer.unref?.();

// Periodic cleanup of expired tasks (older than 10 minutes)
const taskCleanupTimer = setInterval(() => {
  const now = Date.now();
  for (const [taskId, task] of tasks.entries()) {
    if (now - task.createdAt > 10 * 60 * 1000) {
      tasks.delete(taskId);
    }
  }
}, 60 * 1000);
taskCleanupTimer.unref?.();

const assistantRateLimitCleanupTimer = setInterval(
  cleanupAssistantRateLimits,
  assistantRateLimitWindowMs,
);
assistantRateLimitCleanupTimer.unref?.();

// Configure Multer for secure temporary file uploads
const upload = multer({ dest: os.tmpdir() });

// Resolve Ghostscript and MuPDF path dynamically (embedded vs system-wide for Docker/Linux)
const isWindows = process.platform === 'win32';
const localGsPath = path.join(__dirname, 'bin', 'gs', 'bin', 'gswin64c.exe');
const localGsLibPath = path.join(__dirname, 'bin', 'gs', 'lib');

const gsPath = fs.existsSync(localGsPath) ? localGsPath : 'gs';
const gsLibPath = fs.existsSync(localGsLibPath) ? localGsLibPath : '';

console.log(`[API Server] Using Ghostscript path: ${gsPath}`);
if (gsLibPath) {
  console.log(`[API Server] Using Ghostscript library path: ${gsLibPath}`);
}

// Ensure temp upload directory exists
const tempDir = path.join(__dirname, 'temp_uploads');
if (!fs.existsSync(tempDir)) {
  fs.mkdirSync(tempDir);
}
const localUpload = multer({ dest: tempDir });
const preflightPackageUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    files: 34,
    fileSize: 42 * 1024 * 1024,
    fields: 4,
    fieldSize: 4 * 1024 * 1024,
  },
}).fields([
  { name: 'reviewPdf', maxCount: 1 },
  { name: 'textEvidence', maxCount: 1 },
  { name: 'pageImages', maxCount: 32 },
]);
const comparisonPackageUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    files: 179,
    fileSize: 42 * 1024 * 1024,
    fields: 6,
    fieldSize: 4 * 1024 * 1024,
  },
}).fields([
  { name: 'evidence', maxCount: 1 },
  { name: 'beforePageImages', maxCount: 64 },
  { name: 'afterPageImages', maxCount: 64 },
  { name: 'detailImages', maxCount: 48 },
]);
const preflightOcrUpload = multer({
  dest: tempDir,
  limits: { files: 1, fileSize: 50 * 1024 * 1024, fields: 3, fieldSize: 64 * 1024 },
  fileFilter: (_req, file, callback) => {
    const originalName = Buffer.from(file.originalname, 'latin1').toString('utf8');
    callback(null, file.mimetype === 'application/pdf' || /\.pdf$/i.test(originalName));
  },
}).single('file');
const MAX_PREFLIGHT_OCR_JOBS = 2;
let activePreflightOcrJobs = 0;
const imageUpload = multer({
  dest: tempDir,
  limits: {
    files: 100,
    fileSize: 50 * 1024 * 1024,
  },
  fileFilter: (req, file, cb) => {
    const originalName = Buffer.from(file.originalname, 'latin1').toString('utf8');
    const ext = path.extname(originalName).replace('.', '').toLowerCase();
    if (file.fieldname === 'htmlFile' && ['html', 'htm'].includes(ext)) {
      cb(null, true);
      return;
    }
    if (file.fieldname === 'files' && ['png', 'jpg', 'jpeg', 'webp'].includes(ext)) {
      cb(null, true);
      return;
    }
    cb(new Error('지원하지 않는 파일 형식입니다.'));
  },
});

function removeVideoTempDir(req) {
  if (!req.videoTempDir) return;
  try { fs.rmSync(req.videoTempDir, { recursive: true, force: true }); } catch (_) {}
  req.videoTempDir = null;
}

const videoUpload = multer({
  storage: multer.diskStorage({
    destination(req, _file, callback) {
      try {
        if (!req.videoTempDir) req.videoTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'video-gif-upload-'));
        callback(null, req.videoTempDir);
      } catch (error) {
        callback(error);
      }
    },
    filename(_req, _file, callback) {
      callback(null, `input-${crypto.randomUUID()}.video`);
    },
  }),
  limits: {
    fileSize: VIDEO_GIF_LIMITS.maxInputBytes,
    files: 1,
    fields: 3,
    fieldSize: 128 * 1024,
  },
}).single('video');

function videoUploadMiddleware(req, res, next) {
  const contentLength = Number(req.headers['content-length'] || 0);
  if (Number.isFinite(contentLength) && contentLength > VIDEO_GIF_LIMITS.maxInputBytes + (1024 * 1024)) {
    return res.status(413).json({ success: false, error: '영상 업로드는 500MB 이하여야 합니다.' });
  }
  videoUpload(req, res, error => {
    if (!error) return next();
    removeVideoTempDir(req);
    const isLimit = error instanceof multer.MulterError;
    return res.status(isLimit ? 413 : 400).json({
      success: false,
      error: isLimit ? '영상 업로드 제한을 초과했습니다.' : '영상 업로드를 처리할 수 없습니다.',
    });
  });
}

// Serve static assets from Vite's build directory (dist)
app.use(express.static(path.join(__dirname, 'dist')));

// Route 0: Serve React Web App at Root
app.get('/', (req, res) => {
  const indexPath = path.join(__dirname, 'dist', 'index.html');
  if (fs.existsSync(indexPath)) {
    res.sendFile(indexPath);
  } else {
    res.send(`
      <div style="font-family: sans-serif; text-align: center; margin-top: 100px;">
        <h2>PDF & AI Toolkit API Service Running</h2>
        <p>Frontend static files (dist/) not built yet. Please build with <b>npm run build</b>.</p>
        <span style="background: #e6fffa; color: #00875a; padding: 4px 12px; border-radius: 99px;">Active</span>
      </div>
    `);
  }
});

// Route 1: Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', platform: process.platform, arch: process.arch });
});

app.post('/assistant/plan', async (req, res) => {
  try {
    const plan = await requestNimWorkPlan(req.body);
    res.set('Cache-Control', 'no-store');
    return res.json(plan);
  } catch (error) {
    const safeError = error instanceof NimWorkPlannerError
      ? error
      : { code: 'planner_error', message: 'AI planner could not process the request.', statusCode: 500 };
    return res.status(safeError.statusCode).json({
      error: { code: safeError.code, message: safeError.message },
    });
  }
});

app.post('/assistant/turn', async (req, res) => {
  try {
    const turn = await requestNimAssistantTurn(req.body);
    res.set('Cache-Control', 'no-store');
    return res.json(turn);
  } catch (error) {
    const safeError = error instanceof NimWorkPlannerError
      ? error
      : { code: 'planner_error', message: 'AI assistant could not process the request.', statusCode: 500 };
    return res.status(safeError.statusCode).json({
      error: { code: safeError.code, message: safeError.message },
    });
  }
});

async function handleAiReviewRequest(kind, req, res) {
  try {
    const result = await runAiReview(kind, req.body);
    res.set('Cache-Control', 'no-store');
    return res.json(result);
  } catch (error) {
    const safeError = toAiReviewError(error);
    console.warn(`[AI Review] ${kind} rejected: ${safeError.code} (${error instanceof Error ? error.message : 'unknown'})`);
    res.set('Cache-Control', 'no-store');
    return res.status(safeError.statusCode).json({ error: publicAiReviewError(safeError) });
  }
}

app.post('/ai-review/comparison', (req, res) => handleAiReviewRequest('comparison', req, res));
app.post('/ai-review/preflight', (req, res) => handleAiReviewRequest('preflight', req, res));

function comparisonPackageUploadMiddleware(req, res, next) {
  comparisonPackageUpload(req, res, error => {
    if (!error) return next();
    const safeError = toAiReviewError({
      code: error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE'
        ? 'ai_review.payload_too_large'
        : 'ai_review.invalid_input',
    });
    return res.status(safeError.statusCode).json({ error: publicAiReviewError(safeError) });
  });
}

app.post('/ai-review/comparison-package', comparisonPackageUploadMiddleware, async (req, res) => {
  try {
    const files = req.files || {};
    const request = JSON.parse(String(req.body?.request || ''));
    const manifest = JSON.parse(String(req.body?.manifest || ''));
    const result = await runComparisonDocumentReview({
      provider: String(req.body?.provider || 'configured'),
      model: String(req.body?.model || ''),
      reasoningEffort: String(req.body?.reasoningEffort || ''),
      request,
      manifest,
      evidence: files.evidence?.[0]?.buffer,
      beforePageImages: (files.beforePageImages || []).map(file => ({
        name: file.originalname,
        mimeType: file.mimetype,
        buffer: file.buffer,
      })),
      afterPageImages: (files.afterPageImages || []).map(file => ({
        name: file.originalname,
        mimeType: file.mimetype,
        buffer: file.buffer,
      })),
      detailImages: (files.detailImages || []).map(file => ({
        name: file.originalname,
        mimeType: file.mimetype,
        buffer: file.buffer,
      })),
    });
    res.set('Cache-Control', 'no-store');
    return res.status(result.status === 'queued' ? 202 : 200).json(result);
  } catch (error) {
    const safeError = toAiReviewError(error);
    console.warn(`[AI Review] comparison package rejected: ${safeError.code} (${error instanceof Error ? error.message : 'unknown'})`);
    res.set('Cache-Control', 'no-store');
    return res.status(safeError.statusCode).json({ error: publicAiReviewError(safeError) });
  }
});

app.get('/ai-review/comparison-package/:jobId', async (req, res) => {
  try {
    const result = await readComparisonDocumentBridgeJob(req.params.jobId);
    res.set('Cache-Control', 'no-store');
    return res.json(result);
  } catch (error) {
    const safeError = toAiReviewError(error);
    res.set('Cache-Control', 'no-store');
    return res.status(safeError.statusCode).json({ error: publicAiReviewError(safeError) });
  }
});

function preflightPackageUploadMiddleware(req, res, next) {
  preflightPackageUpload(req, res, error => {
    if (!error) return next();
    const safeError = toAiReviewError({
      code: error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE'
        ? 'ai_review.payload_too_large'
        : 'ai_review.invalid_input',
    });
    return res.status(safeError.statusCode).json({ error: publicAiReviewError(safeError) });
  });
}

app.post('/ai-review/preflight-package', preflightPackageUploadMiddleware, async (req, res) => {
  try {
    const files = req.files || {};
    const reviewPdf = files.reviewPdf?.[0]?.buffer;
    const textEvidence = files.textEvidence?.[0]?.buffer;
    const request = JSON.parse(String(req.body?.request || ''));
    const manifest = JSON.parse(String(req.body?.manifest || ''));
    const result = await runDocumentReview({
      provider: String(req.body?.provider || 'configured'),
      request,
      manifest,
      reviewPdf,
      textEvidence,
      pageImages: (files.pageImages || []).map(file => ({
        name: file.originalname,
        mimeType: file.mimetype,
        buffer: file.buffer,
      })),
    });
    res.set('Cache-Control', 'no-store');
    return res.status(result.status === 'queued' ? 202 : 200).json(result);
  } catch (error) {
    const safeError = toAiReviewError(error);
    console.warn(`[AI Review] preflight package rejected: ${safeError.code} (${error instanceof Error ? error.message : 'unknown'})`);
    res.set('Cache-Control', 'no-store');
    return res.status(safeError.statusCode).json({ error: publicAiReviewError(safeError) });
  }
});

app.get('/ai-review/preflight-package/:jobId', async (req, res) => {
  try {
    const result = await readPreflightBridgeJob(req.params.jobId);
    res.set('Cache-Control', 'no-store');
    return res.json(result);
  } catch (error) {
    const safeError = toAiReviewError(error);
    res.set('Cache-Control', 'no-store');
    return res.status(safeError.statusCode).json({ error: publicAiReviewError(safeError) });
  }
});

app.post('/ai-review/reference-organize', async (req, res) => {
  try {
    const result = await runReferenceOrganizer({
      schemaVersion: req.body?.schemaVersion,
      provider: String(req.body?.provider || 'configured'),
      candidates: req.body?.candidates,
    });
    res.set('Cache-Control', 'no-store');
    return res.status(result.status === 'queued' ? 202 : 200).json(result);
  } catch (error) {
    const safeError = toAiReviewError(error);
    res.set('Cache-Control', 'no-store');
    return res.status(safeError.statusCode).json({ error: publicAiReviewError(safeError) });
  }
});

app.get('/ai-review/reference-organize/:jobId', async (req, res) => {
  try {
    const result = await readReferenceOrganizerBridgeJob(req.params.jobId);
    res.set('Cache-Control', 'no-store');
    return res.json(result);
  } catch (error) {
    const safeError = toAiReviewError(error);
    res.set('Cache-Control', 'no-store');
    return res.status(safeError.statusCode).json({ error: publicAiReviewError(safeError) });
  }
});

function runImageWorker(workerData) {
  return new Promise((resolve, reject) => {
    const workerPath = path.join(__dirname, 'workers', 'image.worker.cjs');
    const worker = new Worker(workerPath, { workerData });
    let settled = false;

    worker.on('message', (message) => {
      settled = true;
      resolve(message);
    });

    worker.on('error', (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    worker.on('exit', (code) => {
      if (code !== 0 && !settled) {
        reject(new Error(`이미지 워커가 비정상적으로 종료되었습니다 (code: ${code}).`));
      }
    });
  });
}

const GIF_EXPORT_LIMITS = Object.freeze({
  maxFrames: 60,
  maxFrameBytes: 8 * 1024 * 1024,
  maxUploadBytes: 80 * 1024 * 1024,
  maxDurationMs: 8000,
  outputWidth: 860,
});

function removeGifTempDir(req) {
  if (!req.gifTempDir) return;
  try {
    fs.rmSync(req.gifTempDir, { recursive: true, force: true });
  } catch (_) {}
  req.gifTempDir = null;
}

const gifUpload = multer({
  storage: multer.diskStorage({
    destination(req, _file, callback) {
      try {
        if (!req.gifTempDir) {
          req.gifTempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gif-export-'));
        }
        callback(null, req.gifTempDir);
      } catch (error) {
        callback(error);
      }
    },
    filename(_req, _file, callback) {
      callback(null, `frame-${crypto.randomUUID()}.png`);
    },
  }),
  limits: {
    fileSize: GIF_EXPORT_LIMITS.maxFrameBytes,
    files: GIF_EXPORT_LIMITS.maxFrames,
    fields: 2,
    fieldSize: 64 * 1024,
  },
  fileFilter(_req, file, callback) {
    callback(null, file.mimetype === 'image/png');
  },
}).array('frames', GIF_EXPORT_LIMITS.maxFrames);

function gifUploadMiddleware(req, res, next) {
  const contentLength = Number(req.headers['content-length'] || 0);
  if (Number.isFinite(contentLength) && contentLength > GIF_EXPORT_LIMITS.maxUploadBytes + (512 * 1024)) {
    return res.status(413).json({ success: false, error: 'GIF 프레임 전체 업로드는 80MB 이하여야 합니다.' });
  }

  gifUpload(req, res, (error) => {
    if (!error) return next();
    removeGifTempDir(req);
    const isLimitError = error instanceof multer.MulterError;
    return res.status(isLimitError ? 413 : 400).json({
      success: false,
      error: isLimitError
        ? 'GIF 프레임 업로드 제한을 초과했습니다.'
        : 'PNG 프레임 업로드를 처리할 수 없습니다.',
    });
  });
}

function runGifWorker(workerData) {
  return new Promise((resolve, reject) => {
    const workerPath = path.join(__dirname, 'workers', 'gif.worker.cjs');
    const worker = new Worker(workerPath, { workerData });
    let settled = false;

    worker.on('message', (message) => {
      if (settled) return;
      settled = true;
      if (message && message.success) resolve(message.outputPath);
      else reject(new Error(message?.error || 'GIF 인코딩에 실패했습니다.'));
    });

    worker.on('error', (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    });

    worker.on('exit', (code) => {
      if (code !== 0 && !settled) {
        settled = true;
        reject(new Error(`GIF 워커가 비정상적으로 종료되었습니다 (code: ${code}).`));
      }
    });
  });
}

function parseGifExportOptions(value, frameCount) {
  let options;
  try {
    options = JSON.parse(value || '{}');
  } catch (_) {
    throw Object.assign(new Error('GIF 내보내기 옵션을 읽을 수 없습니다.'), { statusCode: 400 });
  }

  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw Object.assign(new Error('GIF 내보내기 옵션 형식이 올바르지 않습니다.'), { statusCode: 400 });
  }

  const { durationMs, fps, delays, loopCount = 0, width, colors, dither, effort } = options;
  const validDuration = Number.isInteger(durationMs) && durationMs >= 100 && durationMs <= GIF_EXPORT_LIMITS.maxDurationMs;
  const validFps = Number.isInteger(fps) && fps >= 1 && fps <= 60;
  const validDelays = Array.isArray(delays)
    && delays.length === frameCount
    && delays.every(delay => Number.isInteger(delay) && delay > 0 && delay <= GIF_EXPORT_LIMITS.maxDurationMs)
    && delays.reduce((sum, delay) => sum + delay, 0) === durationMs;
  const validLoop = Number.isInteger(loopCount) && loopCount >= 0 && loopCount <= 65535;
  const validOutput = Number.isInteger(width) && width >= 1 && width <= GIF_EXPORT_LIMITS.outputWidth
    && Number.isInteger(colors) && colors >= 2 && colors <= 256
    && typeof dither === 'number' && Number.isFinite(dither) && dither >= 0 && dither <= 1
    && Number.isInteger(effort) && effort >= 1 && effort <= 10;

  if (!validDuration || !validFps || !validDelays || !validLoop || !validOutput) {
    throw Object.assign(new Error('GIF 길이, FPS, delay 또는 반복 옵션이 유효하지 않습니다.'), { statusCode: 400 });
  }

  return { width, durationMs, delays, loopCount, colors, dither, effort };
}

async function validateGifPngFrames(files) {
  let expectedWidth = null;
  let expectedHeight = null;

  for (const file of files) {
    const signature = Buffer.alloc(8);
    const handle = await fs.promises.open(file.path, 'r');
    try {
      await handle.read(signature, 0, signature.length, 0);
    } finally {
      await handle.close();
    }

    if (!signature.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
      throw Object.assign(new Error('PNG가 아닌 프레임이 포함되어 있습니다.'), { statusCode: 400 });
    }

    let metadata;
    try {
      metadata = await sharp(file.path, { animated: false, limitInputPixels: 100_000_000 }).metadata();
    } catch (_) {
      throw Object.assign(new Error('손상되었거나 너무 큰 PNG 프레임이 포함되어 있습니다.'), { statusCode: 400 });
    }
    if (metadata.format !== 'png' || !metadata.width || !metadata.height) {
      throw Object.assign(new Error('PNG 프레임 크기를 확인할 수 없습니다.'), { statusCode: 400 });
    }
    if (expectedWidth === null) {
      expectedWidth = metadata.width;
      expectedHeight = metadata.height;
    } else if (metadata.width !== expectedWidth || metadata.height !== expectedHeight) {
      throw Object.assign(new Error('모든 PNG 프레임의 크기는 같아야 합니다.'), { statusCode: 400 });
    }
  }
}

function sanitizeUploadName(name, fallback) {
  const parsed = path.parse(name || fallback || 'image');
  const safeBase = (parsed.name || 'image').replace(/[<>:"/\\|?*\x00-\x1F]/g, '_').trim() || 'image';
  const safeExt = (parsed.ext || '').toLowerCase().replace(/[^.a-z0-9]/g, '');
  return `${safeBase}${safeExt}`;
}

function uniquePathInDir(dir, fileName, usedNames) {
  const ext = path.extname(fileName);
  const base = path.basename(fileName, ext);
  let candidate = fileName;
  let index = 2;

  while (usedNames.has(candidate.toLowerCase()) || fs.existsSync(path.join(dir, candidate))) {
    candidate = `${base}_${index}${ext}`;
    index += 1;
  }

  usedNames.add(candidate.toLowerCase());
  return path.join(dir, candidate);
}

function collectUploadedImageFiles(req) {
  const files = req.files?.files || [];
  return Array.isArray(files) ? files : [];
}

function collectUploadedHtmlFile(req) {
  const files = req.files?.htmlFile || [];
  return Array.isArray(files) ? files[0] : null;
}

function isLocalRequest(req) {
  const remoteAddress = req.socket?.remoteAddress || req.ip || '';
  return [
    '::1',
    '127.0.0.1',
    '::ffff:127.0.0.1',
  ].includes(remoteAddress) || remoteAddress.endsWith(':127.0.0.1');
}

function requestRemoteHostname(req) {
  const remoteAddress = String(req.socket?.remoteAddress || req.ip || '')
    .trim()
    .replace(/^::ffff:/i, '')
    .split('%')[0];
  return normalizeWebHostname(remoteAddress);
}

function isTrustedLocalOcrRequest(req) {
  if (isLocalRequest(req) && requestTargetIsLoopback(req)) return true;

  const remoteHostname = requestRemoteHostname(req);
  const targetHostname = requestTargetHostname(req);
  const normalizedOrigin = normalizeHttpOrigin(req.get('origin'));
  if (!normalizedOrigin) return false;

  const originHostname = normalizeWebHostname(new URL(normalizedOrigin).hostname);
  return isTailscaleWebHostname(remoteHostname)
    && isTailscaleWebHostname(targetHostname)
    && originHostname === targetHostname;
}

function imageUploadMiddleware(req, res, next) {
  imageUpload.fields([{ name: 'files', maxCount: 100 }, { name: 'htmlFile', maxCount: 1 }])(req, res, (err) => {
    if (!err) {
      next();
      return;
    }

    const errorMessage =
      err.code === 'LIMIT_FILE_SIZE'
        ? '단일 파일은 50MB 이하만 업로드할 수 있습니다.'
        : err.code === 'LIMIT_FILE_COUNT'
          ? '이미지는 최대 100개까지 업로드할 수 있습니다.'
          : err.message || '이미지 업로드 중 오류가 발생했습니다.';

    res.status(400).json({ success: false, error: errorMessage });
  });
}

function positiveInteger(value, fallback = 0) {
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function expectedCutPositions(totalPixels, options) {
  const maxPixels = positiveInteger(options.maxPixels, 3000);
  const minLastChunkPixels = Math.max(0, positiveInteger(options.minLastChunkPixels, 300));
  const cuts = [];
  let cursor = maxPixels;

  while (cursor < totalPixels - minLastChunkPixels) {
    cuts.push(cursor);
    cursor += maxPixels;
  }

  return cuts;
}

function parseGeminiJson(text) {
  const cleaned = String(text || '')
    .trim()
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/i, '')
    .trim();
  return JSON.parse(cleaned);
}

function normalizeGeminiCuts(rawCuts, totalPixels, options) {
  if (!Array.isArray(rawCuts)) return [];
  const minGap = Math.max(40, Math.min(positiveInteger(options.minLastChunkPixels, 300), positiveInteger(options.maxPixels, 3000) - 1));
  const cuts = Array.from(new Set(
    rawCuts
      .map(value => Number(value))
      .filter(value => Number.isFinite(value))
      .map(value => Math.round(value))
      .map(value => clamp(value, 1, totalPixels - 1))
  )).sort((a, b) => a - b);

  const filtered = [];
  let previous = 0;
  for (const cut of cuts) {
    if (cut - previous < minGap) continue;
    if (totalPixels - cut < minGap) continue;
    filtered.push(cut);
    previous = cut;
  }

  return filtered;
}

async function buildGeminiSplitPreview(inputPath, options) {
  const metadata = await sharp(inputPath, { animated: false }).rotate().metadata();
  const axis = options.axis === 'horizontal' ? 'horizontal' : 'vertical';
  const originalWidth = metadata.width || 1;
  const originalHeight = metadata.height || 1;

  const { data, info } = await sharp(inputPath, { animated: false })
    .rotate()
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer({ resolveWithObject: true });

  const originalAxisPixels = axis === 'vertical' ? originalHeight : originalWidth;
  const previewAxisPixels = axis === 'vertical' ? info.height : info.width;

  return {
    data,
    mimeType: 'image/jpeg',
    axis,
    originalWidth,
    originalHeight,
    previewWidth: info.width,
    previewHeight: info.height,
    originalAxisPixels,
    previewAxisPixels,
    axisScale: previewAxisPixels / originalAxisPixels,
    isOriginalResolution: info.width === originalWidth && info.height === originalHeight,
  };
}

function sectionLengthsFromCuts(cuts, totalPixels) {
  const points = [0, ...cuts, totalPixels];
  const lengths = [];
  for (let index = 0; index < points.length - 1; index += 1) {
    lengths.push(points[index + 1] - points[index]);
  }
  return lengths;
}

function findGeminiCutViolations(cuts, totalPixels, options) {
  const maxPixels = positiveInteger(options.maxPixels, 3000);
  const minLastChunkPixels = Math.max(0, positiveInteger(options.minLastChunkPixels, 300));
  const lengths = sectionLengthsFromCuts(cuts, totalPixels);
  return lengths
    .map((length, index) => ({ index: index + 1, length }))
    .filter(item => item.length > maxPixels || item.length < minLastChunkPixels);
}

async function requestGeminiJson({ apiKey, model, prompt, imageBuffer, mimeType }) {
  let lastError = null;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [
          {
            role: 'user',
            parts: [
              { text: prompt },
              {
                inline_data: {
                  mime_type: mimeType,
                  data: imageBuffer.toString('base64'),
                },
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (response.ok) {
      const payload = await response.json();
      const text = payload?.candidates?.[0]?.content?.parts?.map(part => part.text || '').join('\n') || '';
      return parseGeminiJson(text);
    }

    lastError = new Error(`Gemini API ?붿껌 ?ㅽ뙣: ${response.status} ${errorText.slice(0, 180)}`);
    if (![429, 500, 502, 503, 504].includes(response.status) || attempt === 2) {
      throw lastError;
    }

    await new Promise(resolve => setTimeout(resolve, 1000 * (attempt + 1)));
  }

  throw lastError || new Error('Gemini API ?붿껌 ?ㅽ뙣');
}

async function buildGeminiCrop(inputPath, crop, axis) {
  const extract =
    axis === 'vertical'
      ? { left: 0, top: crop.start, width: crop.width, height: crop.length }
      : { left: crop.start, top: 0, width: crop.length, height: crop.height };

  const { data, info } = await sharp(inputPath, { animated: false })
    .rotate()
    .extract(extract)
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer({ resolveWithObject: true });

  return {
    data,
    mimeType: 'image/jpeg',
    width: info.width,
    height: info.height,
  };
}

async function requestGeminiWindowedSplitCuts(inputPath, options, failedWholeImageError) {
  const apiKey = process.env.GEMINI_API_KEY;
  const model = process.env.GEMINI_IMAGE_SPLIT_MODEL || 'gemini-2.5-flash';
  const metadata = await sharp(inputPath, { animated: false }).rotate().metadata();
  const axis = options.axis === 'horizontal' ? 'horizontal' : 'vertical';
  const originalWidth = metadata.width || 1;
  const originalHeight = metadata.height || 1;
  const totalPixels = axis === 'vertical' ? originalHeight : originalWidth;
  const maxPixels = positiveInteger(options.maxPixels, 3000);
  const minLastChunkPixels = Math.max(0, positiveInteger(options.minLastChunkPixels, 300));
  const lookAheadPixels = Math.min(maxPixels, Math.max(900, Math.round(maxPixels * 0.55)));
  const cuts = [];
  const reasons = [];
  let cursor = 0;

  while (totalPixels - cursor > maxPixels) {
    const remaining = totalPixels - cursor;
    const cropLength = Math.min(remaining, maxPixels + lookAheadPixels);
    const crop = axis === 'vertical'
      ? { start: cursor, length: cropLength, width: originalWidth, height: cropLength }
      : { start: cursor, length: cropLength, width: cropLength, height: originalHeight };
    const cropImage = await buildGeminiCrop(inputPath, crop, axis);
    const maxLocalCut = Math.min(maxPixels, remaining - minLastChunkPixels);
    const minLocalCut = Math.max(minLastChunkPixels, 1);

    const prompt = [
      'You are splitting a long commerce/detail-page image into natural sections.',
      'This attached image is an ORIGINAL-RESOLUTION crop from the page, not a resized overview.',
      'The current output section starts at the top/left edge of this crop.',
      'Choose exactly ONE next cut position inside this crop.',
      'The cut must be a local crop coordinate, not a global page coordinate.',
      'The cut must be at a real semantic boundary under the hard maximum length.',
      'Never cut through a product photo, image card, heading, subheading, table, spec block, notice block, Q&A block, color chart, or a heading/subheading and the content directly below it.',
      'If the cleanest section boundary is slightly before the maximum, choose that boundary.',
      'If a visual section is longer than the maximum, choose the least harmful internal whitespace before the maximum.',
      `Hard local cut range: ${minLocalCut}px <= cut <= ${maxLocalCut}px.`,
      `Original full page size: ${originalWidth}x${originalHeight}px.`,
      `Crop global ${axis === 'vertical' ? 'Y' : 'X'} range: ${cursor} to ${cursor + cropLength}px.`,
      `Crop image size: ${cropImage.width}x${cropImage.height}px.`,
      `Maximum final section length: ${maxPixels}px.`,
      `Minimum final section length: ${minLastChunkPixels}px.`,
      'Return JSON only. No markdown.',
      '{"coordinateBasis":"crop","cut":number,"reason":"short Korean explanation"}',
    ].join('\n');

    const parsed = await requestGeminiJson({
      apiKey,
      model,
      prompt,
      imageBuffer: cropImage.data,
      mimeType: cropImage.mimeType,
    });

    const localCut = Math.round(Number(parsed.cut));
    if (!Number.isFinite(localCut) || localCut < minLocalCut || localCut > maxLocalCut) {
      throw new Error(`Gemini가 유효하지 않은 crop cut을 반환했습니다: ${parsed.cut}. 허용 범위 ${minLocalCut}-${maxLocalCut}px.`);
    }

    const globalCut = cursor + localCut;
    if (globalCut <= cursor || globalCut >= totalPixels) {
      throw new Error(`Gemini crop cut 변환이 유효하지 않습니다: ${globalCut}px.`);
    }

    cuts.push(globalCut);
    reasons.push(`${globalCut}px: ${parsed.reason || ''}`.trim());
    cursor = globalCut;
  }

  const violations = findGeminiCutViolations(cuts, totalPixels, options);
  if (violations.length > 0) {
    const summary = violations.map(item => `${item.index}번 섹션 ${item.length}px`).join(', ');
    throw new Error(`Gemini windowed split이 설정한 분할 기준을 지키지 못했습니다: ${summary}.`);
  }

  return {
    cuts,
    model,
    preview: {
      axis,
      originalWidth,
      originalHeight,
      previewWidth: originalWidth,
      previewHeight: originalHeight,
      originalAxisPixels: totalPixels,
      previewAxisPixels: totalPixels,
      axisScale: 1,
      isOriginalResolution: true,
    },
    reason: `전체 원본 이미지는 API가 거절하여 원본 해상도 crop 방식으로 판단했습니다. ${reasons.join(' / ')}`,
    coordinateBasis: 'original-windowed',
    rawOriginalCuts: cuts,
    wholeImageError: failedWholeImageError?.message || '',
  };
}

async function requestGeminiSplitCuts(inputPath, options) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY가 설정되어 있지 않습니다.');
  }

  const model = process.env.GEMINI_IMAGE_SPLIT_MODEL || 'gemini-2.5-flash';
  const preview = await buildGeminiSplitPreview(inputPath, options);
  const totalPixels = preview.originalAxisPixels;
  const approximateOriginalCuts = expectedCutPositions(totalPixels, options);
  const maxPixels = positiveInteger(options.maxPixels, 3000);
  const searchWindow = positiveInteger(options.searchWindow, 300);
  const minLastChunkPixels = Math.max(0, positiveInteger(options.minLastChunkPixels, 300));
  const originalSearchWindow = Math.max(80, searchWindow);

  if (totalPixels <= maxPixels) {
    return { cuts: [], model, preview };
  }

  const prompt = [
    'You are helping split a long commerce/detail-page image into natural sections.',
    'The attached image preserves the ORIGINAL pixel dimensions. Read the page structure directly from this image.',
    'Your job is to return every cut position needed to split the page into natural sections.',
    'A section means a meaningful visual group: heading/subheading, body text, related product images, callouts, tables, warnings, Q&A blocks, specs, and footer blocks that belong together.',
    'Choose cut positions that preserve visual meaning while always respecting the maximum section length.',
    'Never cut through product photos, image cards, important text, tables, specification tables, color charts, product-card groups, section headings, or a heading/subheading and the content directly below it.',
    'A section heading and its following body are atomic. Do not cut immediately after or underneath headings such as product names, feature titles, table titles, Q&A titles, notice titles, spec titles, PEN INFO, or PEN COLOR.',
    'If a meaningful section is longer than the maximum length, split it at the cleanest internal whitespace between sub-blocks, not through an image or heading.',
    'Prefer real section boundaries, whitespace between cards, gutters between image blocks, repeated point markers, or quiet background bands.',
    `Hard limit: every final section MUST be ${maxPixels}px or shorter in the ORIGINAL image. Do not return cuts that would create a section taller/longer than ${maxPixels}px.`,
    `Within that hard limit, choose the most natural content boundaries. If a meaningful group is longer than ${maxPixels}px, split it at the cleanest internal whitespace or quiet band before reaching ${maxPixels}px.`,
    `Do not create ANY section shorter than ${minLastChunkPixels}px in the ORIGINAL image.`,
    'Prefer fewer, larger, meaningful sections only when every section still respects the hard maximum length.',
    'If you are unsure whether a boundary splits a section, choose the cleanest boundary before the hard maximum length instead of exceeding it.',
    'If a color chart, specification table, product image group, or ending brand/footer block would become a tiny fragment, keep it attached to the previous or next meaningful section.',
    'Before returning, mentally verify every resulting section length between consecutive cuts is within the hard limit and that no image card or heading group is sliced.',
    'Return JSON only. No markdown.',
    '',
    `Axis: ${preview.axis}.`,
    `Original image size: ${preview.originalWidth}x${preview.originalHeight}px.`,
    `Attached image size: ${preview.previewWidth}x${preview.previewHeight}px.`,
    `Attached image resolution basis: ${preview.isOriginalResolution ? 'original-resolution' : 'scaled'}.`,
    `Return cut positions in ORIGINAL pixels along the ${preview.axis === 'vertical' ? 'Y axis from top to bottom' : 'X axis from left to right'}.`,
    `Approximate ORIGINAL cut positions for rough planning only. Add, move, or remove cuts as needed, but every final section must be ${maxPixels}px or shorter: ${approximateOriginalCuts.join(', ') || 'none'}.`,
    `Do not optimize for staying within ${originalSearchWindow}px of the rough positions. Optimize for valid section boundaries under the hard maximum length.`,
    '',
    'JSON schema:',
    '{"coordinateBasis":"original","cuts":[number],"reason":"short Korean explanation"}',
  ].join('\n');

  const parsed = await requestGeminiJson({
    apiKey,
    model,
    prompt,
    imageBuffer: preview.data,
    mimeType: preview.mimeType,
  });

  const coordinateBasis = String(parsed.coordinateBasis || 'original').toLowerCase();
  const rawCuts = Array.isArray(parsed.cuts) && coordinateBasis.includes('preview')
    ? parsed.cuts.map(value => Number(value) / preview.axisScale)
    : parsed.cuts;
  const cuts = normalizeGeminiCuts(rawCuts, totalPixels, options);
  const violations = findGeminiCutViolations(cuts, totalPixels, options);

  if (violations.length > 0) {
    const summary = violations.map(item => `${item.index}번 섹션 ${item.length}px`).join(', ');
    throw new Error(`Gemini가 설정한 분할 기준을 지키지 못했습니다: ${summary}. 최대 ${maxPixels}px 이하로 다시 시도해 주세요.`);
  }

  return {
    cuts,
    model,
    preview,
    reason: parsed.reason || '',
    coordinateBasis: coordinateBasis.includes('preview') ? 'preview-converted-to-original' : 'original',
    rawOriginalCuts: rawCuts || [],
  };
}

async function applyGeminiSplitOptions(inputPaths, options) {
  if (options.strategy !== 'ai-flow') return options;

  const manualCutsByFile = {};
  const aiResults = [];

  for (const inputPath of inputPaths) {
    let result;
    try {
      result = await requestGeminiSplitCuts(inputPath, options);
    } catch (err) {
      if (!String(err?.message || '').includes('Unable to process input image')) {
        throw err;
      }
      result = await requestGeminiWindowedSplitCuts(inputPath, options, err);
    }
    manualCutsByFile[path.basename(inputPath)] = result.cuts;
    aiResults.push({
      fileName: path.basename(inputPath),
      cuts: result.cuts,
      reason: result.reason,
      model: result.model,
      coordinateBasis: result.coordinateBasis,
      wholeImageError: result.wholeImageError,
    });
  }

  return {
    ...options,
    strategy: 'ai-flow',
    manualCutsByFile,
    aiFlow: {
      provider: 'gemini',
      model: aiResults[0]?.model || process.env.GEMINI_IMAGE_SPLIT_MODEL || 'gemini-2.5-flash',
      results: aiResults,
    },
  };
}

async function resolveWebSplitOptions(inputPaths, options, applyAiFlow = applyGeminiSplitOptions) {
  if (options.strategy !== 'ai-flow') return options;

  try {
    return await applyAiFlow(inputPaths, options);
  } catch (error) {
    console.warn('[API Server] Gemini split unavailable; using the standard flow strategy:', error?.message || error);
    return {
      ...options,
      strategy: 'flow',
      aiFlowFallback: {
        used: true,
        requestedStrategy: 'ai-flow',
        appliedStrategy: 'flow',
        reason: 'gemini_failed',
      },
    };
  }
}

// Route 1.4: Encode browser-rendered PNG frames as an animated GIF
app.post('/gif-export', gifUploadMiddleware, async (req, res) => {
  const files = Array.isArray(req.files) ? req.files : [];

  try {
    if (files.length < 2 || files.length > GIF_EXPORT_LIMITS.maxFrames) {
      return res.status(400).json({ success: false, error: 'GIF에는 2~60개의 PNG 프레임이 필요합니다.' });
    }

    const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
    if (totalBytes > GIF_EXPORT_LIMITS.maxUploadBytes) {
      return res.status(413).json({ success: false, error: 'GIF 프레임 전체 업로드는 80MB 이하여야 합니다.' });
    }

    const options = parseGifExportOptions(req.body.options, files.length);
    await validateGifPngFrames(files);

    const outputPath = path.join(req.gifTempDir, 'motion.gif');
    await runGifWorker({
      framePaths: files.map(file => file.path),
      outputPath,
      delays: options.delays,
      width: options.width,
      loop: options.loopCount,
      colors: options.colors,
      dither: options.dither,
      effort: options.effort,
    });

    res.set({
      'Content-Type': 'image/gif',
      'Content-Disposition': 'attachment; filename="motion.gif"',
      'Cache-Control': 'no-store',
      'X-Gif-Width': String(options.width),
      'X-Gif-Frames': String(files.length),
      'X-Gif-Duration-Ms': String(options.durationMs),
    });
    await new Promise((resolve, reject) => {
      res.sendFile(outputPath, error => (error ? reject(error) : resolve()));
    });
  } catch (error) {
    console.error('[API Server] GIF export failed:', error);
    if (!res.headersSent) {
      res.status(error.statusCode || 500).json({
        success: false,
        error: error.statusCode ? error.message : 'GIF를 인코딩하지 못했습니다.',
      });
    }
  } finally {
    removeGifTempDir(req);
  }
});

// Probe uploaded video bytes with ffprobe; extension and MIME are never treated as proof.
app.post('/video-info', videoUploadMiddleware, async (req, res) => {
  const controller = new AbortController();
  const abort = () => controller.abort();
  req.once('aborted', abort);
  try {
    if (!req.file) return res.status(400).json({ success: false, error: '분석할 영상 파일이 필요합니다.' });
    const probe = await probeVideo(req.file.path, { signal: controller.signal });
    if (!res.headersSent && !controller.signal.aborted) {
      res.set('Cache-Control', 'no-store');
      res.json({ success: true, fileSize: req.file.size, probe });
    }
  } catch (error) {
    if (!controller.signal.aborted && !res.headersSent) {
      res.status(error.statusCode || 400).json({
        success: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  } finally {
    req.removeListener('aborted', abort);
    removeVideoTempDir(req);
  }
});

app.get('/video-gif-progress/:jobId', (req, res) => {
  cleanupVideoGifProgressJobs();
  const jobId = String(req.params.jobId || '');
  if (!VIDEO_GIF_JOB_ID_PATTERN.test(jobId)) {
    return res.status(400).json({ success: false, error: 'jobId 형식이 올바르지 않습니다.' });
  }
  const job = videoGifProgressJobs.get(jobId);
  if (!job) return res.status(404).json({ success: false, error: '영상 GIF 작업을 찾을 수 없습니다.' });
  res.set('Cache-Control', 'no-store');
  return res.json({
    success: true,
    job: {
      jobId: job.jobId,
      status: job.status,
      phase: job.phase,
      progress: job.progress,
      encodedMs: job.encodedMs,
    },
  });
});

app.post('/video-frame-png', videoUploadMiddleware, async (req, res) => {
  const controller = new AbortController();
  const abort = () => controller.abort();
  req.once('aborted', abort);
  try {
    if (!req.file) return res.status(400).json({ success: false, error: '대표 프레임을 만들 영상 파일이 필요합니다.' });
    let options;
    try { options = JSON.parse(req.body.options || '{}'); } catch (_) { return res.status(400).json({ success: false, error: '영상 GIF 옵션 JSON이 올바르지 않습니다.' }); }
    const probe = await probeVideo(req.file.path, { signal: controller.signal });
    const validated = validateVideoGifPayload({ filePath: req.file.path, fileSize: req.file.size, suggestedName: 'frame.gif', options }, probe);
    const timeMs = Number(req.body.timeMs);
    if (!Number.isInteger(timeMs) || timeMs < validated.options.startMs || timeMs > validated.options.endMs) return res.status(400).json({ success: false, error: '대표 프레임 시간이 선택 구간을 벗어났습니다.' });
    const outputPath = path.join(req.videoTempDir, `frame-${crypto.randomUUID()}.png`);
    const result = await createVideoFramePng({ inputPath: validated.filePath, outputPath, timeMs, options: validated.options, signal: controller.signal });
    res.set({
      'Content-Type': 'image/png',
      'Content-Disposition': `attachment; filename="video-frame.png"`,
      'Cache-Control': 'no-store',
      'X-Video-Frame-Width': String(result.width),
      'X-Video-Frame-Height': String(result.height),
      'Access-Control-Expose-Headers': 'X-Video-Frame-Width, X-Video-Frame-Height, Content-Length',
    });
    await new Promise((resolve, reject) => res.sendFile(outputPath, error => error ? reject(error) : resolve()));
  } catch (error) {
    if (!res.headersSent) res.status(error.statusCode || (error?.code === 'ABORT_ERR' ? 499 : 500)).json({ success: false, error: error instanceof Error ? error.message : String(error) });
  } finally {
    req.removeListener('aborted', abort);
    removeVideoTempDir(req);
  }
});

app.post('/video-gif-export', videoUploadMiddleware, async (req, res) => {
  let running;
  let disconnected = false;
  let jobId;
  const controller = new AbortController();
  const cancel = () => {
    disconnected = true;
    controller.abort();
    running?.cancel();
    if (jobId) updateVideoGifProgressJob(jobId, { status: 'canceled' });
  };
  req.once('aborted', cancel);
  res.once('close', () => {
    if (!res.writableEnded) cancel();
  });

  try {
    if (!req.file) return res.status(400).json({ success: false, error: '변환할 영상 파일이 필요합니다.' });
    let options;
    try {
      options = JSON.parse(req.body.options || '{}');
    } catch (_) {
      return res.status(400).json({ success: false, error: '영상 GIF 옵션 JSON이 올바르지 않습니다.' });
    }
    jobId = String(req.get('x-video-gif-job-id') || options.jobId || '');
    createVideoGifProgressJob(jobId);
    const probe = await probeVideo(req.file.path, { signal: controller.signal });
    const validated = validateVideoGifPayload({
      filePath: req.file.path,
      fileSize: req.file.size,
      suggestedName: req.body.suggestedName,
      options,
    }, probe);
    const outputPath = path.join(req.videoTempDir, `output-${crypto.randomUUID()}.gif`);
    updateVideoGifProgressJob(jobId, { status: 'running', phase: 'palette', progress: 0 });
    running = runVideoGifWorker(path.join(__dirname, 'workers', 'video-gif.worker.cjs'), {
      inputPath: validated.filePath,
      outputPath,
      options: validated.options,
    }, {
      onProgress: progress => updateVideoGifProgressJob(jobId, { ...progress, status: 'running' }),
    });
    await running.promise;
    const outputMetadata = await readGifMetadata(outputPath);
    updateVideoGifProgressJob(jobId, {
      status: 'completed',
      phase: 'encode',
      progress: 1,
      encodedMs: validated.options.outputDurationMs,
    });
    if (disconnected) return;

    const asciiName = validated.suggestedName.replace(/[^A-Za-z0-9._-]/g, '_') || 'video.gif';
    res.set({
      'Content-Type': 'image/gif',
      'Content-Disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(validated.suggestedName)}`,
      'Cache-Control': 'no-store',
      'X-Video-Gif-Frames': String(outputMetadata.frameCount),
      'X-Video-Gif-Duration-Ms': String(outputMetadata.durationMs),
      'X-Video-Gif-Width': String(outputMetadata.width),
      'X-Video-Gif-Height': String(outputMetadata.height),
      'Access-Control-Expose-Headers': 'X-Video-Gif-Frames, X-Video-Gif-Duration-Ms, X-Video-Gif-Width, X-Video-Gif-Height, Content-Length',
    });
    await new Promise((resolve, reject) => {
      res.sendFile(outputPath, error => (error ? reject(error) : resolve()));
    });
  } catch (error) {
    console.error('[API Server] Video GIF export failed:', error);
    if (jobId) updateVideoGifProgressJob(jobId, { status: error?.code === 'ABORT_ERR' ? 'canceled' : 'error' });
    if (!disconnected && !res.headersSent) {
      res.status(error.statusCode || (error?.code === 'ABORT_ERR' ? 499 : 500)).json({
        success: false,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  } finally {
    req.removeListener('aborted', cancel);
    removeVideoTempDir(req);
  }
});

// Route 1.5: Image toolkit operations for web browser uploads
app.post('/image-process', imageUploadMiddleware, async (req, res) => {
  const uploadedFiles = collectUploadedImageFiles(req);
  const uploadedHtmlFile = collectUploadedHtmlFile(req);
  const operation = req.body.operation;
  const workDir = path.join(tempDir, `image_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`);
  const inputDir = path.join(workDir, 'input');
  const outputDir = path.join(workDir, 'output');

  try {
    if (!['resize', 'stitch', 'split', 'html'].includes(operation)) {
      return res.status(400).json({ success: false, error: '지원하지 않는 이미지 작업입니다.' });
    }

    if (operation !== 'html' && uploadedFiles.length === 0) {
      return res.status(400).json({ success: false, error: '이미지 파일을 추가해주세요.' });
    }

    if (operation === 'html' && !uploadedHtmlFile && !String(req.body.htmlText || '').trim()) {
      return res.status(400).json({ success: false, error: 'HTML 파일을 업로드하거나 HTML 코드를 입력해주세요.' });
    }

    let options = {};
    try {
      options = req.body.options ? JSON.parse(req.body.options) : {};
    } catch (err) {
      return res.status(400).json({ success: false, error: '이미지 처리 옵션을 읽을 수 없습니다.' });
    }

    fs.mkdirSync(inputDir, { recursive: true });
    fs.mkdirSync(outputDir, { recursive: true });

    const usedNames = new Set();
    const inputPaths = [];
    for (const uploaded of uploadedFiles) {
      const originalName = Buffer.from(uploaded.originalname, 'latin1').toString('utf8');
      const safeName = sanitizeUploadName(originalName, uploaded.filename);
      const targetPath = uniquePathInDir(inputDir, safeName, usedNames);
      fs.renameSync(uploaded.path, targetPath);
      inputPaths.push(targetPath);
    }

    let htmlFilePath = '';
    if (uploadedHtmlFile) {
      const originalName = Buffer.from(uploadedHtmlFile.originalname, 'latin1').toString('utf8');
      const safeName = sanitizeUploadName(originalName, uploadedHtmlFile.filename);
      htmlFilePath = uniquePathInDir(inputDir, safeName, usedNames);
      fs.renameSync(uploadedHtmlFile.path, htmlFilePath);
    }

    const allowLocalSource = process.env.ALLOW_LOCAL_IMAGE_URLS === 'true' || isLocalRequest(req);
    const processedOptions = operation === 'split'
      ? await resolveWebSplitOptions(inputPaths, options)
      : options;

    const result = await runImageWorker({
      operation,
      inputPaths,
      htmlText: req.body.htmlText || '',
      htmlFilePath,
      outputDir,
      options: processedOptions,
      allowLocalUrls: allowLocalSource,
      // Browser-submitted HTML must never turn file: URLs into server filesystem reads.
      allowFileUrls: false,
    });

    if (!result.success) {
      return res.status(400).json({ success: false, error: result.error || '이미지 처리 중 오류가 발생했습니다.' });
    }

    const zip = new JSZip();
    let hasManifestFile = false;
    for (const file of result.files || []) {
      if (!file.path || !fs.existsSync(file.path)) continue;
      const zipPath = file.relativePath || file.fileName || path.basename(file.path);
      if (zipPath === 'manifest.json') hasManifestFile = true;
      zip.file(zipPath, fs.readFileSync(file.path));
    }
    if (!hasManifestFile) {
      zip.file('manifest.json', JSON.stringify(result.manifest || { operation, count: result.files?.length || 0 }, null, 2));
    }

    const zipBuffer = await zip.generateAsync({ type: 'nodebuffer' });
    const zipName =
      operation === 'resize'
        ? 'image_resize_results.zip'
        : operation === 'stitch'
          ? 'image_stitch_results.zip'
          : operation === 'split'
            ? 'image_split_results.zip'
            : 'image_results.zip';

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('X-File-Name', encodeURIComponent(zipName));
    res.setHeader('Content-Disposition', `attachment; filename="${zipName}"`);
    res.send(zipBuffer);
  } catch (err) {
    console.error('[API Server] Image process failed:', err);
    if (!res.headersSent) {
      res.status(500).json({ success: false, error: err.message || '이미지 처리 중 오류가 발생했습니다.' });
    }
  } finally {
    for (const uploaded of uploadedFiles) {
      try {
        if (uploaded.path && fs.existsSync(uploaded.path)) fs.unlinkSync(uploaded.path);
      } catch (_) {}
    }
    if (uploadedHtmlFile) {
      try {
        if (uploadedHtmlFile.path && fs.existsSync(uploadedHtmlFile.path)) fs.unlinkSync(uploadedHtmlFile.path);
      } catch (_) {}
    }
    try {
      fs.rmSync(workDir, { recursive: true, force: true });
    } catch (_) {}
  }
});

function fileHasPdfHeader(filePath) {
  const descriptor = fs.openSync(filePath, 'r');
  try {
    const header = Buffer.alloc(5);
    const bytesRead = fs.readSync(descriptor, header, 0, header.length, 0);
    return bytesRead === header.length && header.equals(Buffer.from('%PDF-'));
  } finally {
    fs.closeSync(descriptor);
  }
}

function preflightOcrUploadMiddleware(req, res, next) {
  const contentLength = Number(req.headers['content-length'] || 0);
  if (Number.isFinite(contentLength) && contentLength > 51 * 1024 * 1024) {
    return res.status(413).json({ success: false, error: 'OCR PDF는 50MB 이하여야 합니다.' });
  }
  return preflightOcrUpload(req, res, error => {
    if (!error) return next();
    return res.status(error instanceof multer.MulterError ? 413 : 400).json({
      success: false,
      error: error instanceof multer.MulterError ? 'OCR 업로드 제한을 초과했습니다.' : 'PDF 파일만 OCR할 수 있습니다.',
    });
  });
}

app.post('/preflight-ocr', (req, res, next) => {
  if (!isTrustedLocalOcrRequest(req)) {
    return res.status(403).json({ success: false, error: '로컬 OCR은 이 컴퓨터의 로컬 서버에서만 실행할 수 있습니다.' });
  }
  return next();
}, preflightOcrUploadMiddleware, async (req, res) => {
  const filePath = req.file?.path;
  const abortController = new AbortController();
  let jobStarted = false;
  req.once('aborted', () => abortController.abort(new Error('OCR 요청이 취소되었습니다.')));
  try {
    if (!filePath || !fileHasPdfHeader(filePath)) {
      return res.status(400).json({ success: false, error: '유효한 PDF 파일이 필요합니다.' });
    }
    let pages;
    try {
      pages = JSON.parse(String(req.body.pages || '[]'));
    } catch (_) {
      pages = [];
    }
    pages = [...new Set(Array.isArray(pages) ? pages.map(Number).filter(page => Number.isInteger(page) && page >= 1 && page <= 200) : [])];
    if (pages.length < 1 || pages.length > 40) {
      return res.status(400).json({ success: false, error: 'OCR 대상 페이지는 1~40개를 지정해야 합니다.' });
    }
    if (activePreflightOcrJobs >= MAX_PREFLIGHT_OCR_JOBS) {
      return res.status(429).json({ success: false, error: '다른 로컬 OCR이 실행 중입니다. 완료 후 다시 시도해 주세요.' });
    }
    activePreflightOcrJobs += 1;
    jobStarted = true;
    const dpi = boundedInteger(req.body.dpi, 450, 300, 600);
    const mode = String(req.body.mode || 'default') === 'print-comparison' ? 'print-comparison' : 'default';
    const result = await runPreflightOcrWorker({ filePath, pages, dpi, mode, gsPath, gsLibPath }, {
      signal: abortController.signal,
      timeoutMs: mode === 'print-comparison' ? 15 * 60 * 1000 : 10 * 60 * 1000,
    });
    res.set('Cache-Control', 'no-store');
    return res.json({ success: true, ...result });
  } catch (error) {
    console.error('[API Server] Local preflight OCR failed:', error);
    if (!res.headersSent) return res.status(500).json({ success: false, error: error instanceof Error ? error.message : '로컬 OCR에 실패했습니다.' });
  } finally {
    if (jobStarted && activePreflightOcrJobs > 0) activePreflightOcrJobs -= 1;
    if (filePath) {
      try { fs.unlinkSync(filePath); } catch (_) {}
    }
  }
});

// Route 2: Outline PDF/PDF-compatible AI files
app.post('/process-outline', localUpload.single('file'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, error: '업로드된 파일이 없습니다.' });
  }

  const file = req.file;
  const filePath = file.path;
  // Fix multer's latin1 encoding issue for Korean filenames
  const originalNameUtf8 = Buffer.from(file.originalname, 'latin1').toString('utf8');
  const extension = path.extname(originalNameUtf8).replace('.', '').toLowerCase();
  const cleanName = path.parse(originalNameUtf8).name || 'document';

  if (!['ai', 'pdf'].includes(extension)) {
    try { fs.unlinkSync(filePath); } catch (_) {}
    return res.status(400).json({ success: false, error: 'PDF 또는 PDF 호환 AI 파일만 아웃라인 처리할 수 있습니다.' });
  }

  try {
    if (!fileHasPdfHeader(filePath)) {
      try { fs.unlinkSync(filePath); } catch (_) {}
      const error = extension === 'ai'
        ? '이 AI 파일은 PDF 호환 형식이 아닙니다. %PDF- 헤더가 있는 PDF 호환 AI 파일을 선택해 주세요.'
        : '유효한 PDF 파일이 아닙니다. %PDF- 헤더를 확인해 주세요.';
      return res.status(400).json({ success: false, error });
    }
  } catch (_) {
    try { fs.unlinkSync(filePath); } catch (_) {}
    return res.status(400).json({ success: false, error: '업로드한 파일의 PDF 형식을 확인할 수 없습니다.' });
  }
  
  // Create output paths in temporary folder
  const printPdfPath = path.join(tempDir, `(인쇄용)${cleanName}_${Date.now()}.pdf`);

  // Check if Ghostscript exists (either local or system-wide)
  if (gsPath !== 'gs' && !fs.existsSync(gsPath)) {
    try { fs.unlinkSync(filePath); } catch (_) {}
    return res.status(500).json({ success: false, error: '변환 엔진(Ghostscript)이 준비되지 않았습니다.' });
  }

  // Execute Ghostscript outliner
  const args = [
    '-dNOPAUSE',
    '-dBATCH',
    '-sDEVICE=pdfwrite',
    '-dCompatibilityLevel=1.6',
    '-dPDFSETTINGS=/prepress',
    '-dNoOutputFonts=true',
    '-dUseCropBox',
    '-o', printPdfPath,
  ];

  if (gsLibPath) {
    args.unshift(`-I${gsLibPath}`);
  }

  args.push(filePath);

  execFile(gsPath, args, (err, stdout, stderr) => {
    // Delete raw uploaded file
    try { fs.unlinkSync(filePath); } catch (_) {}

    if (err) {
      console.error('[API Server] Outline failed:', err, stderr);
      return res.status(500).json({ success: false, error: `아웃라인 처리 실패: ${stderr || err.message}` });
    }

    // Read the outlined PDF as base64 and return
    try {
      const fileBuffer = fs.readFileSync(printPdfPath);
      const base64Data = fileBuffer.toString('base64');
      
      // Clean up output file
      try { fs.unlinkSync(printPdfPath); } catch (_) {}

      res.json({
        success: true,
        fileName: `(인쇄용)${cleanName}.pdf`,
        originalName: cleanName,
        fileData: base64Data
      });
    } catch (readErr) {
      console.error('[API Server] File read error:', readErr);
      res.status(500).json({ success: false, error: '출력 파일 리딩에 실패했습니다.' });
    }
  });
});

// Route 2.25: Preview Illustrator/PDF/SVG/EPS files
const ILLUSTRATOR_PREVIEW_MAX_BYTES = 100 * 1024 * 1024;
const illustratorPreviewUpload = multer({
  dest: tempDir,
  limits: { files: 1, fileSize: ILLUSTRATOR_PREVIEW_MAX_BYTES },
}).single('file');

function illustratorPreviewUploadMiddleware(req, res, next) {
  illustratorPreviewUpload(req, res, (error) => {
    if (!error) return next();
    if (req.file?.path) {
      try { fs.unlinkSync(req.file.path); } catch (_) {}
    }
    const isLimitError = error instanceof multer.MulterError;
    return res.status(isLimitError ? 413 : 400).json({
      success: false,
      error: isLimitError
        ? 'AI/EPS 파일은 100MB 이하만 업로드할 수 있습니다.'
        : 'AI/EPS 업로드를 처리할 수 없습니다.',
    });
  });
}

app.post('/preview-illustrator', illustratorPreviewUploadMiddleware, (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, error: '업로드된 파일이 없습니다.' });
  }

  const uploadedPath = req.file.path;
  const originalNameUtf8 = Buffer.from(req.file.originalname, 'latin1').toString('utf8');
  const ext = path.extname(originalNameUtf8).replace('.', '').toLowerCase();
  const baseName = path.parse(originalNameUtf8).name || 'preview';
  const allowed = new Set(['ai', 'eps', 'pdf', 'svg']);

  if (!allowed.has(ext)) {
    try { fs.unlinkSync(uploadedPath); } catch (_) {}
    return res.status(400).json({ success: false, error: 'AI, EPS, SVG, PDF 파일만 미리보기할 수 있습니다.' });
  }

  if (ext === 'svg') {
    try {
      const svgData = fs.readFileSync(uploadedPath).toString('base64');
      try { fs.unlinkSync(uploadedPath); } catch (_) {}
      return res.json({
        success: true,
        mode: 'image',
        fileName: baseName + '.svg',
        mimeType: 'image/svg+xml',
        fileData: svgData
      });
    } catch (err) {
      try { fs.unlinkSync(uploadedPath); } catch (_) {}
      return res.status(500).json({ success: false, error: 'SVG 파일을 읽지 못했습니다.' });
    }
  }

  const outputPath = path.join(tempDir, 'illustrator_preview_' + Date.now() + '_' + Math.random().toString(36).slice(2) + '.pdf');
  const args = [
    '-dSAFER',
    '-dBATCH',
    '-dNOPAUSE',
    '-sDEVICE=pdfwrite',
    '-dCompatibilityLevel=1.6',
    '-dPDFSETTINGS=/prepress',
    '-sOutputFile=' + outputPath,
  ];
  if (gsLibPath) args.unshift('-I' + gsLibPath);
  args.push(uploadedPath);

  execFile(gsPath, args, (err, stdout, stderr) => {
    try { fs.unlinkSync(uploadedPath); } catch (_) {}

    if (err) {
      console.error('[API Server] Illustrator preview failed:', err, stderr);
      try { fs.unlinkSync(outputPath); } catch (_) {}
      const ghostscriptUnavailable = err.code === 'ENOENT';
      return res.status(500).json({
        success: false,
        error: ghostscriptUnavailable
          ? '변환 엔진(Ghostscript)을 찾을 수 없습니다. 서버에 Ghostscript를 설치하거나 내장 실행 파일을 확인해 주세요.'
          : 'PDF 호환 저장된 AI 파일이 아니거나 EPS 변환에 실패했습니다.'
      });
    }

    try {
      const outputStats = fs.statSync(outputPath);
      if (outputStats.size <= 0 || outputStats.size > ILLUSTRATOR_PREVIEW_MAX_BYTES) {
        try { fs.unlinkSync(outputPath); } catch (_) {}
        return res.status(413).json({ success: false, error: '변환된 AI/EPS PDF는 100MB 이하여야 합니다.' });
      }
      const fileData = fs.readFileSync(outputPath).toString('base64');
      try { fs.unlinkSync(outputPath); } catch (_) {}
      return res.json({
        success: true,
        mode: 'pdf',
        fileName: baseName + '.pdf',
        mimeType: 'application/pdf',
        fileData
      });
    } catch (readErr) {
      console.error('[API Server] Illustrator preview read failed:', readErr);
      try { fs.unlinkSync(outputPath); } catch (_) {}
      return res.status(500).json({ success: false, error: '변환된 미리보기 파일을 읽지 못했습니다.' });
    }
  });
});

// Route 2.5: Fast Render PDF for Instant Visual Compare (No AI analysis)
app.post('/quick-render', localUpload.fields([{ name: 'fileA', maxCount: 1 }, { name: 'fileB', maxCount: 1 }]), async (req, res) => {
  if (!req.files || !req.files['fileA'] || !req.files['fileB']) {
    return res.status(400).json({ success: false, error: '렌더링할 파일 2개가 모두 필요합니다.' });
  }

  const fileAPath = req.files['fileA'][0].path;
  const fileBPath = req.files['fileB'][0].path;

  const tempSubDir = path.join(tempDir, `quick_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`);
  try {
    fs.mkdirSync(tempSubDir, { recursive: true });
  } catch (err) {
    try { fs.unlinkSync(fileAPath); } catch (_) {}
    try { fs.unlinkSync(fileBPath); } catch (_) {}
    return res.status(500).json({ success: false, error: '임시 디렉토리 생성에 실패했습니다.' });
  }

  const renderPDF = (filePath, outPattern) => {
    return new Promise((resolve, reject) => {
      const args = [
        '-dSAFER', '-dBATCH', '-dNOPAUSE',
        '-sDEVICE=png16m', `-r150`,
        '-dUseCropBox',
        `-sOutputFile=${outPattern}`,
      ];
      if (gsLibPath) {
        args.unshift(`-I${gsLibPath}`);
      }
      args.push(filePath);

      execFile(gsPath, args, (err, stdout, stderr) => {
        if (err) reject(new Error(stderr || err.message));
        else resolve();
      });
    });
  };

  try {
    // Render A and B in parallel using Ghostscript
    await Promise.all([
      renderPDF(fileAPath, path.join(tempSubDir, 'a%d.png')),
      renderPDF(fileBPath, path.join(tempSubDir, 'b%d.png'))
    ]);

    // Read the directory to find rendered images
    const files = fs.readdirSync(tempSubDir);
    const pagesA = [];
    const pagesB = [];

    // Filter and sort pages
    const aImages = files.filter(f => f.startsWith('a') && f.endsWith('.png'))
                         .sort((x, y) => parseInt(x.slice(1)) - parseInt(y.slice(1)));
    const bImages = files.filter(f => f.startsWith('b') && f.endsWith('.png'))
                         .sort((x, y) => parseInt(x.slice(1)) - parseInt(y.slice(1)));

    for (const f of aImages) {
      const pageNum = parseInt(f.slice(1, -4), 10);
      const imgPath = path.join(tempSubDir, f);
      const base64 = fs.readFileSync(imgPath).toString('base64');
      pagesA.push({ page: pageNum, img: `data:image/png;base64,${base64}` });
    }

    for (const f of bImages) {
      const pageNum = parseInt(f.slice(1, -4), 10);
      const imgPath = path.join(tempSubDir, f);
      const base64 = fs.readFileSync(imgPath).toString('base64');
      pagesB.push({ page: pageNum, img: `data:image/png;base64,${base64}` });
    }

    res.json({
      success: true,
      pagesA,
      pagesB
    });

  } catch (err) {
    console.error('[API Server] Quick render failed:', err);
    res.status(500).json({ success: false, error: `초고속 렌더링 실패: ${err.message}` });
  } finally {
    // Cleanup temporary files
    try { fs.unlinkSync(fileAPath); } catch (_) {}
    try { fs.unlinkSync(fileBPath); } catch (_) {}
    try {
      fs.rmSync(tempSubDir, { recursive: true, force: true });
    } catch (_) {}
  }
});

// Route 3: Initiate PDF Comparison (Asynchronous Task)
app.post('/compare-pdfs', localUpload.fields([{ name: 'fileA', maxCount: 1 }, { name: 'fileB', maxCount: 1 }]), (req, res) => {
  if (!req.files || !req.files['fileA'] || !req.files['fileB']) {
    return res.status(400).json({ success: false, error: '비교할 파일 2개가 모두 필요합니다.' });
  }

  const fileAPath = req.files['fileA'][0].path;
  const fileBPath = req.files['fileB'][0].path;
  const sensitivity = req.body.sensitivity || 'standard';

  const taskId = Date.now().toString() + '_' + Math.random().toString(36).substring(2, 11);
  console.log(`[API Server] Created comparison task: ${taskId}`);

  tasks.set(taskId, {
    status: 'running',
    result: null,
    error: null,
    createdAt: Date.now()
  });

  // Respond immediately with the taskId so the browser doesn't block
  res.json({ success: true, taskId });

  const workerPath = path.join(__dirname, 'workers', 'compare.worker.cjs');

  const worker = new Worker(workerPath, {
    workerData: {
      fileA: fileAPath,
      fileB: fileBPath,
      gsPath,
      gsLibPath,
      sensitivity
    }
  });

  worker.on('message', (message) => {
    try { fs.unlinkSync(fileAPath); } catch (_) {}
    try { fs.unlinkSync(fileBPath); } catch (_) {}

    const task = tasks.get(taskId);
    if (task) {
      if (message.success) {
        task.status = 'completed';
        task.result = message;
      } else {
        task.status = 'failed';
        task.error = message.error || '비교 연산 중 내부 에러가 발생했습니다.';
      }
      tasks.set(taskId, task);
    }
  });

  worker.on('error', (err) => {
    try { fs.unlinkSync(fileAPath); } catch (_) {}
    try { fs.unlinkSync(fileBPath); } catch (_) {}
    console.error(`[API Server] Worker error for task ${taskId}:`, err);
    
    const task = tasks.get(taskId);
    if (task) {
      task.status = 'failed';
      task.error = `비교 엔진 워커 에러: ${err.message}`;
      tasks.set(taskId, task);
    }
  });

  worker.on('exit', (code) => {
    if (code !== 0) {
      console.warn(`[API Server] Worker for task ${taskId} exited with code ${code}`);
      const task = tasks.get(taskId);
      if (task && task.status === 'running') {
        task.status = 'failed';
        task.error = `비교 엔진 워커가 비정상적으로 종료되었습니다 (code: ${code}).`;
        tasks.set(taskId, task);
      }
    }
  });
});

// Route 4: Poll Task Status
app.get('/compare-status/:taskId', (req, res) => {
  const { taskId } = req.params;
  const task = tasks.get(taskId);

  if (!task) {
    return res.status(404).json({ success: false, error: '존재하지 않거나 만료된 작업입니다.' });
  }

  res.json({
    success: true,
    status: task.status,
    result: task.result,
    error: task.error
  });

  // Automatically garbage collect completed/failed task data after it has been retrieved
  if (task.status === 'completed' || task.status === 'failed') {
    tasks.delete(taskId);
  }
});

// Start listening. Binding to all interfaces is required by the web deployment.
if (require.main === module) {
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[API Server] 24/7 web API server running on port ${PORT}`);
  });
}

module.exports = {
  app,
  fileHasPdfHeader,
  isRequestOriginAllowed,
  isTrustedLocalOcrRequest,
  resolveWebSplitOptions,
};
