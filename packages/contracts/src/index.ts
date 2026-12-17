import { z } from 'zod';

export const API_VERSION = 'v1';

// --- Base request/response envelopes ---

export const BaseResponseSchema = z.object({
  ok: z.boolean(),
  requestId: z.string().optional(),
});

export type BaseResponse = z.infer<typeof BaseResponseSchema>;

export const ErrorResponseSchema = BaseResponseSchema.extend({
  ok: z.literal(false),
  error: z.object({
    code: z.string(),
    message: z.string(),
    status: z.number(),
    details: z.record(z.string(), z.unknown()).optional(),
  }),
});

export type ErrorResponse = z.infer<typeof ErrorResponseSchema>;

// --- Health ---

export const HealthStatusSchema = z.enum(['ok', 'degraded', 'fail']);

export const HealthDependencySchema = z.object({
  name: z.string(),
  status: HealthStatusSchema,
  latencyMs: z.number().optional(),
  detail: z.string().optional(),
});

export const HealthResponseSchema = z.object({
  ok: z.literal(true),
  status: HealthStatusSchema,
  service: z.string(),
  version: z.string(),
  environment: z.string(),
  uptimeMs: z.number(),
  dependencies: z.array(HealthDependencySchema),
  requestId: z.string(),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const ReadinessResponseSchema = HealthResponseSchema;

export type ReadinessResponse = z.infer<typeof ReadinessResponseSchema>;

// --- Version ---

export const VersionResponseSchema = z.object({
  ok: z.literal(true),
  service: z.string(),
  version: z.string(),
  apiVersion: z.string(),
  requestId: z.string(),
});

export type VersionResponse = z.infer<typeof VersionResponseSchema>;

// --- Correlation ---

export const CorrelationIdHeaderSchema = z.object({
  'x-request-id': z.string().min(1).optional(),
});

export type CorrelationIdHeaders = z.infer<typeof CorrelationIdHeaderSchema>;

// --- Authentication ---

export const RegisterRequestSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
});

export type RegisterRequest = z.infer<typeof RegisterRequestSchema>;

export const LoginRequestSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export type LoginRequest = z.infer<typeof LoginRequestSchema>;

export const AuthResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  accessToken: z.string(),
  refreshToken: z.string(),
  expiresIn: z.number(),
  user: z.object({
    id: z.string(),
    email: z.string(),
    emailConfirmed: z.boolean(),
  }),
});

export type AuthResponse = z.infer<typeof AuthResponseSchema>;

export const PasswordRecoveryRequestSchema = z.object({
  email: z.string().email(),
});

export type PasswordRecoveryRequest = z.infer<typeof PasswordRecoveryRequestSchema>;

export const ProfileResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  profile: z.object({
    id: z.string(),
    email: z.string(),
    emailConfirmed: z.boolean(),
    displayName: z.string().optional(),
    locale: z.string(),
    status: z.string(),
    createdAt: z.string(),
  }),
});

export type ProfileResponse = z.infer<typeof ProfileResponseSchema>;

export const UpdateProfileRequestSchema = z.object({
  displayName: z.string().min(1).max(100).optional(),
  locale: z.string().min(2).max(10).optional(),
});

export type UpdateProfileRequest = z.infer<typeof UpdateProfileRequestSchema>;

export const AuthenticatedUserSchema = z.object({
  id: z.string(),
  email: z.string(),
  emailConfirmed: z.boolean(),
});

export type AuthenticatedUser = z.infer<typeof AuthenticatedUserSchema>;

// --- OAuth (Google / GitHub) ---

export const OAuthProviderSchema = z.enum(['google', 'github']);

export type OAuthProvider = z.infer<typeof OAuthProviderSchema>;

export const DesktopAuthEnvelopeSchema = z.object({
  ephemeralPublicKey: z.string().min(40).max(512).regex(/^[A-Za-z0-9_-]+$/),
  iv: z.string().length(16),
  tag: z.string().length(22),
  ciphertext: z.string().min(1).max(16_384),
}).strict();
export type DesktopAuthEnvelope = z.infer<typeof DesktopAuthEnvelopeSchema>;

export const DesktopAuthTransactionCreateRequestSchema = z.object({
  devicePublicKey: z.string().min(40).max(512).regex(/^[A-Za-z0-9_-]+$/),
  pollSecret: z.string().min(40).max(128).regex(/^[A-Za-z0-9_-]+$/),
}).strict();
export const DesktopAuthTransactionCreateResponseSchema = z.object({
  ok: z.literal(true), requestId: z.string(), transactionId: z.string().uuid(), expiresAt: z.string().datetime(),
});
export const DesktopAuthTransactionBrowserResponseSchema = z.object({
  ok: z.literal(true), requestId: z.string(), devicePublicKey: z.string(), expiresAt: z.string().datetime(),
});
export const DesktopAuthTransactionAuthorizeRequestSchema = z.object({ sessionEnvelope: DesktopAuthEnvelopeSchema }).strict();
export const DesktopAuthTransactionStatusResponseSchema = z.object({
  ok: z.literal(true), requestId: z.string(), status: z.enum(['pending', 'authorized', 'consumed', 'cancelled', 'expired']),
});
export const DesktopAuthTransactionExchangeResponseSchema = z.object({
  ok: z.literal(true), requestId: z.string(), sessionEnvelope: DesktopAuthEnvelopeSchema,
});

