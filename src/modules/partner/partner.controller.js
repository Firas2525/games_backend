import crypto from 'crypto';
import mongoose from 'mongoose';
import { User } from '../users/users.model.js';
import { Order } from '../orders/orders.model.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiResponse } from '../../utils/apiResponse.js';
import { ApiError } from '../../utils/apiError.js';
import { HTTP_STATUS } from '../../constants/httpStatusCodes.js';
import { serverCache } from '../../utils/memoryCache.js';
import * as productsService from '../products/products.service.js';
import * as ordersService from '../orders/orders.service.js';
import { sendAdminNotification, sendDirectUserNotification } from '../../config/firebaseAdmin.js';
import { invalidatePartnerAuthCache } from './partner.middleware.js';

const generateUniqueApiKey = async () => {
  for (let i = 0; i < 10; i++) {
    const key = `gsm_live_${crypto.randomBytes(20).toString('hex')}`;
    const existing = await User.findOne({ apiKey: key }).select('_id').lean();
    if (!existing) return key;
  }
  return `gsm_live_${crypto.randomBytes(24).toString('hex')}`;
};

const getPublicBaseUrl = (req) => {
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'https';
  const host = req.get('host') || 'games-backend-c0h7.onrender.com';
  return `${proto}://${host}/api/v1/partner`;
};

const extractUserCustomProfit = (user) => {
  if (user?.customProfitPercentage !== undefined && user?.customProfitPercentage !== null) {
    return Number(user.customProfitPercentage);
  }
  return null;
};

// =====================================================================
// Provider Confidentiality & Privacy Sanitizers
// Ensures NO upstream provider names, IDs, domains, or raw payloads
// ever leak in any Partner API response.
// =====================================================================

const MEDIA_SECRET_KEY = crypto
  .createHash('sha256')
  .update(
    process.env.JWT_SECRET ||
      process.env.PARTNER_MEDIA_SECRET ||
      'gold_sm_partner_media_secret_v1'
  )
  .digest();

const UPSTREAM_HOST_REGEX =
  /(sw-games\.net|sw-games|brand-one-card\.com|brand1-card\.com|brand1card|auto1card\.com|auto1card|syria-card|syriacard|znet\.tr|127\.0\.0\.1:8000)/i;

