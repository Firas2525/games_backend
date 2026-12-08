import { ApiError } from '../../utils/apiError.js';
import { HTTP_STATUS } from '../../constants/httpStatusCodes.js';
import { User } from '../users/users.model.js';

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

    const user = await User.findOne({ apiKey });
    if (!user) {
      throw new ApiError('مفتاح API غير صالح', HTTP_STATUS.UNAUTHORIZED);
    }

    if (!user.isActive) {
      throw new ApiError('الحساب غير نشط حالياً', HTTP_STATUS.FORBIDDEN);
    }

    if (user.apiAccessStatus !== 'approved') {
      throw new ApiError(
        'صلاحية الـ API غير مفعّلة أو موقوفة من الإدارة',
        HTTP_STATUS.FORBIDDEN
      );
    }

    // Track API usage asynchronously without slowing down response
    User.updateOne(
      { _id: user._id },
      { $inc: { apiRequestsCount: 1 }, $set: { apiLastUsedAt: new Date() } }
    ).catch(() => {});

    req.user = user;
    next();
  } catch (error) {
    next(error);
  }
};