export const OAuthInitiateRequestSchema = z.object({
  provider: OAuthProviderSchema,
  redirectTo: z.string().url().optional(),
});

export type OAuthInitiateRequest = z.infer<typeof OAuthInitiateRequestSchema>;

export const OAuthInitiateResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  provider: OAuthProviderSchema,
  authorizationUrl: z.string().url(),
  state: z.string(),
  codeVerifier: z.string(),
});

export type OAuthInitiateResponse = z.infer<typeof OAuthInitiateResponseSchema>;

export const OAuthCallbackRequestSchema = z.object({
  provider: OAuthProviderSchema,
  code: z.string().min(1),
  state: z.string().min(1),
  codeVerifier: z.string().min(1),
  redirectTo: z.string().url().optional(),
});

export type OAuthCallbackRequest = z.infer<typeof OAuthCallbackRequestSchema>;

export const OAuthCallbackResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  accessToken: z.string(),
  refreshToken: z.string(),
  expiresIn: z.number(),
  user: z.object({
    id: z.string(),
    email: z.string(),
    emailConfirmed: z.boolean(),
    provider: OAuthProviderSchema,
    isNewUser: z.boolean(),
  }),
});

export type OAuthCallbackResponse = z.infer<typeof OAuthCallbackResponseSchema>;

export const OAuthProviderStatusSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  providers: z.array(
    z.object({
      provider: OAuthProviderSchema,
      configured: z.boolean(),
    }),
  ),
});

export type OAuthProviderStatus = z.infer<typeof OAuthProviderStatusSchema>;

// --- Account Linking ---

export const AccountLinkRequestSchema = z.object({
  provider: OAuthProviderSchema,
  code: z.string().min(1),
  state: z.string().min(1),
  codeVerifier: z.string().min(1).optional(),
});

export type AccountLinkRequest = z.infer<typeof AccountLinkRequestSchema>;

export const AccountLinkResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  provider: OAuthProviderSchema,
  linked: z.boolean(),
});

export type AccountLinkResponse = z.infer<typeof AccountLinkResponseSchema>;

// --- Devices ---

export const DeviceRegisterRequestSchema = z.object({
  installationId: z.string().min(1),
  deviceName: z.string().min(1).max(100).optional(),
  platform: z.enum(['windows', 'macos', 'linux']).optional(),
});

export type DeviceRegisterRequest = z.infer<typeof DeviceRegisterRequestSchema>;

export const DeviceResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  device: z.object({
    id: z.string(),
    installationId: z.string(),
    deviceName: z.string().optional(),
    platform: z.string().optional(),
    isAuthorized: z.boolean(),
    isRevoked: z.boolean(),
    lastSeenAt: z.string().optional(),
    createdAt: z.string(),
  }),
});

export type DeviceResponse = z.infer<typeof DeviceResponseSchema>;

export const DeviceListResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  devices: z.array(
    z.object({
      id: z.string(),
      installationId: z.string(),
      deviceName: z.string().optional(),
      platform: z.string().optional(),
      isAuthorized: z.boolean(),
      isRevoked: z.boolean(),
      lastSeenAt: z.string().optional(),
      createdAt: z.string(),
    }),
  ),
});

export type DeviceListResponse = z.infer<typeof DeviceListResponseSchema>;

export const DeviceAuthorizeRequestSchema = z.object({
  deviceId: z.string().uuid(),
});

export type DeviceAuthorizeRequest = z.infer<typeof DeviceAuthorizeRequestSchema>;

export const DeviceRevokeRequestSchema = z.object({
  deviceId: z.string().uuid(),
});

export type DeviceRevokeRequest = z.infer<typeof DeviceRevokeRequestSchema>;

// --- Entitlements ---

export const EntitlementCheckRequestSchema = z.object({
  capability: z.string().min(1),
});

export type EntitlementCheckRequest = z.infer<typeof EntitlementCheckRequestSchema>;

export const EntitlementCheckResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  capability: z.string(),
  entitled: z.boolean(),
  reason: z.string().optional(),
  expiresAt: z.string().optional(),
});

export type EntitlementCheckResponse = z.infer<typeof EntitlementCheckResponseSchema>;

export const EntitlementSnapshotResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  snapshot: z.string(), // signed JWT
  expiresAt: z.string(),
});

export type EntitlementSnapshotResponse = z.infer<typeof EntitlementSnapshotResponseSchema>;

export const EntitlementListResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  entitlements: z.array(
    z.object({
      capability: z.string(),
      entitled: z.boolean(),
      reason: z.string().optional(),
      expiresAt: z.string().optional(),
    }),
  ),
});

export type EntitlementListResponse = z.infer<typeof EntitlementListResponseSchema>;

