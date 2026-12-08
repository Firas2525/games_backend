import { Router } from 'express';
import {
  getActiveSalaryServices,
  getActiveExternalPayoutMethods,
  submitSalaryWithdrawal,
  getMySalaryWithdrawals,
  getAllSalaryServicesAdmin,
  createSalaryService,
  updateSalaryService,
  deleteSalaryService,
  getAllExternalPayoutMethodsAdmin,
  createExternalPayoutMethod,
  updateExternalPayoutMethod,
  deleteExternalPayoutMethod,
  getAllSalaryWithdrawalsAdmin,
  updateSalaryWithdrawalStatus,
} from './salaryWithdrawal.controller.js';
import { authenticate, authorize } from '../../middlewares/auth.middleware.js';
import { ROLES } from '../../constants/roles.js';

const router = Router();

// ==================== USER ROUTES ====================
router.get('/services', authenticate, getActiveSalaryServices);
router.get('/external-methods', authenticate, getActiveExternalPayoutMethods);
router.post('/requests', authenticate, submitSalaryWithdrawal);
router.get('/my-requests', authenticate, getMySalaryWithdrawals);

// ==================== ADMIN ROUTES ====================
// Services management
router.get('/admin/services', authenticate, authorize(ROLES.ADMIN), getAllSalaryServicesAdmin);
router.post('/admin/services', authenticate, authorize(ROLES.ADMIN), createSalaryService);
router.put('/admin/services/:id', authenticate, authorize(ROLES.ADMIN), updateSalaryService);
router.delete('/admin/services/:id', authenticate, authorize(ROLES.ADMIN), deleteSalaryService);

// External payout methods management
router.get('/admin/external-methods', authenticate, authorize(ROLES.ADMIN), getAllExternalPayoutMethodsAdmin);
router.post('/admin/external-methods', authenticate, authorize(ROLES.ADMIN), createExternalPayoutMethod);
router.put('/admin/external-methods/:id', authenticate, authorize(ROLES.ADMIN), updateExternalPayoutMethod);
router.delete('/admin/external-methods/:id', authenticate, authorize(ROLES.ADMIN), deleteExternalPayoutMethod);

// Requests management
router.get('/admin/requests', authenticate, authorize(ROLES.ADMIN), getAllSalaryWithdrawalsAdmin);
router.patch('/admin/requests/:id/status', authenticate, authorize(ROLES.ADMIN), updateSalaryWithdrawalStatus);

export default router;
