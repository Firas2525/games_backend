import { ApiError } from '../../utils/apiError.js';
import { HTTP_STATUS } from '../../constants/httpStatusCodes.js';
import { User } from '../users/users.model.js';

// =====================================================================
// In-Memory Auth Cache (15s TTL) + Batched Usage Counter (30s Flush)
// Eliminates per-request MongoDB write amplification under API traffic.
// =====================================================================

const AUTH_CACHE_TTL_MS = 15 * 1000;
const USAGE_FLUSH_INTERVAL_MS = 30 * 1000;
const USAGE_FLUSH_BATCH_THRESHOLD = 25;

const authUserCache = new Map(); // apiKey -> { user, expiresAt }
const pendingUsageMap = new Map(); // userIdStr -> { count, lastUsedAt }
const rateLimitStore = new Map(); // bucketKey -> { count, resetAt }
const inFlightOrders = new Map(); // userIdStr -> number

const flushPendingUsage = async () => {
  if (pendingUsageMap.size === 0) return;
  const entries = Array.from(pendingUsageMap.entries());
  pendingUsageMap.clear();

  const ops = entries.map(([userId, data]) => ({
    updateOne: {
      filter: { _id: userId },
      update: {
        $inc: { apiRequestsCount: data.count },
        $set: { apiLastUsedAt: data.lastUsedAt },
      },
    },
  }));

  try {
    await User.bulkWrite(ops, { ordered: false });
  } catch (_) {
    // Non-critical usage stats; avoid crashing background timer
  }
};

// Periodic cleanup & batched DB flush (unref so tests/shutdown exit cleanly)
const maintenanceTimer = setInterval(() => {
  const now = Date.now();
  for (const [k, entry] of authUserCache.entries()) {
    if (now >= entry.expiresAt) authUserCache.delete(k);
  }
  for (const [k, entry] of rateLimitStore.entries()) {
    if (now >= entry.resetAt) rateLimitStore.delete(k);
  }
  flushPendingUsage();
}, USAGE_FLUSH_INTERVAL_MS);

if (typeof maintenanceTimer.unref === 'function') {
  maintenanceTimer.unref();
}

export const invalidatePartnerAuthCache = ({ apiKey = null, userId = null } = {}) => {
  if (apiKey) {
    authUserCache.delete(String(apiKey).trim());
  }
  if (userId) {
    const uid = String(userId);
    for (const [k, entry] of authUserCache.entries()) {
      if (String(entry.user?._id) === uid) {
        authUserCache.delete(k);
      }
    }
  }
};

const trackUsageBatched = (userId) => {
  const uid = String(userId);
  const prev = pendingUsageMap.get(uid) || { count: 0, lastUsedAt: new Date() };
  prev.count += 1;
  prev.lastUsedAt = new Date();
  pendingUsageMap.set(uid, prev);

  if (prev.count >= USAGE_FLUSH_BATCH_THRESHOLD) {
    const snapshot = pendingUsageMap.get(uid);
    pendingUsageMap.delete(uid);
    User.updateOne(
      { _id: userId },
      {
        $inc: { apiRequestsCount: snapshot.count },
        $set: { apiLastUsedAt: snapshot.lastUsedAt },
      }
    ).catch(() => {});
  }
};

/**
 * Per-user (or per-IP) sliding window rate limiter.
 */
export const rateLimitPartner = ({
  bucket = 'global',
  windowMs = 60 * 1000,
  max = 60,
  keyBy = 'user', // 'user' | 'ip'
} = {}) => {
  return (req, res, next) => {
    const now = Date.now();
    const actor =
      keyBy === 'ip'
        ? req.ip || req.headers['x-forwarded-for'] || 'unknown'
        : req.user?._id
          ? String(req.user._id)
          : req.ip || 'anonymous';

    const storeKey = `${bucket}:${actor}`;
    let entry = rateLimitStore.get(storeKey);
    if (!entry || now >= entry.resetAt) {
      entry = { count: 0, resetAt: now + windowMs };
    }
    entry.count += 1;
    rateLimitStore.set(storeKey, entry);

    const remaining = Math.max(0, max - entry.count);
    const resetSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));

    res.setHeader('X-RateLimit-Limit', String(max));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(resetSeconds));

    if (entry.count > max) {
      res.setHeader('Retry-After', String(resetSeconds));
      return next(
        new ApiError(
          `تم تجاوز الحد المسموح للطلبات (${max} طلب / ${Math.round(windowMs / 1000)} ثانية). يرجى المحاولة بعد ${resetSeconds} ثانية.`,
          HTTP_STATUS.TOO_MANY_REQUESTS || 429
        )
      );
    }

    return next();
  };
};