const PROVIDER_URL_REGEX =
  /https?:\/\/[^\s"'<>]*?(?:sw-games\.net|brand-one-card\.com|brand1-card\.com|auto1card\.com|syria-card|znet\.tr)[^\s"'<>]*/gi;

const PROVIDER_KEYWORD_REGEX =
  /(\u0631\u0624\u064a\u0627\s*\u062f\u0648\u0644\u0627\u0631|\u0631\u0624\u064a\u0627\s*\u0644\u064a\u0631\u0629|\u0623\u0644\u0639\u0627\u0628\s*\u0631\u0624\u064a\u0627|\u0631\u0624\u064a\u0627|\u0628\u0631\u0627\u0646\u062f\s*\u0648\u0646\s*\u0643\u0627\u0631\u062f|\u0633\u064a\u0631\u064a\u0627\s*\u0643\u0627\u0631\u062f|\u0645\u0632\u0648\u062f\u064a\s*\u0627\u0644\u062e\u0627\u0635|sw-games(?:\.net)?|sw_games|roya_usd|roya_syp|roya|brand-one-card(?:\.com)?|brand1-card(?:\.com)?|brand1card|brand\s+one\s+card|auto1card|syria_card|syriacard|syria\s+card)/gi;

const scrubProviderText = (val, { emptyOnMatch = false } = {}) => {
  if (val === null || val === undefined) return '';
  let text = String(val);
  if (!text) return '';

  text = text.replace(PROVIDER_URL_REGEX, emptyOnMatch ? '' : '[link]');
  text = text.replace(PROVIDER_KEYWORD_REGEX, emptyOnMatch ? '' : 'المتجر');
  text = text.replace(/\s{2,}/g, ' ').trim();
  return text;
};

const encryptMediaToken = (targetUrl) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', MEDIA_SECRET_KEY, iv);
  const encrypted = Buffer.concat([
    cipher.update(String(targetUrl), 'utf8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([iv, authTag, encrypted]).toString('base64url');
};

const decryptMediaToken = (token) => {
  const raw = Buffer.from(String(token || ''), 'base64url');
  if (raw.length < 29) {
    throw new Error('Invalid media token');
  }
  const iv = raw.subarray(0, 12);
  const authTag = raw.subarray(12, 28);
  const ciphertext = raw.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', MEDIA_SECRET_KEY, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return decrypted.toString('utf8');
};

const maskProviderImageUrl = (url, req) => {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:image/')) return trimmed;

  if (UPSTREAM_HOST_REGEX.test(trimmed)) {
    try {
      const token = encryptMediaToken(trimmed);
      return `${getPublicBaseUrl(req)}/media/${token}`;
    } catch (_) {
      return '';
    }
  }
  return trimmed;
};

const sanitizeProductForPartner = (p, req) => {
  if (!p || typeof p !== 'object') return p;
  const rawName = scrubProviderText(p.name || '', { emptyOnMatch: true });
  const rawCat = scrubProviderText(p.category || '', { emptyOnMatch: true });
  const rawSubCat = scrubProviderText(p.subCategoryName || '', { emptyOnMatch: true });

  return {
    id: String(p.id || p._id || ''),
    name: rawName || scrubProviderText(p.name || ''),
    category: rawCat || rawSubCat || rawName || '',
    mainCategory: p.mainCategory || '',
    subCategoryId: p.subCategoryId ? String(p.subCategoryId) : null,
    subCategoryName: rawSubCat,
    image: maskProviderImageUrl(p.image || '', req),
    price: Number(p.price ?? p.sellingPrice ?? 0),
    priceBeforeDiscount:
      p.priceBeforeDiscount !== null && p.priceBeforeDiscount !== undefined
        ? Number(p.priceBeforeDiscount)
        : null,
    discountPercent: Number(p.discountPercent || 0),
    currency: p.currency || '$',
    isAvailable: p.isAvailable !== false,
    minCount: p.minCount ?? 1,
    maxCount: p.maxCount ?? null,
    qtyValues: Array.isArray(p.qtyValues) ? p.qtyValues : null,
    isExchange: Boolean(p.isExchange),
    exchangeUnitName: scrubProviderText(p.exchangeUnitName || ''),
    unitsPerDollar: Number(p.unitsPerDollar || 1),
    requiredFields: Array.isArray(p.requiredFields)
      ? p.requiredFields.map((f) => ({
          name: f?.name || '',
          label: scrubProviderText(f?.label || f?.name || ''),
          type: f?.type || 'text',
          placeholder: scrubProviderText(f?.placeholder || ''),
          required: f?.required !== false,
        }))
      : [],
  };
};

const sanitizePackageForPartner = (pkg, parentProductId = '', hasSharedProductIds = false) => {
  if (!pkg || typeof pkg !== 'object') return pkg;
  const ownProdId = pkg.productId ? String(pkg.productId) : '';

  return {
    id: hasSharedProductIds ? String(pkg.id || ownProdId || '') : (ownProdId || String(parentProductId || '')),
    productId: ownProdId || String(parentProductId || ''),
    name: scrubProviderText(pkg.name || '', { emptyOnMatch: true }) || scrubProviderText(pkg.name || ''),
    description: scrubProviderText(pkg.description || '', { emptyOnMatch: true }),
    price: Number(pkg.price ?? 0),
    priceBeforeDiscount:
      pkg.priceBeforeDiscount !== null && pkg.priceBeforeDiscount !== undefined
        ? Number(pkg.priceBeforeDiscount)
        : null,
    discountPercent: Number(pkg.discountPercent || 0),
    currency: pkg.currency || '$',
    params: Array.isArray(pkg.params) ? pkg.params.map((prm) => scrubProviderText(prm)) : [],
    categoryName: scrubProviderText(pkg.categoryName || '', { emptyOnMatch: true }),
    available: pkg.available !== false,
    minCount: pkg.minCount ?? 1,
    maxCount: pkg.maxCount ?? null,
    qtyValues: Array.isArray(pkg.qtyValues) ? pkg.qtyValues : null,
  };
};

const sanitizeSubCategoryForPartner = (sc, req, includeProducts = false) => {
  if (!sc || typeof sc !== 'object') return sc;
  const base = {
    id: String(sc.id || sc._id || ''),
    name: scrubProviderText(sc.name || '', { emptyOnMatch: true }) || sc.name || '',
    mainCategory: sc.mainCategory || '',
    parentId: sc.parentId ? String(sc.parentId) : null,
    imageUrl: maskProviderImageUrl(sc.imageUrl || '', req),
    productCount: Number(sc.productCount ?? sc.totalProductCount ?? 0),
    directCount: Number(sc.directCount || 0),
    totalProductCount: Number(sc.totalProductCount || 0),
    childCount: Number(sc.childCount || 0),
    isEmpty: Boolean(sc.isEmpty),
    startingPrice: Number(sc.startingPrice || 0),
    currency: sc.currency || '$',
  };

  if (includeProducts) {
    base.products = Array.isArray(sc.products)
      ? sc.products.map((p) => sanitizeProductForPartner(p, req))
      : [];
  }

  return base;
};

const sanitizeCategoryForPartner = (cat, req) => {
  if (!cat || typeof cat !== 'object') return cat;
  return {
    id: String(cat.id || cat._id || ''),
    key: cat.key || '',
    title: scrubProviderText(cat.title || ''),
    subtitle: scrubProviderText(cat.subtitle || ''),
    icon: cat.icon || '',
    color: cat.color || '',
    imageUrl: maskProviderImageUrl(cat.imageUrl || '', req),
    sortOrder: Number(cat.sortOrder || 0),
    productCount: Number(cat.productCount || 0),
  };
};

const sanitizeOrderForPartner = (o, req) => {
  if (!o || typeof o !== 'object') return o;
  const rawImages = Array.isArray(o.responseImages) ? o.responseImages : [];

  return {
    id: String(o.id || o._id || ''),
    orderId: o.orderId || '',
    productId: o.productId?._id ? String(o.productId._id) : o.productId ? String(o.productId) : null,
    productName: scrubProviderText(o.productName || ''),
    category: scrubProviderText(o.category || '', { emptyOnMatch: true }),
    status: o.status || 'processing',
    refunded: Boolean(o.refunded),
    quantity: Number(o.quantity) || 1,
    price: Number(o.userPrice ?? o.price ?? 0),
    unitPrice: o.unitPrice !== undefined ? Number(o.unitPrice) : undefined,
    currency: o.currency || '$',
    targetId: o.targetId || '',
    extraFields: o.extraFields || {},
    deliveryDetails: scrubProviderText(o.deliveryDetails || ''),
    responseImages: rawImages.map((img) => maskProviderImageUrl(img, req)).filter(Boolean),
    failureReason: scrubProviderText(o.failureReason || ''),
    executionDurationText: o.executionDurationText || '',
    completedAt: o.completedAt || null,
    createdAt: o.createdAt || null,
  };
};

// =====================================================================
// 1. User App Management Endpoints (JWT Authenticated)
// =====================================================================

export const getMyApiStatus = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id)
    .select(
      'apiAccessStatus apiKey apiRequestNote apiRejectionReason apiRequestedAt apiApprovedAt apiLastUsedAt apiRequestsCount currency customProfitPercentage'
    )
    .lean();
  if (!user) {
    throw new ApiError('المستخدم غير موجود', HTTP_STATUS.NOT_FOUND);
  }

  const status = user.apiAccessStatus || 'none';
  const isApproved = status === 'approved' && Boolean(user.apiKey);
  const baseUrl = getPublicBaseUrl(req);

  return ApiResponse.success(
    res,
    {
      status,
      apiKey: isApproved ? user.apiKey : null,
      requestNote: user.apiRequestNote || '',
      rejectionReason: user.apiRejectionReason || '',
      requestedAt: user.apiRequestedAt || null,
      approvedAt: user.apiApprovedAt || null,
      lastUsedAt: user.apiLastUsedAt || null,
      requestsCount: Number(user.apiRequestsCount || 0),
      currency: user.currency || 'USD',
      customProfitPercentage:
        user.customProfitPercentage !== undefined && user.customProfitPercentage !== null
          ? Number(user.customProfitPercentage)
          : null,
      baseUrl,
    },
    'تم جلب حالة الربط البرمجي بنجاح'
  );
});