// --- Plans ---

export const PlanResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  plan: z.object({
    id: z.string(),
    name: z.string(),
    family: z.enum(['local', 'hybrid', 'cloud']),
    description: z.string().optional(),
    billingInterval: z.enum(['weekly', 'monthly', 'yearly']),
    priceCents: z.number().int().nonnegative(),
    currency: z.string().length(3),
    features: z.record(z.string(), z.boolean()),
    deviceLimit: z.number().int().positive(),
    isActive: z.boolean(),
    isPublished: z.boolean(),
    cloudAiMonthlyCostLimitCents: z.number().int().positive().nullable(),
    createdAt: z.string(),
  }),
});

export type PlanResponse = z.infer<typeof PlanResponseSchema>;

export const PlanListResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  plans: z.array(PlanResponseSchema.shape.plan),
});

export type PlanListResponse = z.infer<typeof PlanListResponseSchema>;

// --- Subscriptions ---

export const SubscriptionResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  subscription: z.object({
    id: z.string(),
    planId: z.string(),
    planName: z.string(),
    billingInterval: z.enum(['weekly', 'monthly', 'yearly']),
    status: z.enum([
      'inactive',
      'trialing',
      'active',
      'past_due',
      'canceled',
      'unpaid',
      'incomplete',
      'incomplete_expired',
      'grace_period',
    ]),
    currentPeriodStart: z.string(),
    currentPeriodEnd: z.string(),
    cancelAtPeriodEnd: z.boolean(),
    canceledAt: z.string().optional(),
    trialStart: z.string().optional(),
    trialEnd: z.string().optional(),
    createdAt: z.string(),
    updatedAt: z.string(),
  }),
});

export type SubscriptionResponse = z.infer<typeof SubscriptionResponseSchema>;

export const CreateSubscriptionRequestSchema = z.object({
  planId: z.string().uuid(),
  billingInterval: z.enum(['weekly', 'monthly', 'yearly']),
  paymentMethodId: z.string().optional(), // mock/test only
});

export type CreateSubscriptionRequest = z.infer<typeof CreateSubscriptionRequestSchema>;

export const CancelSubscriptionRequestSchema = z.object({
  subscriptionId: z.string().uuid(),
  atPeriodEnd: z.boolean().default(true),
});

export type CancelSubscriptionRequest = z.infer<typeof CancelSubscriptionRequestSchema>;

// --- Payments ---

export const CheckoutSessionRequestSchema = z.object({
  planId: z.string().uuid(),
  billingInterval: z.enum(['weekly', 'monthly', 'yearly']),
  currency: z.string().length(3).transform((value) => value.toUpperCase()),
  successUrl: z.string().url(),
  cancelUrl: z.string().url(),
});

export type CheckoutSessionRequest = z.infer<typeof CheckoutSessionRequestSchema>;

export const CheckoutSessionResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  checkoutUrl: z.string().url(),
  checkoutSessionId: z.string(),
});

export type CheckoutSessionResponse = z.infer<typeof CheckoutSessionResponseSchema>;

export const PaymentTransactionResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  transaction: z.object({
    id: z.string(),
    subscriptionId: z.string(),
    amountCents: z.number().int(),
    currency: z.string().length(3),
    status: z.enum(['pending', 'succeeded', 'failed', 'refunded', 'disputed']),
    paymentDate: z.string(),
  }),
});

export type PaymentTransactionResponse = z.infer<typeof PaymentTransactionResponseSchema>;

export const PaymentHistoryTransactionSchema = z.object({
  id: z.string(),
  subscriptionId: z.string().optional(),
  amountCents: z.number().int(),
  currency: z.string().length(3),
  status: z.enum(['pending', 'succeeded', 'failed', 'refunded', 'disputed']),
  paymentDate: z.string(),
});

export type PaymentHistoryTransaction = z.infer<typeof PaymentHistoryTransactionSchema>;

export const PaymentHistoryResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  transactions: z.array(PaymentHistoryTransactionSchema),
});

export type PaymentHistoryResponse = z.infer<typeof PaymentHistoryResponseSchema>;

// --- Cloud AI Gateway ---

export const AIInvokeRequestSchema = z.object({
  modelId: z.string().uuid(),
  capability: z.string().min(1),
  input: z.string().min(1),
  consent: z.boolean().refine((v) => v === true, {
    message: 'Consent is required for cloud AI execution',
  }),
  stream: z.boolean().default(false),
});

export type AIInvokeRequest = z.infer<typeof AIInvokeRequestSchema>;

export const AIInvokeResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  result: z.string(),
  modelId: z.string(),
  capability: z.string(),
  tokensInput: z.number().int().optional(),
  tokensOutput: z.number().int().optional(),
  costCents: z.number().int(),
  creditsUsed: z.number().int(),
  stream: z.boolean().default(false),
});

export type AIInvokeResponse = z.infer<typeof AIInvokeResponseSchema>;

