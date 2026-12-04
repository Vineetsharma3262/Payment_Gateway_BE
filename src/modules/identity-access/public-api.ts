/** Published contract of the Identity & Access context (framework-free). */
export interface UserDirectory {
  emailsOf(userIds: readonly string[]): Promise<Map<string, string>>;
}

export const USER_DIRECTORY = Symbol('UserDirectory');

/** Minimum data other modules need back after provisioning a user. */
export interface AdminUserSummary {
  id: string;
  name: string;
  email: string;
  mustChangePassword: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  merchant: { id: string; name: string } | null;
}

/**
 * Narrow port the Merchants context uses to create the merchant workspace's
 * first (owner) login during admin-initiated merchant onboarding, without
 * reaching into the identity module's internal use-case or repository.
 */
export interface AdminUserProvisioning {
  createMerchantOwner(input: {
    name: string;
    email: string;
    merchantId: string;
    password: string;
    sendLoginEmail: boolean;
    actorEmail: string;
  }): Promise<AdminUserSummary>;
  /** Looks up the acting admin's own email for the invitation "invited by" line. */
  emailOf(userId: string): Promise<string | null>;
  /** True when no user with this email exists yet. Called before creating a merchant so an email conflict doesn't leave an orphan merchant row. */
  emailAvailable(email: string): Promise<boolean>;
}

export const ADMIN_USER_PROVISIONING = Symbol('AdminUserProvisioning');