export const requestApiAccess = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id);
  if (!user) {
    throw new ApiError('المستخدم غير موجود', HTTP_STATUS.NOT_FOUND);
  }

  if (user.apiAccessStatus === 'pending') {
    throw new ApiError('لديك طلب تفعيل API قيد المراجعة بالفعل ⏳', HTTP_STATUS.BAD_REQUEST);
  }
  if (user.apiAccessStatus === 'approved' && user.apiKey) {
    throw new ApiError('خدمة الـ API مفعّلة لديك بالفعل ✅', HTTP_STATUS.BAD_REQUEST);
  }

  const note = req.body?.note ? String(req.body.note).trim().slice(0, 400) : '';
  user.apiAccessStatus = 'pending';
  user.apiRequestNote = note;
  user.apiRejectionReason = '';
  user.apiRequestedAt = new Date();
  await user.save();

  sendAdminNotification({
    title: 'طلب تفعيل API جديد 🔌',
    body: `طلب المستخدم ${user.name || user.email} تفعيل الربط البرمجي (API).`,
    data: {
      type: 'api_request',
      userId: String(user._id),
    },
  }).catch(() => {});

  return ApiResponse.success(
    res,
    {
      status: user.apiAccessStatus,
      requestNote: user.apiRequestNote,
      requestedAt: user.apiRequestedAt,
    },
    'تم إرسال طلب تفعيل الـ API للإدارة بنجاح، سيتم إشعارك فور الموافقة'
  );
});

