/**
 * Module dependencies
 */
import { z } from 'zod';
import { pageQuery } from '../../../lib/helpers/zod.js';

import { MEMBERSHIP_ROLES } from '../lib/organizations.constants.js';

const MembershipRole = z.enum(Object.values(MEMBERSHIP_ROLES));

/**
 * Data Schema
 */
const MembershipUpdate = z.object({
  role: MembershipRole,
});

/**
 * Owner/admin add-member payload. The target account must already exist; it is named by
 * its `email` (preferred, wins when both are sent) or its `userId`. `role` is the role to grant on acceptance (defaults to member).
 */
const MembershipAdd = z.object({
  email: z.string().trim().email().optional(),
  userId: z.string().min(1).optional(),
  role: MembershipRole.optional(),
}).refine((value) => value.email || value.userId, { message: 'An email or a userId is required', path: ['email'] });

/**
 * Member list query (`GET /api/organizations/:organizationId/members`).
 * `page` is 0-based; no `perPage` means the list is not paginated. An empty
 * `search` reads as absent.
 */
const MembershipListQuery = pageQuery({ firstPage: 0 }).extend({
  search: z.string().trim().max(200).optional().transform((value) => value || undefined),
});

export default {
  MembershipUpdate,
  MembershipAdd,
  MembershipListQuery,
};