export const AIModelInfoSchema = z.object({
  id: z.string(),
  modelId: z.string(),
  name: z.string(),
  providerId: z.string(),
  providerName: z.string(),
  contextLimit: z.number().int().optional(),
  inputModalities: z.array(z.string()),
  outputModalities: z.array(z.string()),
  supportsVision: z.boolean(),
  supportsAudio: z.boolean(),
  supportsStreaming: z.boolean(),
  supportsStructuredOutput: z.boolean(),
  capabilities: z.array(z.string()),
  isAvailable: z.boolean(),
});

export type AIModelInfo = z.infer<typeof AIModelInfoSchema>;

export const AIModelListResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  models: z.array(AIModelInfoSchema),
});

export type AIModelListResponse = z.infer<typeof AIModelListResponseSchema>;

// --- Module Catalogue ---

export const ModuleCatalogueEntrySchema = z.object({
  id: z.string(),
  moduleId: z.string(),
  name: z.string(),
  description: z.string().optional(),
  category: z.string(),
  isActive: z.boolean(),
  isDeprecated: z.boolean(),
  deprecationDate: z.string().optional(),
  createdAt: z.string(),
});

export type ModuleCatalogueEntry = z.infer<typeof ModuleCatalogueEntrySchema>;

export const ModuleCatalogueListResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  modules: z.array(ModuleCatalogueEntrySchema),
});

export type ModuleCatalogueListResponse = z.infer<typeof ModuleCatalogueListResponseSchema>;

export const ModuleVersionManifestSchema = z.object({
  id: z.string(),
  version: z.string(),
  supportedOs: z.array(z.string()),
  cpuRequirements: z.string().optional(),
  memoryRequirementsMb: z.number().int().optional(),
  gpuRequirements: z.string().optional(),
  vramRequirementsMb: z.number().int().optional(),
  runtimeRequirements: z.string().optional(),
  capabilityDeclarations: z.record(z.string(), z.boolean()),
  packageSizeBytes: z.number().int().optional(),
  packageHashSha256: z.string().optional(),
  compatibilityConstraints: z.record(z.string(), z.unknown()),
  releaseStatus: z.string(),
  createdAt: z.string(),
});

export type ModuleVersionManifest = z.infer<typeof ModuleVersionManifestSchema>;

export const ModuleVersionListResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  moduleId: z.string(),
  versions: z.array(ModuleVersionManifestSchema),
});

export type ModuleVersionListResponse = z.infer<typeof ModuleVersionListResponseSchema>;

export const DownloadAuthorizationRequestSchema = z.object({
  moduleVersionId: z.string().uuid(),
});

export type DownloadAuthorizationRequest = z.infer<typeof DownloadAuthorizationRequestSchema>;

export const DownloadAuthorizationResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  authorizationToken: z.string(),
  expiresAt: z.string(),
  downloadUrl: z.string().url(),
});

export type DownloadAuthorizationResponse = z.infer<typeof DownloadAuthorizationResponseSchema>;

export const DownloadAuditSchema = z.object({
  id: z.string(),
  moduleVersionId: z.string().optional(),
  downloadedAt: z.string(),
  success: z.boolean(),
  errorMessage: z.string().optional(),
});

export type DownloadAudit = z.infer<typeof DownloadAuditSchema>;

export const DownloadAuditListResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  audits: z.array(DownloadAuditSchema),
});

export type DownloadAuditListResponse = z.infer<typeof DownloadAuditListResponseSchema>;

// --- Desktop Release and Updater API ---

export const ReleaseChannelSchema = z.object({
  id: z.string(),
  channelId: z.string(),
  name: z.string(),
  description: z.string().optional(),
  isActive: z.boolean(),
  createdAt: z.string(),
});

export type ReleaseChannel = z.infer<typeof ReleaseChannelSchema>;

export const ReleaseInfoSchema = z.object({
  id: z.string(),
  channelId: z.string(),
  channelIdText: z.string(),
  version: z.string(),
  platform: z.enum(['windows', 'macos', 'linux']),
  architecture: z.enum(['x64', 'arm64']),
  minSupportedVersion: z.string().optional(),
  isMandatory: z.boolean(),
  rolloutPercentage: z.number().int(),
  releaseNotes: z.string().optional(),
  isRollbackCompatible: z.boolean(),
  createdAt: z.string(),
});

export type ReleaseInfo = z.infer<typeof ReleaseInfoSchema>;

export const ReleaseAssetSchema = z.object({
  id: z.string(),
  assetId: z.string(),
  assetType: z.enum(['installer', 'checksum', 'signature']),
  packageUrl: z.string().url(),
  packageHashSha256: z.string(),
  packageSizeBytes: z.number().int().optional(),
  signedMetadata: z.string().optional(),
  createdAt: z.string(),
});

export type ReleaseAsset = z.infer<typeof ReleaseAssetSchema>;

const releaseVersionPattern =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

export const ReleaseCheckRequestSchema = z.object({
  platform: z.enum(['windows', 'macos', 'linux']),
  architecture: z.enum(['x64', 'arm64']),
  currentVersion: z.string().regex(releaseVersionPattern),
  channel: z.string().default('stable'),
});

