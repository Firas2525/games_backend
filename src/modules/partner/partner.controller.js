import crypto from 'crypto';
import mongoose from 'mongoose';
import { User } from '../users/users.model.js';
import { Order } from '../orders/orders.model.js';
import { Product } from '../products/products.model.js';
import { asyncHandler } from '../../utils/asyncHandler.js';
import { ApiResponse } from '../../utils/apiResponse.js';
import { ApiError } from '../../utils/apiError.js';
import { HTTP_STATUS } from '../../constants/httpStatusCodes.js';
import * as productsService from '../products/products.service.js';
import * as ordersService from '../orders/orders.service.js';
import { sendAdminNotification, sendDirectUserNotification } from '../../config/firebaseAdmin.js';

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

const sanitizeProductForPartner = (p) => {
  if (!p || typeof p !== 'object') return p;
  const copy = { ...p };
  delete copy.originalPrice;
  delete copy.costPrice;
  delete copy.rawPayload;
  delete copy.providerName;
  delete copy.providerImage;
  delete copy.profitPercentage;
  delete copy.isCategoryOverridden;
  delete copy.isNameOverridden;
  delete copy.isImageOverridden;
  delete copy.customName;
  delete copy.customImage;
  delete copy.__v;
  if (copy._id && !copy.id) {
    copy.id = String(copy._id);
  }
  delete copy._id;
  return copy;
};

const sanitizePackageForPartner = (pkg) => {
  if (!pkg || typeof pkg !== 'object') return pkg;
  const copy = { ...pkg };
  delete copy.originalPrice;
  delete copy.costPrice;
  return copy;
};

const sanitizeOrderForPartner = (o) => {
  if (!o || typeof o !== 'object') return o;
  return {
    id: o.id || o._id || null,
    orderId: o.orderId,
    productId: o.productId?._id || o.productId || null,
    productName: o.productName,
    category: o.category || '',
    status: o.status,
    refunded: Boolean(o.refunded),
    quantity: Number(o.quantity) || 1,
    price: Number(o.userPrice ?? o.price ?? 0),
    currency: o.currency || '$',
    targetId: o.targetId || '',
    extraFields: o.extraFields || {},
    providerOrderId: o.providerOrderId || '',
    deliveryDetails: o.deliveryDetails || '',
    failureReason: o.failureReason || '',
    executionDurationText: o.executionDurationText || '',
    completedAt: o.completedAt || null,
    createdAt: o.createdAt || null,
  };
};

// =====================================================================
// 1. User App Management Endpoints (JWT Authenticated)
// =====================================================================