export const regenerateMyApiKey = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id);
  if (!user) {
    throw new ApiError('المستخدم غير موجود', HTTP_STATUS.NOT_FOUND);
  }

  if (user.apiAccessStatus !== 'approved') {
    throw new ApiError('صلاحية الـ API غير مفعّلة لديك حالياً', HTTP_STATUS.FORBIDDEN);
  }

  const oldKey = user.apiKey;
  const newKey = await generateUniqueApiKey();
  user.apiKey = newKey;
  await user.save();
  invalidatePartnerAuthCache({ apiKey: oldKey, userId: user._id });

  return ApiResponse.success(
    res,
    {
      apiKey: newKey,
      status: user.apiAccessStatus,
    },
    'تم توليد مفتاح API جديد بنجاح 🔑'
  );
});

// =====================================================================
// 2. Admin Management Endpoints (JWT + Admin Role)
// =====================================================================

export const getAdminApiRequests = asyncHandler(async (req, res) => {
  const { status = 'all', search = '' } = req.query;

  const baseFilter = {
    apiAccessStatus: { $in: ['pending', 'approved', 'rejected', 'revoked'] },
  };

  const filter = { ...baseFilter };
  if (status && status !== 'all') {
    filter.apiAccessStatus = status;
  }

  if (search && String(search).trim()) {
    const s = String(search).trim().slice(0, 80);
    filter.$or = [
      { name: { $regex: s, $options: 'i' } },
      { email: { $regex: s, $options: 'i' } },
      { userCode: { $regex: s, $options: 'i' } },
      { phone: { $regex: s, $options: 'i' } },
    ];
  }

  const [users, countsAgg] = await Promise.all([
    User.find(filter)
      .select(
        'name email phone userCode balance currency customProfitPercentage isActive apiAccessStatus apiKey apiRequestNote apiRejectionReason apiRequestedAt apiApprovedAt apiLastUsedAt apiRequestsCount'
      )
      .sort({ apiRequestedAt: -1, updatedAt: -1 })
      .lean(),
    User.aggregate([
      { $match: baseFilter },
      { $group: { _id: '$apiAccessStatus', count: { $sum: 1 } } },
    ]),
  ]);

  const counts = {
    all: 0,
    pending: 0,
    approved: 0,
    rejected: 0,
    revoked: 0,
  };
  for (const c of countsAgg) {
    if (c._id && counts[c._id] !== undefined) {
      counts[c._id] = c.count;
      counts.all += c.count;
    }
  }

  const formatted = users.map((u) => ({
    id: String(u._id),
    name: u.name || 'مستخدم',
    email: u.email || '',
    phone: u.phone || '',
    userCode: u.userCode || String(u._id).slice(-6),
    balance: Number(u.balance || 0),
    currency: u.currency || 'USD',
    customProfitPercentage:
      u.customProfitPercentage !== undefined && u.customProfitPercentage !== null
        ? Number(u.customProfitPercentage)
        : null,
    isActive: Boolean(u.isActive),
    apiAccessStatus: u.apiAccessStatus || 'none',
    apiKey: u.apiAccessStatus === 'approved' ? (u.apiKey || '') : '',
    apiRequestNote: u.apiRequestNote || '',
    apiRejectionReason: u.apiRejectionReason || '',
    apiRequestedAt: u.apiRequestedAt || null,
    apiApprovedAt: u.apiApprovedAt || null,
    apiLastUsedAt: u.apiLastUsedAt || null,
    apiRequestsCount: Number(u.apiRequestsCount || 0),
  }));

  return ApiResponse.success(
    res,
    {
      requests: formatted,
      counts,
    },
    'تم جلب طلبات الـ API بنجاح'
  );
});