export type ReleaseCheckRequest = z.infer<typeof ReleaseCheckRequestSchema>;

export const ReleaseCheckResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  updateAvailable: z.boolean(),
  release: ReleaseInfoSchema.optional(),
  assets: z.array(ReleaseAssetSchema),
});

export type ReleaseCheckResponse = z.infer<typeof ReleaseCheckResponseSchema>;

export const ReleaseListResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  releases: z.array(ReleaseInfoSchema),
});

export type ReleaseListResponse = z.infer<typeof ReleaseListResponseSchema>;

export const ReleaseChannelsResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  channels: z.array(ReleaseChannelSchema),
});

export type ReleaseChannelsResponse = z.infer<typeof ReleaseChannelsResponseSchema>;

// --- Backups, Notifications, Administration ---

export const ConsentRecordSchema = z.object({
  id: z.string(),
  consentCategory: z.string(),
  consentGiven: z.boolean(),
  consentTimestamp: z.string(),
  consentWithdrawn: z.boolean(),
  withdrawnAt: z.string().optional(),
  createdAt: z.string(),
});

export type ConsentRecord = z.infer<typeof ConsentRecordSchema>;

export const BackupMetadataSchema = z.object({
  id: z.string(),
  backupCategory: z.string(),
  encryptionEnabled: z.boolean(),
  retentionDays: z.number().int(),
  status: z.string(),
  lastBackupAt: z.string().optional(),
  nextBackupAt: z.string().optional(),
  createdAt: z.string(),
});

export type BackupMetadata = z.infer<typeof BackupMetadataSchema>;

export const AdminRoleSchema = z.object({
  id: z.string(),
  userId: z.string(),
  role: z.string(),
  isActive: z.boolean(),
  grantedAt: z.string(),
  expiresAt: z.string().optional(),
});

export type AdminRole = z.infer<typeof AdminRoleSchema>;

export const AdminAuditEventSchema = z.object({
  id: z.string(),
  adminUserId: z.string(),
  targetUserId: z.string().optional(),
  action: z.string(),
  targetType: z.string().optional(),
  targetId: z.string().optional(),
  metadata: z.record(z.string(), z.unknown()),
  createdAt: z.string(),
});

export type AdminAuditEvent = z.infer<typeof AdminAuditEventSchema>;

export const ConsentUpdateRequestSchema = z.object({
  consentCategory: z.string(),
  consentGiven: z.boolean(),
});

export type ConsentUpdateRequest = z.infer<typeof ConsentUpdateRequestSchema>;

export const BackupStatusRequestSchema = z.object({
  backupCategory: z.string(),
});

export type BackupStatusRequest = z.infer<typeof BackupStatusRequestSchema>;

export const AdminUserLookupResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  user: z.object({
    id: z.string(),
    email: z.string(),
    status: z.string(),
    locale: z.string(),
    createdAt: z.string(),
  }),
});

export type AdminUserLookupResponse = z.infer<typeof AdminUserLookupResponseSchema>;

export const AdminCreditAdjustmentRequestSchema = z.object({
  userId: z.string().uuid(),
  amountCents: z.number().int(),
  reason: z.string(),
  idempotencyKey: z.string(),
});

export type AdminCreditAdjustmentRequest = z.infer<typeof AdminCreditAdjustmentRequestSchema>;

export const AdminDeviceRevokeRequestSchema = z.object({
  deviceId: z.string().uuid(),
  userId: z.string().uuid(),
  reason: z.string(),
});

export type AdminDeviceRevokeRequest = z.infer<typeof AdminDeviceRevokeRequestSchema>;

export const AdminAuditListResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  auditEvents: z.array(AdminAuditEventSchema),
});

export type AdminAuditListResponse = z.infer<typeof AdminAuditListResponseSchema>;

// --- Account Deletion ---

export const AccountDeletionRequestSchema = z.object({
  reason: z.string().min(1).max(500).optional(),
  confirmPassword: z.string().min(1),
});

export type AccountDeletionRequest = z.infer<typeof AccountDeletionRequestSchema>;

export const AccountDeletionResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  accountId: z.string(),
  status: z.string(),
  deletionScheduledAt: z.string(),
  dataRetentionDays: z.number().int(),
});

export type AccountDeletionResponse = z.infer<typeof AccountDeletionResponseSchema>;

export const AccountStatusResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  account: z.object({
    id: z.string(),
    email: z.string(),
    status: z.string(),
    locale: z.string(),
    createdAt: z.string(),
    updatedAt: z.string(),
    deletedAt: z.string().optional(),
  }),
});

export type AccountStatusResponse = z.infer<typeof AccountStatusResponseSchema>;

// --- Role Management ---

export const RoleAssignmentRequestSchema = z.object({
  userId: z.string().uuid(),
  role: z.enum(['admin', 'support', 'auditor', 'billing']),
});

export type RoleAssignmentRequest = z.infer<typeof RoleAssignmentRequestSchema>;

export const RoleAssignmentResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  userId: z.string(),
  role: z.string(),
  granted: z.boolean(),
});