export const getMyApiStatus = asyncHandler(async (req, res) => {
  const user = await User.findById(req.user._id).lean();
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

  const newKey = await generateUniqueApiKey();
  user.apiKey = newKey;
  await user.save();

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
    const s = String(search).trim();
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

  const regenerate = req.body?.regenerate === true;
  if (!user.apiKey || regenerate) {
    user.apiKey = await generateUniqueApiKey();
  }
  user.apiAccessStatus = 'approved';
  user.apiApprovedAt = new Date();
  user.apiRejectionReason = '';
  await user.save();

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

  const reason = req.body?.reason ? String(req.body.reason).trim() : '';
  user.apiAccessStatus = 'rejected';
  user.apiKey = null;
  user.apiRejectionReason = reason;
  await user.save();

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

  const reason = req.body?.reason ? String(req.body.reason).trim() : 'تم إيقاف الصلاحية من قبل الإدارة';
  user.apiAccessStatus = 'revoked';
  user.apiKey = null;
  user.apiRejectionReason = reason;
  await user.save();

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

  const newKey = await generateUniqueApiKey();
  user.apiKey = newKey;
  user.apiAccessStatus = 'approved';
  user.apiApprovedAt = user.apiApprovedAt || new Date();
  user.apiRejectionReason = '';
  await user.save();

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
//    strictly run as THIS authenticated user!
// =====================================================================

export const getPartnerProfile = asyncHandler(async (req, res) => {
  const u = req.user;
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
  const categories = await productsService.getAllCategories(userCurrency, false);

  const includeSubCategories = req.query.includeSubCategories !== 'false';
  if (includeSubCategories && Array.isArray(categories) && categories.length > 0) {
    const subResults = await Promise.all(
      categories.map((cat) =>
        productsService
          .getSubCategories(cat.key, userCurrency, 'root', false, userCustomProfit)
          .catch(() => [])
      )
    );
    const enriched = categories.map((cat, idx) => ({
      ...cat,
      subCategories: (subResults[idx] || []).map((sc) => ({
        ...sc,
        products: Array.isArray(sc.products)
          ? sc.products.map(sanitizeProductForPartner)
          : [],
      })),
    }));
    return ApiResponse.success(res, { categories: enriched }, 'Categories fetched successfully');
  }

  return ApiResponse.success(res, { categories }, 'Categories fetched successfully');
});

export const getPartnerSubCategories = asyncHandler(async (req, res) => {
  const userCurrency = req.user.currency || 'USD';
  const userCustomProfit = extractUserCustomProfit(req.user);
  const subs = await productsService.getSubCategories(
    req.query.mainCategory,
    userCurrency,
    req.query.parentId,
    false,
    userCustomProfit
  );
  const sanitized = (subs || []).map((sc) => ({
    ...sc,
    products: Array.isArray(sc.products)
      ? sc.products.map(sanitizeProductForPartner)
      : [],
  }));
  return ApiResponse.success(res, { subCategories: sanitized }, 'Subcategories fetched successfully');
});

export const getPartnerProducts = asyncHandler(async (req, res) => {
  const userCurrency = req.user.currency || 'USD';
  const userCustomProfit = extractUserCustomProfit(req.user);
  const result = await productsService.getUserProducts(req.query, userCurrency, userCustomProfit);

  const sanitizedProducts = (result.products || []).map(sanitizeProductForPartner);
  return ApiResponse.success(
    res,
    {
      currency: userCurrency,
      total: sanitizedProducts.length,
      categories: result.categories || [],
      products: sanitizedProducts,
    },
    'Products fetched successfully'
  );
});

export const getPartnerProductById = asyncHandler(async (req, res) => {
  const rawId = String(req.params.id || '').trim();
  if (!rawId) {
    throw new ApiError('معرّف المنتج مطلوب', HTTP_STATUS.BAD_REQUEST);
  }

  const userCurrency = req.user.currency || 'USD';
  const userCustomProfit = extractUserCustomProfit(req.user);

  let targetMongoId = rawId;
  if (!mongoose.isValidObjectId(rawId)) {
    const currFilter = productsService.buildCurrencyProductFilter(userCurrency);
    const matched = await Product.findOne({
      $and: [
        currFilter,
        { externalId: rawId },
        { isVisible: { $ne: false } },
      ],
    })
      .select('_id')
      .lean();
    if (!matched) {
      throw new ApiError('المنتج غير موجود', HTTP_STATUS.NOT_FOUND);
    }
    targetMongoId = String(matched._id);
  }

  const details = await productsService.getProductDetails(
    targetMongoId,
    userCurrency,
    userCustomProfit
  );

  if (details?.product?.isVisible === false) {
    throw new ApiError('المنتج غير متاح حالياً', HTTP_STATUS.NOT_FOUND);
  }

  const sanitizedProduct = sanitizeProductForPartner(details.product);
  const sanitizedPackages = Array.isArray(details.packages)
    ? details.packages.map(sanitizePackageForPartner)
    : [];

  return ApiResponse.success(
    res,
    {
      product: sanitizedProduct,
      packages: sanitizedPackages,
      exchangeRate: details.exchangeRate || null,
      currency: userCurrency,
    },
    'Product details fetched successfully'
  );
});

export const createPartnerOrder = asyncHandler(async (req, res) => {
  const body = req.body || {};
  const productId = body.productId || body.product_id || body.id;
  if (!productId) {
    throw new ApiError('productId مطلوب لتنفيذ الطلب', HTTP_STATUS.BAD_REQUEST);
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

  const result = await ordersService.executePurchase({
    userId: req.user._id,
    productId: String(productId).trim(),
    packageId: body.packageId || body.package_id || undefined,
    targetId: resolvedTargetId,
    extraFields,
    quantity: Number(rawQty) > 0 ? Number(rawQty) : 1,
    isApiOrder: true,
  });

  const freshUser = await User.findById(req.user._id).select('balance currency coins').lean();

  return ApiResponse.success(
    res,
    {
      order: sanitizeOrderForPartner(result.order),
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

  if (rawIds.length === 0) {
    throw new ApiError('يرجى إرسال مصفوفة orderIds تحتوي على رقم طلب واحد على الأقل', HTTP_STATUS.BAD_REQUEST);
  }

  if (rawIds.length > 100) {
    throw new ApiError('الحد الأقصى للفحص في الطلب الواحد هو 100 طلب', HTTP_STATUS.BAD_REQUEST);
  }

  const objectIds = rawIds
    .filter((id) => mongoose.isValidObjectId(id))
    .map((id) => new mongoose.Types.ObjectId(id));

  const orders = await Order.find({
    userId: req.user._id,
    $or: [
      { orderId: { $in: rawIds } },
      ...(objectIds.length > 0 ? [{ _id: { $in: objectIds } }] : []),
    ],
  })
    .sort({ createdAt: -1 })
    .lean();

  const foundKeys = new Set();
  const formatted = orders.map((o) => {
    if (o.orderId) foundKeys.add(String(o.orderId));
    if (o._id) foundKeys.add(String(o._id));
    const enriched = ordersService.enrichOrderWithInvoiceMeta(o);
    return sanitizeOrderForPartner(enriched);
  });

  const notFoundIds = rawIds.filter((id) => !foundKeys.has(id));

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