export const approveApiRequest = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  const user = await User.findById(userId);
  if (!user) {
    throw new ApiError('المستخدم غير موجود', HTTP_STATUS.NOT_FOUND);
  }

  const oldKey = user.apiKey;
  const regenerate = req.body?.regenerate === true;
  if (!user.apiKey || regenerate) {
    user.apiKey = await generateUniqueApiKey();
  }
  user.apiAccessStatus = 'approved';
  user.apiApprovedAt = new Date();
  user.apiRejectionReason = '';
  await user.save();
  invalidatePartnerAuthCache({ apiKey: oldKey, userId: user._id });

  sendDirectUserNotification(user._id, {
    title: 'تمت الموافقة على طلب الـ API ✅',
    body: 'تم تفعيل خدمة الربط البرمجي (API) لحسابك وتوليد مفتاحك الخاص. يمكنك الآن الدخول إلى قسم API من القائمة الجانبية.',
    data: {
      type: 'api_approved',
    },
  }).catch(() => {});

  return ApiResponse.success(
    res,
    {
      userId: String(user._id),
      apiAccessStatus: user.apiAccessStatus,
      apiKey: user.apiKey,
      apiApprovedAt: user.apiApprovedAt,
    },
    'تمت الموافقة وتفعيل مفتاح API للمستخدم بنجاح ✅'
  );
});

export const rejectApiRequest = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  const user = await User.findById(userId);
  if (!user) {
    throw new ApiError('المستخدم غير موجود', HTTP_STATUS.NOT_FOUND);
  }

  const oldKey = user.apiKey;
  const reason = req.body?.reason ? String(req.body.reason).trim() : '';
  user.apiAccessStatus = 'rejected';
  user.apiKey = null;
  user.apiRejectionReason = reason;
  await user.save();
  invalidatePartnerAuthCache({ apiKey: oldKey, userId: user._id });

  sendDirectUserNotification(user._id, {
    title: 'تحديث طلب الـ API',
    body: reason
      ? `لم تتم الموافقة على طلب تفعيل الـ API. السبب: ${reason}`
      : 'لم تتم الموافقة على طلب تفعيل الـ API حالياً.',
    data: {
      type: 'api_rejected',
    },
  }).catch(() => {});

  return ApiResponse.success(
    res,
    {
      userId: String(user._id),
      apiAccessStatus: user.apiAccessStatus,
      apiRejectionReason: user.apiRejectionReason,
    },
    'تم رفض طلب الـ API'
  );
});

export const revokeApiRequest = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  const user = await User.findById(userId);
  if (!user) {
    throw new ApiError('المستخدم غير موجود', HTTP_STATUS.NOT_FOUND);
  }

  const oldKey = user.apiKey;
  const reason = req.body?.reason ? String(req.body.reason).trim() : 'تم إيقاف الصلاحية من قبل الإدارة';
  user.apiAccessStatus = 'revoked';
  user.apiKey = null;
  user.apiRejectionReason = reason;
  await user.save();
  invalidatePartnerAuthCache({ apiKey: oldKey, userId: user._id });

  sendDirectUserNotification(user._id, {
    title: 'إيقاف خدمة الـ API ⚠️',
    body: reason,
    data: {
      type: 'api_revoked',
    },
  }).catch(() => {});

  return ApiResponse.success(
    res,
    {
      userId: String(user._id),
      apiAccessStatus: user.apiAccessStatus,
      apiRejectionReason: user.apiRejectionReason,
    },
    'تم إيقاف صلاحية الـ API للمستخدم بنجاح'
  );
});

export const adminRegenerateApiKey = asyncHandler(async (req, res) => {
  const { userId } = req.params;
  const user = await User.findById(userId);
  if (!user) {
    throw new ApiError('المستخدم غير موجود', HTTP_STATUS.NOT_FOUND);
  }

  const oldKey = user.apiKey;
  const newKey = await generateUniqueApiKey();
  user.apiKey = newKey;
  user.apiAccessStatus = 'approved';
  user.apiApprovedAt = user.apiApprovedAt || new Date();
  user.apiRejectionReason = '';
  await user.save();
  invalidatePartnerAuthCache({ apiKey: oldKey, userId: user._id });

  sendDirectUserNotification(user._id, {
    title: 'تحديث مفتاح الـ API 🔑',
    body: 'تم توليد مفتاح API جديد لحسابك من قبل الإدارة. يرجى استخدام المفتاح الجديد في قسم API.',
    data: {
      type: 'api_key_regenerated',
    },
  }).catch(() => {});

  return ApiResponse.success(
    res,
    {
      userId: String(user._id),
      apiKey: newKey,
      apiAccessStatus: user.apiAccessStatus,
    },
    'تم تجديد مفتاح API للمستخدم بنجاح 🔑'
  );
});

// =====================================================================
// 3. External Partner / Developer APIs (API-Key Authenticated)
//    All prices, currencies, custom profit percentages, and orders
//    strictly run as THIS authenticated user, with ZERO upstream provider
//    disclosure and strict per-user caching + rate-limiting.
// =====================================================================

