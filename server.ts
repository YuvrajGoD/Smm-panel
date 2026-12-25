import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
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
} from './lib/server/commerceHandlers.ts';
import { handleAdmin } from './lib/server/adminHandlers.ts';
import {
  handleCatalog,
  handleContact,
  handleCronSync,
  handleNotifications,
} from './lib/server/siteHandlers.ts';
import type { ApiRequest, ApiResponse } from './lib/server/security.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const isProdEnv = process.env.NODE_ENV === 'production';
app.disable('x-powered-by');
app.set('trust proxy', 1);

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
  if (req.path.startsWith('/api/')) {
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
    app.use(express.static(distDir));
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API route not found.' });
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(port, '0.0.0.0', () => {
    console.log(`PulseSMM server listening on http://localhost:${port}`);
  });
}

void startServer();
