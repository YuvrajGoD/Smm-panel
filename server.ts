import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import express, { type NextFunction, type Request, type Response } from 'express';
import {
  handleCheckQrStatus,
  handleCreateQrOrder,
  handleFamGatewayWebhook,
  handleHealth,
  handlePaymentsConfig,
  handleWalletSummary,
} from './lib/server/famgatewayHandlers.ts';
import {
  handleApiV2,
  handleChildPanels,
  handleOrders,
  handleTickets,
  runBackgroundBatchTick,
} from './lib/server/commerceHandlers.ts';
import { handleAdmin } from './lib/server/adminHandlers.ts';
import {
  handleCatalog,
  handleContact,
  handleCronSync,
  handleGeo,
  handleNotifications,
} from './lib/server/siteHandlers.ts';
import type { ApiRequest, ApiResponse } from './lib/server/security.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const isProdEnv = process.env.NODE_ENV === 'production';
app.disable('x-powered-by');
app.set('trust proxy', 1);

const COMPRESSIBLE_CONTENT_TYPE_RE =
  /^(?:text\/|application\/(?:json|javascript|ecmascript|xml)|image\/svg\+xml)/i;

function compressResponseMiddleware(req: Request, res: Response, next: NextFunction): void {
  if (req.method === 'HEAD') {
    next();
    return;
  }
  const acceptEncoding = String(req.headers['accept-encoding'] || '');
  if (!/\bgzip\b/i.test(acceptEncoding)) {
    next();
    return;
  }

  const chunks: Buffer[] = [];
  let totalLength = 0;
  let bypassed = false;
  let ended = false;

  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);

  const shouldCompress = () => {
    if (res.getHeader('Content-Encoding')) return false;
    const ct = String(res.getHeader('Content-Type') || '');
    return COMPRESSIBLE_CONTENT_TYPE_RE.test(ct);
  };

  res.write = function (chunk: unknown, ...args: unknown[]): boolean {
    if (bypassed || ended) {
      return (origWrite as (...a: unknown[]) => boolean)(chunk, ...args);
    }
    const encoding = typeof args[0] === 'string' ? (args[0] as BufferEncoding) : 'utf8';
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), encoding);
    chunks.push(buf);
    totalLength += buf.length;
    if (totalLength > 2 * 1024 * 1024 || !shouldCompress()) {
      bypassed = true;
      for (const part of chunks) {
        (origWrite as (b: Buffer) => boolean)(part);
      }
      chunks.length = 0;
    }
    return true;
  } as Response['write'];

  res.end = function (chunk?: unknown, ...args: unknown[]): Response {
    if (ended) return res;
    ended = true;
    if (bypassed) {
      return (origEnd as (...a: unknown[]) => Response)(chunk, ...args);
    }
    if (chunk !== undefined && chunk !== null && typeof chunk !== 'function') {
      const encoding = typeof args[0] === 'string' ? (args[0] as BufferEncoding) : 'utf8';
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), encoding);
      chunks.push(buf);
      totalLength += buf.length;
    }
    const combined = Buffer.concat(chunks);
    chunks.length = 0;

    if (combined.length < 1024 || !shouldCompress()) {
      if (combined.length > 0) {
        return (origEnd as (b: Buffer) => Response)(combined);
      }
      return (origEnd as () => Response)();
    }

    zlib.gzip(combined, { level: zlib.constants.Z_BEST_SPEED }, (err, compressed) => {
      if (err || compressed.length >= combined.length) {
        (origEnd as (b: Buffer) => Response)(combined);
        return;
      }
      res.removeHeader('Content-Length');
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.setHeader('Content-Length', String(compressed.length));
      (origEnd as (b: Buffer) => Response)(compressed);
    });
    return res;
  } as Response['end'];

  next();
}

app.use(compressResponseMiddleware);

app.use((req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  if (isProdEnv) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains; preload');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' https://apis.google.com https://www.google.com/recaptcha/ https://www.gstatic.com/recaptcha/; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: https:; connect-src 'self' https://*.googleapis.com https://*.firebaseio.com https://*.gstatic.com https://famgateway.in https://*.google.com; frame-src 'self' https://*.firebaseapp.com https://accounts.google.com https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/; object-src 'none'; base-uri 'self';"
    );
  }
  if (req.path.startsWith('/api/') && !(req.method === 'GET' && req.path === '/api/catalog')) {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.setHeader('Pragma', 'no-cache');
  }
  next();
});

// Mount raw Buffer body parsing ONLY on the FamGateway webhook route BEFORE express.json(),
// so HMAC-SHA256 verification hashes the exact unmodified request bytes.
app.post(
  '/api/payments/famgateway/webhook',
  express.raw({ type: '*/*', limit: '64kb' }),
  (req: Request, res: Response) => {
    const apiReq = req as unknown as ApiRequest;
    if (Buffer.isBuffer(req.body)) {
      apiReq.rawBodyBuffer = req.body;
    }
    void handleFamGatewayWebhook(apiReq, res as unknown as ApiResponse);
  }
);

app.use(express.json({ limit: '64kb' }));
app.use(express.urlencoded({ extended: false, limit: '64kb' }));

app.get('/api/health', (req: Request, res: Response) => {
  handleHealth(req as unknown as ApiRequest, res as unknown as ApiResponse);
});