export const streamPartnerMedia = asyncHandler(async (req, res) => {
  let targetUrl;
  try {
    targetUrl = decryptMediaToken(req.params.token);
  } catch (_) {
    throw new ApiError('Media not found', HTTP_STATUS.NOT_FOUND);
  }

  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch (_) {
    throw new ApiError('Invalid media URL', HTTP_STATUS.BAD_REQUEST);
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new ApiError('Forbidden media protocol', HTTP_STATUS.FORBIDDEN);
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const upstream = await fetch(parsed.toString(), {
      signal: controller.signal,
      headers: {
        Accept: 'image/*,*/*;q=0.8',
      },
    });
    clearTimeout(timeout);

    if (!upstream.ok) {
      throw new ApiError('Media unavailable', HTTP_STATUS.NOT_FOUND);
    }

    const contentType = String(upstream.headers.get('content-type') || '').toLowerCase();
    if (!contentType.startsWith('image/')) {
      throw new ApiError('Unsupported media type', HTTP_STATUS.UNPROCESSABLE_ENTITY);
    }

    const arrayBuf = await upstream.arrayBuffer();
    if (arrayBuf.byteLength > 5 * 1024 * 1024) {
      throw new ApiError('Media exceeds size limit', HTTP_STATUS.PAYLOAD_TOO_LARGE);
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.status(200).send(Buffer.from(arrayBuf));
  } catch (err) {
    clearTimeout(timeout);
    if (err instanceof ApiError) throw err;
    throw new ApiError('Media fetch failed', HTTP_STATUS.BAD_GATEWAY);
  }
});

export const getPartnerProfile = asyncHandler(async (req, res) => {
  const u = await User.findById(req.user._id)
    .select('userCode name email currency balance coins')
    .lean();

  if (!u) {
    throw new ApiError('المستخدم غير موجود', HTTP_STATUS.NOT_FOUND);
  }

  return ApiResponse.success(
    res,
    {
      userCode: u.userCode || String(u._id).slice(-6),
      name: u.name || '',
      email: u.email || '',
      currency: u.currency || 'USD',
      balance: Number(u.balance || 0),
      coins: Number(u.coins || 0),
    },
    'Account profile retrieved successfully'
  );
});

export const getPartnerCategories = asyncHandler(async (req, res) => {
  const userCurrency = req.user.currency || 'USD';
  const userCustomProfit = extractUserCustomProfit(req.user);
  const includeSubCategories = req.query.includeSubCategories === 'true';
  const includeProducts = req.query.includeProducts === 'true';

  const cacheKey = `partner_cats_${userCurrency}_${userCustomProfit ?? 'std'}_sub${includeSubCategories}_prod${includeProducts}`;
  const cached = serverCache.get(cacheKey);
  if (cached) {
    return ApiResponse.success(res, { categories: cached }, 'Categories fetched successfully');
  }

  const categories = await productsService.getAllCategories(userCurrency, false);

  if (includeSubCategories && Array.isArray(categories) && categories.length > 0) {
    const subResults = await Promise.all(
      categories.map((cat) =>
        productsService
          .getSubCategories(cat.key, userCurrency, 'root', false, userCustomProfit)
          .catch(() => [])
      )
    );
    const enriched = categories.map((cat, idx) => ({
      ...sanitizeCategoryForPartner(cat, req),
      subCategories: (subResults[idx] || []).map((sc) =>
        sanitizeSubCategoryForPartner(sc, req, includeProducts)
      ),
    }));
    serverCache.set(cacheKey, enriched, 90);
    return ApiResponse.success(res, { categories: enriched }, 'Categories fetched successfully');
  }

  const sanitizedCats = (categories || []).map((cat) => sanitizeCategoryForPartner(cat, req));
  serverCache.set(cacheKey, sanitizedCats, 90);
  return ApiResponse.success(res, { categories: sanitizedCats }, 'Categories fetched successfully');
});

export const getPartnerSubCategories = asyncHandler(async (req, res) => {
  const userCurrency = req.user.currency || 'USD';
  const userCustomProfit = extractUserCustomProfit(req.user);
  const mainCategory = req.query.mainCategory || '';
  const parentId = req.query.parentId || 'root';
  const includeProducts = req.query.includeProducts !== 'false';

  const cacheKey = `partner_subcats_${mainCategory}_${parentId}_${userCurrency}_${userCustomProfit ?? 'std'}_prod${includeProducts}`;
  const cached = serverCache.get(cacheKey);
  if (cached) {
    return ApiResponse.success(res, { subCategories: cached }, 'Subcategories fetched successfully');
  }

  const subs = await productsService.getSubCategories(
    mainCategory || undefined,
    userCurrency,
    parentId,
    false,
    userCustomProfit
  );
  const sanitized = (subs || []).map((sc) =>
    sanitizeSubCategoryForPartner(sc, req, includeProducts)
  );
  serverCache.set(cacheKey, sanitized, 90);
  return ApiResponse.success(res, { subCategories: sanitized }, 'Subcategories fetched successfully');
});

export const getPartnerProducts = asyncHandler(async (req, res) => {
  const userCurrency = req.user.currency || 'USD';
  const userCustomProfit = extractUserCustomProfit(req.user);

  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.max(1, Math.min(parseInt(req.query.limit, 10) || 100, 200));
  const safeSearch = req.query.search ? String(req.query.search).trim().slice(0, 80) : '';

  const cacheKey = `partner_prods_${userCurrency}_${userCustomProfit ?? 'std'}_mc${req.query.mainCategory || ''}_sc${req.query.subCategoryId || ''}_c${req.query.category || ''}_q${safeSearch.toLowerCase()}_p${page}_l${limit}`;
  const cached = serverCache.get(cacheKey);
  if (cached) {
    return ApiResponse.success(res, cached, 'Products fetched successfully');
  }

  const serviceQuery = {
    mainCategory: req.query.mainCategory,
    subCategoryId: req.query.subCategoryId,
    category: req.query.category,
    search: safeSearch || undefined,
    limit: 500, // bounded slice before pagination
  };

  const result = await productsService.getUserProducts(serviceQuery, userCurrency, userCustomProfit);
  const allProducts = Array.isArray(result.products) ? result.products : [];
  const total = allProducts.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const startIdx = (page - 1) * limit;
  const slice = allProducts.slice(startIdx, startIdx + limit);

  const sanitizedProducts = slice.map((p) => sanitizeProductForPartner(p, req));
  const sanitizedCategories = Array.from(
    new Set(sanitizedProducts.map((p) => p.category).filter(Boolean))
  );

  const payload = {
    currency: userCurrency,
    page,
    limit,
    total,
    totalPages,
    hasMore: startIdx + slice.length < total,
    categories: sanitizedCategories,
    products: sanitizedProducts,
  };

  serverCache.set(cacheKey, payload, safeSearch ? 20 : 90);
  return ApiResponse.success(res, payload, 'Products fetched successfully');
});

export const getPartnerProductById = asyncHandler(async (req, res) => {
  const rawId = String(req.params.id || '').trim();
  if (!rawId) {
    throw new ApiError('معرّف المنتج مطلوب', HTTP_STATUS.BAD_REQUEST);
  }

  // Strictly lookup by internal Mongo ID so external provider IDs cannot be probed
  if (!mongoose.isValidObjectId(rawId)) {
    throw new ApiError('المنتج غير موجود', HTTP_STATUS.NOT_FOUND);
  }

  const userCurrency = req.user.currency || 'USD';
  const userCustomProfit = extractUserCustomProfit(req.user);

  const cacheKey = `partner_prod_detail_${rawId}_${userCurrency}_${userCustomProfit ?? 'std'}`;
  const cached = serverCache.get(cacheKey);
  if (cached) {
    return ApiResponse.success(res, cached, 'Product details fetched successfully');
  }

  let details;
  try {
    details = await productsService.getProductDetails(rawId, userCurrency, userCustomProfit);
  } catch (err) {
    if (err instanceof ApiError) {
      throw new ApiError(scrubProviderText(err.message), err.statusCode);
    }
    throw err;
  }

  if (!details?.product || details.product.isVisible === false) {
    throw new ApiError('المنتج غير متاح حالياً', HTTP_STATUS.NOT_FOUND);
  }

  const sanitizedProduct = sanitizeProductForPartner(details.product, req);
  const rawPackages = Array.isArray(details.packages) ? details.packages : [];
  const pkgProdIds = rawPackages.map((p) => String(p?.productId || ''));
  const hasSharedProductIds =
    rawPackages.length > 1 && new Set(pkgProdIds.filter(Boolean)).size < rawPackages.length;

  const sanitizedPackages = rawPackages.map((pkg) =>
    sanitizePackageForPartner(pkg, sanitizedProduct.id, hasSharedProductIds)
  );

  const payload = {
    product: sanitizedProduct,
    packages: sanitizedPackages,
    exchangeRate: details.exchangeRate || null,
    currency: userCurrency,
  };

  serverCache.set(cacheKey, payload, 60);
  return ApiResponse.success(res, payload, 'Product details fetched successfully');
});

export const createPartnerOrder = asyncHandler(async (req, res) => {
  const body = req.body || {};
  const productId = body.productId || body.product_id || body.id;
  if (!productId || !mongoose.isValidObjectId(String(productId).trim())) {
    throw new ApiError('productId صالح مطلوب لتنفيذ الطلب', HTTP_STATUS.BAD_REQUEST);
  }

  const targetId =
    body.targetId ??
    body.target_id ??
    body.playerId ??
    body.player_id ??
    body.account ??
    '';

  const rawQty = body.quantity ?? body.qty ?? 1;
  const rawExtra = body.extraFields || body.extra_fields || body.params || {};
  const extraFields =
    rawExtra && typeof rawExtra === 'object' && !Array.isArray(rawExtra)
      ? rawExtra
      : {};

  let resolvedTargetId = String(targetId || '').trim();
  if (!resolvedTargetId && Object.keys(extraFields).length > 0) {
    const firstVal = Object.values(extraFields).find(
      (v) => v !== null && v !== undefined && String(v).trim() !== ''
    );
    if (firstVal !== undefined) resolvedTargetId = String(firstVal).trim();
  }

  let result;
  try {
    result = await ordersService.executePurchase({
      userId: req.user._id,
      productId: String(productId).trim(),
      packageId: body.packageId || body.package_id || undefined,
      targetId: resolvedTargetId,
      extraFields,
      quantity: Number(rawQty) > 0 ? Number(rawQty) : 1,
      isApiOrder: true,
    });
  } catch (err) {
    if (err instanceof ApiError) {
      throw new ApiError(scrubProviderText(err.message), err.statusCode);
    }
    throw new ApiError('حدث خطأ أثناء تنفيذ الطلب، يرجى المحاولة لاحقاً', HTTP_STATUS.BAD_REQUEST);
  }

  const freshUser = await User.findById(req.user._id).select('balance currency coins').lean();

  return ApiResponse.success(
    res,
    {
      order: sanitizeOrderForPartner(result.order, req),
      balanceAfter: freshUser ? Number(freshUser.balance || 0) : Number(result.user?.balance || 0),
      currency: freshUser?.currency || req.user.currency || 'USD',
    },
    'تم تنفيذ الطلب بنجاح'
  );
});

export const getPartnerOrdersStatus = asyncHandler(async (req, res) => {
  let rawIds =
    req.body?.orderIds ??
    req.body?.ids ??
    req.query?.orderIds ??
    req.query?.ids ??
    [];

  if (typeof rawIds === 'string') {
    rawIds = rawIds
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  } else if (Array.isArray(rawIds)) {
    rawIds = rawIds.map((s) => String(s || '').trim()).filter(Boolean);
  } else {
    rawIds = [];
  }

  const uniqueIds = Array.from(new Set(rawIds));

  if (uniqueIds.length === 0) {
    throw new ApiError('يرجى إرسال مصفوفة orderIds تحتوي على رقم طلب واحد على الأقل', HTTP_STATUS.BAD_REQUEST);
  }

  if (uniqueIds.length > 50) {
    throw new ApiError('الحد الأقصى للفحص في الطلب الواحد هو 50 طلباً', HTTP_STATUS.BAD_REQUEST);
  }

  const objectIds = uniqueIds
    .filter((id) => mongoose.isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  const orders = await Order.find({
    userId: req.user._id,
    $or: [
      { orderId: { $in: uniqueIds } },
      ...(objectIds.length > 0 ? [{ _id: { $in: objectIds } }] : []),
    ],
  })
    .select(
      '_id orderId productId productName category status refunded quantity userPrice price currency targetId extraFields failureReason executionDurationText executionDurationSeconds completedAt createdAt providerResponse'
    )
    .sort({ createdAt: -1 })
    .limit(50)
    .lean();

  const foundKeys = new Set();
  const formatted = orders.map((o) => {
    if (o.orderId) foundKeys.add(String(o.orderId));
    if (o._id) foundKeys.add(String(o._id));
    const enriched = ordersService.enrichOrderWithInvoiceMeta(o);
    return sanitizeOrderForPartner(enriched, req);
  });

  const notFoundIds = uniqueIds.filter((id) => !foundKeys.has(id));

  return ApiResponse.success(
    res,
    {
      orders: formatted,
      notFoundIds,
      count: formatted.length,
    },
    'تم جلب حالة الطلبات بنجاح'
  );
});
