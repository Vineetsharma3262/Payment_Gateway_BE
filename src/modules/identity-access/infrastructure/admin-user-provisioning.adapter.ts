import { Injectable, Inject } from '@nestjs/common';
import type { User } from '../domain/user';
import {
  USER_REPOSITORY,
  type AdminUserListItem,
  type UserRepository,
} from '../domain/identity.repositories';
import {
  USER_ADMIN_USE_CASES,
  UserAdminUseCases,
} from '../application/user-admin.use-cases';
import type { AdminUserProvisioning, AdminUserSummary } from '../public-api';

/**
 * Wraps the internal `UserAdminUseCases` behind the `AdminUserProvisioning`
 * port exposed in this module's public-api. Lets other modules (Merchants)
 * provision a merchant owner during admin-initiated onboarding without
 * reaching into our use-case or repository surface.
 */
@Injectable()
export class AdminUserProvisioningAdapter implements AdminUserProvisioning {
  constructor(
    @Inject(USER_ADMIN_USE_CASES) private readonly users: UserAdminUseCases,
    @Inject(USER_REPOSITORY) private readonly userRepo: UserRepository,
  ) {}

  async createMerchantOwner(input: {
    name: string;
    email: string;
    merchantId: string;
    password: string;
    sendLoginEmail: boolean;
    actorEmail: string;
  }): Promise<AdminUserSummary> {
    const item = await this.users.create({ ...input, role: 'merchant' });
    return toSummary(item);
  }

  async emailOf(userId: string): Promise<string | null> {
    const user = await this.userRepo.findById(userId);
    return user?.email ?? null;
  }

  async emailAvailable(email: string): Promise<boolean> {
    const existing = await this.userRepo.findByEmail(email.trim().toLowerCase());
    return !existing;
  }
}

function toSummary(item: AdminUserListItem): AdminUserSummary {
  const u: User = item.user;
  return {
    id: u.id,
    name: u.name ?? u.email,
    email: u.email,
    mustChangePassword: u.mustChangePassword,
    lastLoginAt: u.lastLoginAt ? u.lastLoginAt.toISOString() : null,
    createdAt: u.createdAt.toISOString(),
    merchant: item.merchant,
  };
}