export type RoleAssignmentResponse = z.infer<typeof RoleAssignmentResponseSchema>;

export const RoleListResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  roles: z.array(AdminRoleSchema),
});

export type RoleListResponse = z.infer<typeof RoleListResponseSchema>;

// --- Account Data Export ---

export const AccountExportRequestSchema = z.object({
  includeAuditEvents: z.boolean().default(false),
  includeUsageRecords: z.boolean().default(false),
});

export type AccountExportRequest = z.infer<typeof AccountExportRequestSchema>;

export const AccountExportResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  exportId: z.string(),
  status: z.string(),
  downloadUrl: z.string().url().optional(),
  expiresAt: z.string().optional(),
});

export type AccountExportResponse = z.infer<typeof AccountExportResponseSchema>;

// --- Country-aware Pricing ---

export const CountryCurrencySchema = z.object({
  country: z.string().length(2), // ISO 3166-1 alpha-2
  countryName: z.string(),
  currency: z.string().length(3), // ISO 4217
  currencySymbol: z.string(),
  currencyExponent: z.number().int().min(0).max(3).default(2),
  isSupported: z.boolean().default(true),
});

export type CountryCurrency = z.infer<typeof CountryCurrencySchema>;

export const CountryCurrencyListResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  countries: z.array(CountryCurrencySchema),
});

export type CountryCurrencyListResponse = z.infer<typeof CountryCurrencyListResponseSchema>;

export const PlanAllowanceSchema = z.object({
  maxSessionSeconds: z.number().int().positive().nullable(),
  includedUsageSeconds: z.number().int().positive().nullable(),
  modelUsageMultipliers: z.record(z.string(), z.number().positive()).nullable(),
  creditsPurchasable: z.boolean(),
});

export const PlanPriceByCountrySchema = z.object({
  planId: z.string(),
  planName: z.string(),
  planFamily: z.string(),
  description: z.string().optional(),
  country: z.string().length(2).optional(),
  currency: z.string().length(3),
  amountCents: z.number().int().nonnegative(),
  billingInterval: z.enum(['weekly', 'monthly', 'yearly']),
  isAvailable: z.boolean(),
  tier: z.string().optional(),
  maxSessionSeconds: z.number().int().positive().nullable().optional(),
  includedUsageSeconds: z.number().int().positive().nullable().optional(),
  modelUsageMultipliers: z.record(z.string(), z.number().positive()).nullable().optional(),
  creditsPurchasable: z.boolean().optional(),
  priceVersion: z.string().nullable().optional(),
  pricingMode: z.enum(['manual_regional_override', 'automatic_conversion']).optional(),
});

export type PlanPriceByCountry = z.infer<typeof PlanPriceByCountrySchema>;

export const CountryResolutionResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  country: z.string().length(2),
  currency: z.string().length(3).nullable(),
  currencySymbol: z.string().nullable(),
  currencyExponent: z.number().int().nullable(),
  detectedBy: z.enum(['explicit', 'account', 'geolocation', 'default']),
  isSupported: z.boolean(),
  availableCurrencies: z.array(CountryCurrencySchema),
  trustGeoHeaders: z.boolean().optional(),
});

export type CountryResolutionResponse = z.infer<typeof CountryResolutionResponseSchema>;

export const PlanPricingResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  country: z.string().length(2),
  currency: z.string().length(3),
  currencySymbol: z.string(),
  currencyExponent: z.number().int(),
  source: z.enum(['live', 'cache']).optional(),
  retrievedAt: z.string().optional(),
  checkoutAvailable: z.boolean().optional(),
  plans: z.array(PlanPriceByCountrySchema),
});

export type PlanPricingResponse = z.infer<typeof PlanPricingResponseSchema>;

// --- Server-authoritative credit pricing ---

export const CreditTierSchema = z.object({
  minQuantity: z.number().int().positive(),
  maxQuantity: z.number().int().positive().nullable(),
  unitPriceCents: z.number().int().positive(),
  discountBps: z.number().int().min(0).max(9999),
  label: z.string().optional(),
});

export type CreditTier = z.infer<typeof CreditTierSchema>;

export const CreditPresetSchema = z.object({
  quantity: z.number().int().positive(),
  label: z.string().optional(),
  isFeatured: z.boolean(),
  totalCents: z.number().int().positive(),
  unitPriceCents: z.number().int().positive(),
  discountBps: z.number().int().min(0).max(9999),
  savingsCents: z.number().int().nonnegative(),
});

export type CreditPreset = z.infer<typeof CreditPresetSchema>;

export const CreditPriceBookSchema = z.object({
  priceBookId: z.string().uuid(),
  version: z.number().int().positive(),
  currency: z.string().length(3),
  region: z.string(),
  baseUnitPriceCents: z.number().int().positive(),
  minQuantity: z.number().int().positive(),
  maxQuantity: z.number().int().positive(),
  quantityStep: z.number().int().positive(),
  tiers: z.array(CreditTierSchema),
  presets: z.array(CreditPresetSchema),
});