/**
 * Prevents a single partner account from opening too many parallel purchase requests.
 */
export const limitConcurrentPartnerOrders = (maxConcurrent = 3) => {
  return (req, res, next) => {
    const uid = req.user?._id ? String(req.user._id) : null;
    if (!uid) return next();

    const active = inFlightOrders.get(uid) || 0;
    if (active >= maxConcurrent) {
      return next(
        new ApiError(
          `يوجد ${active} طلبات قيد المعالجة المتزامنة لحسابك حالياً، يرجى الانتظار لحين اكتمال أحدها.`,
          HTTP_STATUS.TOO_MANY_REQUESTS || 429
        )
      );
    }

    inFlightOrders.set(uid, active + 1);
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const current = inFlightOrders.get(uid) || 1;
      if (current <= 1) {
        inFlightOrders.delete(uid);
      } else {
        inFlightOrders.set(uid, current - 1);
      }
    };

    res.on('finish', release);
    res.on('close', release);
    return next();
  };
};

/**
 * Authenticates external reseller/partner requests using the user's API key.
 * Accepts key via:
 *  - Header: x-api-key
 *  - Header: api-key
 *  - Header: Authorization: Bearer <apiKey>
 *  - Query or Body: apiKey
 */
export const authenticateApiKey = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    const bearerKey =
      authHeader && /^Bearer\s+/i.test(authHeader)
        ? authHeader.replace(/^Bearer\s+/i, '').trim()
        : '';

    const rawKey =
      req.headers['x-api-key'] ||
      req.headers['api-key'] ||
      bearerKey ||
      req.query?.apiKey ||
      req.body?.apiKey ||
      '';

    const apiKey = String(rawKey).trim();
    if (!apiKey) {
      throw new ApiError(
        'مفتاح API مطلوب. يرجى إرسال المفتاح في الهيدر x-api-key',
        HTTP_STATUS.UNAUTHORIZED
      );
    }

    // Basic format sanity check before querying DB
    if (apiKey.length < 16 || apiKey.length > 128) {
      throw new ApiError('مفتاح API غير صالح', HTTP_STATUS.UNAUTHORIZED);
    }

    const now = Date.now();
    const cached = authUserCache.get(apiKey);
    let user = cached && now < cached.expiresAt ? cached.user : null;

    if (!user) {
      user = await User.findOne({ apiKey })
        .select(
          '_id name email userCode currency balance coins customProfitPercentage isActive apiAccessStatus'
        )
        .lean();

      if (!user) {
        throw new ApiError('مفتاح API غير صالح', HTTP_STATUS.UNAUTHORIZED);
      }

      authUserCache.set(apiKey, {
        user,
        expiresAt: now + AUTH_CACHE_TTL_MS,
      });
    }

    if (!user.isActive) {
      invalidatePartnerAuthCache({ apiKey });
      throw new ApiError('الحساب غير نشط حالياً', HTTP_STATUS.FORBIDDEN);
    }

    if (user.apiAccessStatus !== 'approved') {
      invalidatePartnerAuthCache({ apiKey });
      throw new ApiError(
        'صلاحية الـ API غير مفعّلة أو موقوفة من الإدارة',
        HTTP_STATUS.FORBIDDEN
      );
    }

    // Batched non-blocking usage tracking (eliminates per-request DB writes)
    trackUsageBatched(user._id);

    req.user = user;
    req.apiKey = apiKey;
    next();
  } catch (error) {
    next(error);
  }
};
