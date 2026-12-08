import { Router } from 'express';
import {
  getMyApiStatus,
  requestApiAccess,
  regenerateMyApiKey,
  getAdminApiRequests,
  approveApiRequest,
  rejectApiRequest,
  revokeApiRequest,
  adminRegenerateApiKey,
  streamPartnerMedia,
  getPartnerProfile,
  getPartnerCategories,
  getPartnerSubCategories,
  getPartnerProducts,
  getPartnerProductById,
  createPartnerOrder,
  getPartnerOrdersStatus,
} from './partner.controller.js';
import { authenticate, authorize } from '../../middlewares/auth.middleware.js';
import {
  authenticateApiKey,
  rateLimitPartner,
  limitConcurrentPartnerOrders,
} from './partner.middleware.js';
import { ROLES } from '../../constants/roles.js';

const router = Router();

const appRequestLimiter = rateLimitPartner({
  bucket: 'app_api_mgmt',
  windowMs: 15 * 60 * 1000,
  max: 5,
  keyBy: 'user',
});

const mediaProxyLimiter = rateLimitPartner({
  bucket: 'partner_media',
  windowMs: 60 * 1000,
  max: 120,
  keyBy: 'ip',
});

const partnerGlobalLimiter = rateLimitPartner({
  bucket: 'partner_global',
  windowMs: 60 * 1000,
  max: 60,
  keyBy: 'user',
});

const catalogLimiter = rateLimitPartner({
  bucket: 'partner_catalog',
  windowMs: 60 * 1000,
  max: 12,
  keyBy: 'user',
});

const detailsAndStatusLimiter = rateLimitPartner({
  bucket: 'partner_details_status',
  windowMs: 60 * 1000,
  max: 30,
  keyBy: 'user',
});

const purchaseLimiter = rateLimitPartner({
  bucket: 'partner_purchase',
  windowMs: 60 * 1000,
  max: 20,
  keyBy: 'user',
});

const concurrentOrderGuard = limitConcurrentPartnerOrders(3);

// 1. User App routes (JWT Authenticated)
router.get('/my-status', authenticate, getMyApiStatus);
router.post('/request', authenticate, appRequestLimiter, requestApiAccess);
router.post('/regenerate-key', authenticate, appRequestLimiter, regenerateMyApiKey);

// 2. Admin routes (JWT + Admin Role)
router.get('/admin/requests', authenticate, authorize(ROLES.ADMIN), getAdminApiRequests);
router.post('/admin/requests/:userId/approve', authenticate, authorize(ROLES.ADMIN), approveApiRequest);
router.post('/admin/requests/:userId/reject', authenticate, authorize(ROLES.ADMIN), rejectApiRequest);
router.post('/admin/requests/:userId/revoke', authenticate, authorize(ROLES.ADMIN), revokeApiRequest);
router.post('/admin/requests/:userId/regenerate-key', authenticate, authorize(ROLES.ADMIN), adminRegenerateApiKey);

// 2.5 Opaque encrypted media proxy (masks upstream provider image domains)
router.get('/media/:token', mediaProxyLimiter, streamPartnerMedia);

// 3. External Partner / Developer API routes (API Key Authenticated - acts strictly as the key owner)
router.get('/profile', authenticateApiKey, partnerGlobalLimiter, detailsAndStatusLimiter, getPartnerProfile);
router.get('/categories', authenticateApiKey, partnerGlobalLimiter, catalogLimiter, getPartnerCategories);
router.get('/subcategories', authenticateApiKey, partnerGlobalLimiter, catalogLimiter, getPartnerSubCategories);
router.get('/products', authenticateApiKey, partnerGlobalLimiter, catalogLimiter, getPartnerProducts);
router.get('/products/:id', authenticateApiKey, partnerGlobalLimiter, detailsAndStatusLimiter, getPartnerProductById);
router.post('/orders', authenticateApiKey, partnerGlobalLimiter, purchaseLimiter, concurrentOrderGuard, createPartnerOrder);
router.post('/purchase', authenticateApiKey, partnerGlobalLimiter, purchaseLimiter, concurrentOrderGuard, createPartnerOrder);
router.post('/orders/status', authenticateApiKey, partnerGlobalLimiter, detailsAndStatusLimiter, getPartnerOrdersStatus);
router.get('/orders/status', authenticateApiKey, partnerGlobalLimiter, detailsAndStatusLimiter, getPartnerOrdersStatus);

export default router;