export type CreditPriceBook = z.infer<typeof CreditPriceBookSchema>;

export const CreditPricingResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  source: z.enum(['live', 'cache']),
  retrievedAt: z.string(),
  checkoutAvailable: z.boolean(),
  region: z.string().length(2),
  currency: z.string().length(3),
  priceBook: CreditPriceBookSchema.nullable(),
  reason: z.string().optional(),
});

export type CreditPricingResponse = z.infer<typeof CreditPricingResponseSchema>;

export const CreditQuoteRequestSchema = z.object({
  country: z.string().length(2),
  currency: z.string().length(3),
  quantity: z.number().int().positive().max(100_000_000),
});

export type CreditQuoteRequest = z.infer<typeof CreditQuoteRequestSchema>;

export const CreditQuoteSchema = z.object({
  priceBookId: z.string().uuid(),
  pricingVersion: z.number().int().positive(),
  currency: z.string().length(3),
  region: z.string(),
  quantity: z.number().int().positive(),
  baseUnitPriceCents: z.number().int().positive(),
  unitPriceCents: z.number().int().positive(),
  totalCents: z.number().int().positive(),
  savingsCents: z.number().int().nonnegative(),
  discountBps: z.number().int().min(0).max(9999),
  tier: z.object({
    minQuantity: z.number().int().positive(),
    maxQuantity: z.number().int().positive().nullable(),
    label: z.string().optional(),
  }),
});

export type CreditQuote = z.infer<typeof CreditQuoteSchema>;

export const CreditQuoteResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  source: z.enum(['live', 'cache']),
  checkoutAvailable: z.boolean(),
  region: z.string().length(2),
  currency: z.string().length(3),
  quote: CreditQuoteSchema,
});

export type CreditQuoteResponse = z.infer<typeof CreditQuoteResponseSchema>;

export const CreditPurchaseRequestSchema = z.object({
  quantity: z.number().int().positive().max(100_000_000),
  currency: z.string().length(3),
  country: z.string().length(2).optional(),
  successUrl: z.string().url(),
  cancelUrl: z.string().url(),
});

export type CreditPurchaseRequest = z.infer<typeof CreditPurchaseRequestSchema>;

export const CreditPurchaseResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  checkoutUrl: z.string().url(),
  checkoutSessionId: z.string(),
  quote: CreditQuoteSchema,
});

export type CreditPurchaseResponse = z.infer<typeof CreditPurchaseResponseSchema>;

export const UserCountryPreferenceSchema = z.object({
  country: z.string().length(2).optional(),
});

export type UserCountryPreference = z.infer<typeof UserCountryPreferenceSchema>;

export const UserCountryResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  country: z.string().length(2),
  currency: z.string().length(3),
  currencySymbol: z.string(),
  detectedBy: z.enum(['user_preference', 'geolocation', 'default']),
});

export type UserCountryResponse = z.infer<typeof UserCountryResponseSchema>;

// --- AI Execution Modes and Billing ---

export const ExecutionModeSchema = z.enum([
  'cloud_only',
  'local_only',
  'local_plus_cloud',
  'byok_only',
  'byok_plus_local',
  'byok_plus_cloud',
]);

export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;

export const BillingOwnerSchema = z.enum(['veyra', 'user', 'shared']);

export type BillingOwner = z.infer<typeof BillingOwnerSchema>;

export const AIUsageDimensionSchema = z.enum([
  'input_tokens',
  'output_tokens',
  'audio_seconds',
  'tts_characters',
  'vision_images',
  'image_generations',
  'screen_understanding',
]);

export type AIUsageDimension = z.infer<typeof AIUsageDimensionSchema>;

export const AIInvokeRequestV2Schema = z.object({
  modelId: z.string().uuid(),
  capability: z.string().min(1),
  input: z.string().min(1),
  consent: z.boolean().refine((v) => v === true, {
    message: 'Consent is required for cloud AI execution',
  }),
  stream: z.boolean().default(false),
  executionMode: ExecutionModeSchema.default('cloud_only'),
  byokProvider: z.string().optional(),
  byokModelId: z.string().optional(),
  maxSpendCents: z.number().int().nonnegative().optional(),
});

export type AIInvokeRequestV2 = z.infer<typeof AIInvokeRequestV2Schema>;

export const AIInvokeResponseV2Schema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  result: z.string(),
  modelId: z.string(),
  capability: z.string(),
  executionMode: ExecutionModeSchema,
  billingOwner: BillingOwnerSchema,
  tokensInput: z.number().int().optional(),
  tokensOutput: z.number().int().optional(),
  audioSeconds: z.number().int().optional(),
  ttsCharacters: z.number().int().optional(),
  visionImages: z.number().int().optional(),
  costCents: z.number().int(),
  creditsUsed: z.number().int(),
  stream: z.boolean().default(false),
});

export type AIInvokeResponseV2 = z.infer<typeof AIInvokeResponseV2Schema>;