app.get('/api/payments/config', (req: Request, res: Response) => {
  handlePaymentsConfig(req as unknown as ApiRequest, res as unknown as ApiResponse);
});

app.post('/api/payments/qr/create', (req: Request, res: Response) => {
  void handleCreateQrOrder(req as unknown as ApiRequest, res as unknown as ApiResponse);
});

app.get('/api/payments/qr/status/:sessionId', (req: Request, res: Response) => {
  const sessionId = typeof req.params.sessionId === 'string' ? req.params.sessionId : '';
  void handleCheckQrStatus(req as unknown as ApiRequest, res as unknown as ApiResponse, sessionId);
});

app.get('/api/wallet/summary', (req: Request, res: Response) => {
  void handleWalletSummary(req as unknown as ApiRequest, res as unknown as ApiResponse);
});

app.post('/api/wallet/summary', (req: Request, res: Response) => {
  void handleWalletSummary(req as unknown as ApiRequest, res as unknown as ApiResponse);
});

app.get('/api/orders', (req: Request, res: Response) => {
  void handleOrders(req as unknown as ApiRequest, res as unknown as ApiResponse);
});

app.post('/api/orders', (req: Request, res: Response) => {
  void handleOrders(req as unknown as ApiRequest, res as unknown as ApiResponse);
});

app.get('/api/tickets', (req: Request, res: Response) => {
  void handleTickets(req as unknown as ApiRequest, res as unknown as ApiResponse);
});

app.post('/api/tickets', (req: Request, res: Response) => {
  void handleTickets(req as unknown as ApiRequest, res as unknown as ApiResponse);
});

app.get('/api/child-panels', (req: Request, res: Response) => {
  void handleChildPanels(req as unknown as ApiRequest, res as unknown as ApiResponse);
});

app.post('/api/child-panels', (req: Request, res: Response) => {
  void handleChildPanels(req as unknown as ApiRequest, res as unknown as ApiResponse);
});

app.post('/api/v2', (req: Request, res: Response) => {
  void handleApiV2(req as unknown as ApiRequest, res as unknown as ApiResponse);
});

app.get('/api/geo', (req: Request, res: Response) => {
  void handleGeo(req as unknown as ApiRequest, res as unknown as ApiResponse);
});

app.get('/api/catalog', (req: Request, res: Response) => {
  void handleCatalog(req as unknown as ApiRequest, res as unknown as ApiResponse);
});

app.post('/api/contact', (req: Request, res: Response) => {
  void handleContact(req as unknown as ApiRequest, res as unknown as ApiResponse);
});

app.get('/api/notifications', (req: Request, res: Response) => {
  void handleNotifications(req as unknown as ApiRequest, res as unknown as ApiResponse);
});

app.post('/api/notifications', (req: Request, res: Response) => {
  void handleNotifications(req as unknown as ApiRequest, res as unknown as ApiResponse);
});

app.all('/api/cron/sync-orders', (req: Request, res: Response) => {
  void handleCronSync(req as unknown as ApiRequest, res as unknown as ApiResponse);
});

app.all('/api/admin', (req: Request, res: Response) => {
  void handleAdmin(req as unknown as ApiRequest, res as unknown as ApiResponse);
});

app.all('/api/admin/:route', (req: Request, res: Response) => {
  const route = typeof req.params.route === 'string' ? req.params.route : '';
  void handleAdmin(req as unknown as ApiRequest, res as unknown as ApiResponse, route);
});

app.use('/api', (req: Request, res: Response, next: NextFunction) => {
  const pathOnly = req.originalUrl.split('?')[0];
  if (req.method === 'GET' && (pathOnly === '/api' || pathOnly === '/api/')) {
    next();
    return;
  }
  res.status(404).json({ error: 'API route not found.' });
});

app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
  const status =
    typeof err === 'object' && err !== null && 'status' in err && Number((err as { status?: number }).status) >= 400
      ? Number((err as { status?: number }).status)
      : 500;
  if (status >= 500) {
    console.error('Unhandled server error on', req.method, req.path);
  }
  if (res.headersSent) return;
  res.status(status).json({
    error: status === 400 ? 'Invalid request payload.' : 'Unable to process request right now.',
  });
});

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';
  const port = Number(process.env.PORT) || 3000;

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(
      '/assets',
      express.static(path.join(distDir, 'assets'), {
        maxAge: '365d',
        immutable: true,
      })
    );
    app.use(
      express.static(distDir, {
        setHeaders(res, filePath) {
          if (filePath.endsWith('index.html')) {
            res.setHeader('Cache-Control', 'no-cache, must-revalidate');
          } else {
            res.setHeader('Cache-Control', 'public, max-age=86400');
          }
        },
      })
    );
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API route not found.' });
        return;
      }
      res.setHeader('Cache-Control', 'no-cache, must-revalidate');
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`PulseSMM server listening on http://localhost:${port}`);
    if (process.env.DISABLE_BATCH_SCHEDULER !== 'true') {
      const tick = () => {
        void runBackgroundBatchTick().catch((err) => {
          console.error('[batch-scheduler] tick error:', err instanceof Error ? err.message : 'unknown');
        });
      };
      const initialTimer = setTimeout(tick, 10_000);
      initialTimer.unref?.();
      const intervalTimer = setInterval(tick, 60_000);
      intervalTimer.unref?.();
    }
  });
}

void startServer();
