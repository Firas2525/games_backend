import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import morgan from 'morgan';
import path from 'path';
import { fileURLToPath } from 'url';

import authRoutes from './modules/auth/auth.routes.js';
import gamesRoutes from './modules/games/games.routes.js';
import usersRoutes from './modules/users/users.routes.js';
import productsRoutes from './modules/products/products.routes.js';
import bannersRoutes from './modules/banners/banners.routes.js';
import settingsRoutes from './modules/settings/settings.routes.js';
import ordersRoutes from './modules/orders/orders.routes.js';
import logsRoutes from './modules/logs/logs.routes.js';
import depositsRoutes from './modules/deposits/deposits.routes.js';
import notificationsRoutes from './modules/notifications/notifications.routes.js';
import favoritesRoutes from './modules/favorites/favorites.routes.js';
import salaryWithdrawalsRoutes from './modules/salary_withdrawals/salaryWithdrawal.routes.js';
import verificationRoutes from './modules/verification/verification.routes.js';
import competitionsRoutes from './modules/competitions/competitions.routes.js';
import partnerRoutes from './modules/partner/partner.routes.js';
import { auditLogMiddleware } from './middlewares/auditLog.middleware.js';
import { notFoundHandler, globalErrorHandler } from './middlewares/error.middleware.js';
import { ApiResponse } from './utils/apiResponse.js';
import { syncAllProducts } from './modules/products/products.service.js';

const app = express();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const publicPath = path.join(__dirname, '../public');

// Security and utility middlewares
app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors({ origin: '*' })); // Allows Flutter Web, Mobile, and Admin to connect
app.use(compression());
app.use(morgan('dev'));
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use(express.static(publicPath));

// Health Check endpoint (ideal for Render zero-downtime health checking)
app.get('/health', (req, res) => {
  return ApiResponse.success(res, { status: 'healthy', timestamp: new Date() }, 'API is up and running');
});

// Public Homepage (Landing Page)
app.get('/', (req, res) => {
  return res.sendFile(path.join(publicPath, 'index.html'));
});

// Dynamic Direct APK Download (Resolves MediaFire, Google Drive, Dropbox, or Direct APK on the fly)
let cachedDirectUrl = null;
let lastResolvedAt = 0;
let lastSourceUrl = null;

app.get('/download', async (req, res) => {
  try {
    let sourceUrl = 'https://www.mediafire.com/file/lunw62vyk7cay1r/SM+Store.apk/file';
    try {
      const { Settings } = await import('./modules/settings/settings.model.js');
      const settings = await Settings.findOne({ key: 'system_settings' }).lean();
      if (settings?.apkFileUrl && settings.apkFileUrl.trim().length > 0) {
        sourceUrl = settings.apkFileUrl.trim();
      } else if (settings?.appDownloadUrl && !settings.appDownloadUrl.includes('/download')) {
        sourceUrl = settings.appDownloadUrl.trim();
      }
    } catch (_) {}

    // Avoid self-redirect loop if sourceUrl accidentally points to this same endpoint
    if (sourceUrl.includes('/download') && !sourceUrl.includes('mediafire') && !sourceUrl.includes('drive.google')) {
      sourceUrl = 'https://www.mediafire.com/file/lunw62vyk7cay1r/SM+Store.apk/file';
    }

    // 1. If sourceUrl is already a direct APK link, redirect directly
    if (sourceUrl.toLowerCase().split('?')[0].endsWith('.apk')) {
      return res.redirect(sourceUrl);
    }

    const now = Date.now();
    // Cache the resolved direct link for 20 minutes (invalidated instantly if admin changes sourceUrl)
    if (cachedDirectUrl && sourceUrl === lastSourceUrl && now - lastResolvedAt < 20 * 60 * 1000) {
      return res.redirect(cachedDirectUrl);
    }

    // 2. Google Drive Direct Resolver
    if (sourceUrl.includes('drive.google.com')) {
      const driveMatch =
        sourceUrl.match(/\/d\/([a-zA-Z0-9_-]+)/) || sourceUrl.match(/id=([a-zA-Z0-9_-]+)/);
      if (driveMatch && driveMatch[1]) {
        const driveDirect = `https://drive.usercontent.google.com/download?id=${driveMatch[1]}&export=download&confirm=t`;
        cachedDirectUrl = driveDirect;
        lastSourceUrl = sourceUrl;
        lastResolvedAt = now;
        return res.redirect(cachedDirectUrl);
      }
    }

    // 3. Dropbox Direct Resolver
    if (sourceUrl.includes('dropbox.com')) {
      const dropboxDirect = sourceUrl.replace('dl=0', 'dl=1');
      return res.redirect(dropboxDirect);
    }

    // 4. Resolve MediaFire direct binary download link
    if (sourceUrl.includes('mediafire.com')) {
      try {
        const mfResponse = await fetch(sourceUrl, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
          },
        });
        const html = await mfResponse.text();
        const match =
          html.match(/href="(https:\/\/download[^"]+)"/i) ||
          html.match(/(https:\/\/download[0-9]*\.mediafire\.com\/[^\s"'>]+)/i);
        if (match && match[1]) {
          cachedDirectUrl = match[1];
          lastSourceUrl = sourceUrl;
          lastResolvedAt = now;
          return res.redirect(cachedDirectUrl);
        }
      } catch (_) {}
    }

    // Fallback: redirect directly to sourceUrl
    return res.redirect(sourceUrl);
  } catch (err) {
    return res.redirect('https://www.mediafire.com/file/lunw62vyk7cay1r/SM+Store.apk/file');
  }
});