export const AIUsageRecordSchema = z.object({
  id: z.string(),
  userId: z.string(),
  modelId: z.string(),
  capability: z.string(),
  executionMode: ExecutionModeSchema,
  billingOwner: BillingOwnerSchema,
  tokensInput: z.number().int().optional(),
  tokensOutput: z.number().int().optional(),
  audioSeconds: z.number().int().optional(),
  ttsCharacters: z.number().int().optional(),
  visionImages: z.number().int().optional(),
  costCents: z.number().int(),
  creditsUsed: z.number().int(),
  createdAt: z.string(),
});

export type AIUsageRecord = z.infer<typeof AIUsageRecordSchema>;

export const AIUsageListResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  usage: z.array(AIUsageRecordSchema),
});

export type AIUsageListResponse = z.infer<typeof AIUsageListResponseSchema>;

export const SpendLimitSchema = z.object({
  userId: z.string(),
  modelId: z.string().optional(),
  capability: z.string().optional(),
  dailyLimitCents: z.number().int().nonnegative(),
  monthlyLimitCents: z.number().int().nonnegative(),
  isActive: z.boolean().default(true),
});

export type SpendLimit = z.infer<typeof SpendLimitSchema>;

// --- Pricing Engine ---

export const PricingRuleSchema = z.object({
  id: z.string(),
  modelId: z.string().optional(),
  providerId: z.string().optional(),
  modality: z.string().optional(),
  region: z.string().length(2).optional(),
  inputPricePerUnitCents: z.number().int().nonnegative(),
  outputPricePerUnitCents: z.number().int().nonnegative(),
  currency: z.string().length(3),
  effectiveFrom: z.string(),
  effectiveTo: z.string().optional(),
  isActive: z.boolean().default(true),
});

export type PricingRule = z.infer<typeof PricingRuleSchema>;

export const PricingRuleListResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  rules: z.array(PricingRuleSchema),
});

export type PricingRuleListResponse = z.infer<typeof PricingRuleListResponseSchema>;

export const CreatePricingRuleRequestSchema = z.object({
  modelId: z.string().optional(),
  providerId: z.string().optional(),
  modality: z.string().optional(),
  region: z.string().length(2).optional(),
  inputPricePerUnitCents: z.number().int().nonnegative(),
  outputPricePerUnitCents: z.number().int().nonnegative(),
  currency: z.string().length(3),
  effectiveFrom: z.string(),
  effectiveTo: z.string().optional(),
});

export type CreatePricingRuleRequest = z.infer<typeof CreatePricingRuleRequestSchema>;

export const CreditAdjustmentResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  userId: z.string(),
  amountCents: z.number().int(),
  newBalance: z.number().int(),
  transactionId: z.string(),
});

export type CreditAdjustmentResponse = z.infer<typeof CreditAdjustmentResponseSchema>;

export const SubscriptionStatusResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  subscription: z.object({
    id: z.string(),
    userId: z.string(),
    planId: z.string(),
    status: z.string(),
    currentPeriodStart: z.string(),
    currentPeriodEnd: z.string(),
    cancelAtPeriodEnd: z.boolean(),
  }),
});

export type SubscriptionStatusResponse = z.infer<typeof SubscriptionStatusResponseSchema>;

export const AdminStatsResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  totalUsers: z.number().int(),
  totalSubscriptions: z.number().int(),
  activeSubscriptions: z.number().int(),
  totalRevenueCents: z.number().int(),
  totalCreditsIssued: z.number().int(),
});

export type AdminStatsResponse = z.infer<typeof AdminStatsResponseSchema>;

// --- Exchange Rate ---
// Exchange rate data is used for indicative display conversion only.
// Checkout prices always come from verified plan pricing in the platform's own currency.
// Never trust client-supplied exchange rates for checkout authorization.

export const ExchangeRateSchema = z.object({
  baseCurrency: z.string().length(3),
  currency: z.string().length(3),
  rate: z.number().positive(),
  timestamp: z.string().datetime(),
  provider: z.string(),
  isLive: z.boolean(),
});

export type ExchangeRate = z.infer<typeof ExchangeRateSchema>;

export const ExchangeRateListResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  baseCurrency: z.string().length(3),
  rates: z.array(ExchangeRateSchema),
});

export type ExchangeRateListResponse = z.infer<typeof ExchangeRateListResponseSchema>;

export const ConvertCurrencyRequestSchema = z.object({
  amount: z.number().nonnegative(),
  fromCurrency: z.string().length(3),
  toCurrency: z.string().length(3),
});

export type ConvertCurrencyRequest = z.infer<typeof ConvertCurrencyRequestSchema>;

export const ConvertCurrencyResponseSchema = z.object({
  ok: z.literal(true),
  requestId: z.string(),
  amount: z.number().nonnegative(),
  fromCurrency: z.string().length(3),
  toCurrency: z.string().length(3),
  convertedAmount: z.number().nonnegative(),
  rate: z.number().positive(),
  isLive: z.boolean(),
  rateTimestamp: z.string().datetime(),
});

export type ConvertCurrencyResponse = z.infer<typeof ConvertCurrencyResponseSchema>;


