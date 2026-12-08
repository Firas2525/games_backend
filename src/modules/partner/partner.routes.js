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
  getPartnerProfile,
  getPartnerCategories,
  getPartnerSubCategories,
  getPartnerProducts,
  getPartnerProductById,
  createPartnerOrder,
  getPartnerOrdersStatus,
} from './partner.controller.js';
import { authenticate, authorize } from '../../middlewares/auth.middleware.js';
import { authenticateApiKey } from './partner.middleware.js';
import { ROLES } from '../../constants/roles.js';

const router = Router();

// 1. User App routes (JWT Authenticated)
router.get('/my-status', authenticate, getMyApiStatus);
router.post('/request', authenticate, requestApiAccess);
router.post('/regenerate-key', authenticate, regenerateMyApiKey);

// 2. Admin routes (JWT + Admin Role)
router.get('/admin/requests', authenticate, authorize(ROLES.ADMIN), getAdminApiRequests);
router.post('/admin/requests/:userId/approve', authenticate, authorize(ROLES.ADMIN), approveApiRequest);
router.post('/admin/requests/:userId/reject', authenticate, authorize(ROLES.ADMIN), rejectApiRequest);
router.post('/admin/requests/:userId/revoke', authenticate, authorize(ROLES.ADMIN), revokeApiRequest);
router.post('/admin/requests/:userId/regenerate-key', authenticate, authorize(ROLES.ADMIN), adminRegenerateApiKey);

// 3. External Partner / Developer API routes (API Key Authenticated - acts strictly as the key owner)
router.get('/profile', authenticateApiKey, getPartnerProfile);
router.get('/categories', authenticateApiKey, getPartnerCategories);
router.get('/subcategories', authenticateApiKey, getPartnerSubCategories);
router.get('/products', authenticateApiKey, getPartnerProducts);
router.get('/products/:id', authenticateApiKey, getPartnerProductById);
router.post('/orders', authenticateApiKey, createPartnerOrder);
router.post('/purchase', authenticateApiKey, createPartnerOrder);
router.post('/orders/status', authenticateApiKey, getPartnerOrdersStatus);
router.get('/orders/status', authenticateApiKey, getPartnerOrdersStatus);

export default router;