app.get('/privacy', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  return res.status(200).send(
    '<!DOCTYPE html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>Privacy Policy - Games Store</title></head><body style="font-family:sans-serif;background:#0f172a;color:#fff;padding:40px;max-width:720px;margin:auto;line-height:1.7;"><h1>سياسة الخصوصية - Privacy Policy</h1><p>يستخدم تطبيق Games Store بيانات تسجيل الدخول عبر Google (الاسم والبريد الإلكتروني فقط) لإنشاء حساب المستخدم وتأمين عمليات الشحن الرقمي داخل التطبيق، ولا تتم مشاركة هذه البيانات مع أي طرف ثالث.</p></body></html>'
  );
});

// Outgoing IP diagnostic endpoint
app.get('/server-ip', async (req, res) => {
  try {
    const ipRes = await fetch('https://api.ipify.org?format=json');
    const data = await ipRes.json();
    return res.json(data);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

// Live test for Brand One Card integration
app.get('/test-brand', async (req, res) => {
  try {
    const token =
      process.env.BRAND1CARD_API_TOKEN ||
      '3cf13f069cf8786bc75ed75794641e9cf34e467f6fe6ed892a9ff227941ea0b8';
    const apiUrl =
      req.query.url ||
      process.env.BRAND1CARD_API_URL ||
      'https://api.brand-one-card.com/client/api/products';
    const ipRes = await fetch('https://api.ipify.org?format=json')
      .then((r) => r.json())
      .catch(() => ({ ip: 'unknown' }));

    const brandRes = await fetch(apiUrl, {
      headers: {
        'api-token': token,
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Accept: 'application/json',
      },
    });

    const status = brandRes.status;
    const bodyText = await brandRes.text();
    let bodyJson = null;
    try {
      bodyJson = JSON.parse(bodyText);
    } catch (_) {}

    return res.json({
      serverOutgoingIp: ipRes.ip,
      brandStatus: status,
      isOk: brandRes.ok,
      itemCount: Array.isArray(bodyJson) ? bodyJson.length : 0,
      sampleOrError: Array.isArray(bodyJson) ? bodyJson.slice(0, 2) : bodyJson || bodyText,
    });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
});

import { handleRoyaWebhook } from './modules/orders/orders.service.js';

// Dedicated Webhook endpoint for SW Games / Roya (Instant order completion and failure refunds)
app.all(['/roya_webhook', '/api/v1/orders/webhook/roya'], async (req, res) => {
  try {
    if (req.method === 'GET') {
      return res.status(200).json({
        ok: true,
        status: 'active',
        message: 'Roya Webhook endpoint is live and responding perfectly',
      });
    }
    const result = await handleRoyaWebhook(req.body);
    return res.status(200).json(result);
  } catch (err) {
    console.error('[Roya Webhook Error]:', err);
    return res.status(200).json({ ok: false, error: err.message });
  }
});

// Audit logging middleware for every API operation
app.use('/api/v1', auditLogMiddleware);

// Normalize duplicated /api/v1/api/v1 paths if any legacy/cached client calls them
app.use((req, res, next) => {
  if (req.url.startsWith('/api/v1/api/v1')) {
    req.url = req.url.replace('/api/v1/api/v1', '/api/v1');
  }
  next();
});

// API Routes (version 1)
app.use('/api/v1/auth', authRoutes);
app.use('/api/v1/games', gamesRoutes);
app.use('/api/v1/users', usersRoutes);
app.use('/api/v1/products', productsRoutes);
app.use('/api/v1/banners', bannersRoutes);
app.use('/api/v1/settings', settingsRoutes);
app.use('/api/v1/orders', ordersRoutes);
app.use('/api/v1/logs', logsRoutes);
app.use('/api/v1/deposits', depositsRoutes);
app.use('/api/v1/notifications', notificationsRoutes);
app.use('/api/v1/favorites', favoritesRoutes);
app.use('/api/v1/salary-withdrawals', salaryWithdrawalsRoutes);
app.use('/api/v1/verification', verificationRoutes);
app.use('/api/v1/competitions', competitionsRoutes);
app.use('/api/v1/partner', partnerRoutes);

// Error handlers
app.use(notFoundHandler);
app.use(globalErrorHandler);

export default app;
