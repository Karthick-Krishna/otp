import type { Timestamp } from 'firebase-admin/firestore';

export type OtpChannel = 'email' | 'sms';
export type EnvironmentMode = 'sandbox' | 'production';
export type OrgRole = 'owner' | 'admin' | 'member';

export interface UserDoc {
  uid: string;
  email: string;
  displayName: string;
  firstName?: string;
  lastName?: string;
  photoURL?: string;
  role: 'customer' | 'admin';
  orgIds: string[];
  lastLoginAt?: Timestamp;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface OrganizationDoc {
  id: string;
  name: string;
  ownerUid: string;
  memberUids: string[];
  memberRoles: Record<string, OrgRole>;
  plan: 'starter' | 'growth' | 'enterprise';
  status: 'active' | 'suspended';
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface ProjectOtpConfig {
  codeLength: number;
  ttlSeconds: number;
  maxAttempts: number;
  rateLimitPerHour: number;
}

export interface ProjectDoc {
  id: string;
  orgId: string;
  name: string;
  environment: EnvironmentMode;
  status: 'active' | 'paused';
  otpConfig: ProjectOtpConfig;
  defaultEmailDomainId?: string | null;
  defaultSmsSenderId?: string | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface ApiKeyDoc {
  id: string;
  orgId: string;
  projectId: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  environment: EnvironmentMode;
  scopes: Array<'otp:send' | 'otp:verify'>;
  revokedAt: Timestamp | null;
  lastUsedAt: Timestamp | null;
  createdByUid: string;
  createdAt: Timestamp;
}

export interface EmailDomainDoc {
  id: string;
  orgId: string;
  mode: 'custom_smtp' | 'managed_mta';
  domain: string;
  fromAddress: string;
  fromName: string;
  senderFirstName: string;
  senderLastName: string;
  smtpHost?: string;
  smtpPort?: number;
  smtpSecure?: boolean;
  smtpUsername?: string;
  hasSmtpPassword?: boolean;
  smtpVerified?: boolean;
  dkimSelector: string;
  dkimPublicKeyTxt: string;
  spfRecord: string;
  dmarcRecord: string;
  returnPathDomain: string;
  reverseDnsHost: string;
  dedicatedIp: string;
  verificationStatus: 'pending' | 'verified' | 'failed';
  dnsChecks: {
    spf: boolean;
    dkim: boolean;
    dmarc: boolean;
    mxOrReturnPath: boolean;
    reverseDns: boolean;
    checkedAt: Timestamp | null;
    details?: string;
  };
  reputation: {
    sentCount: number;
    deliveredCount: number;
    bounceCount: number;
    complaintCount: number;
    reputationScore: number;
  };
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/** Strictly server-only collection storing encrypted DKIM private keys and custom SMTP passwords */
export interface EmailDomainSecretDoc {
  domainId: string;
  orgId: string;
  dkimSelector: string;
  dkimPrivateKeyEncrypted: string;
  smtpPasswordEncrypted?: string;
  dedicatedIpPool: string;
  updatedAt: Timestamp;
}

export type DltRouteCategory = 'transactional' | 'service_implicit' | 'service_explicit';

export interface DltTemplateEntry {
  templateId: string;
  name: string;
  contentPattern: string;
  approved: boolean;
}

export interface SmsSenderDoc {
  id: string;
  orgId: string;
  senderId: string;
  countryCode: string;
  dltPrincipalEntityId: string;
  dltHeaderId: string;
  dltTemplates: DltTemplateEntry[];
  routeCategory: DltRouteCategory;
  smppConnectionId: string;
  maxTps: number;
  status: 'pending' | 'active' | 'suspended';
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

/** Strictly server-only collection storing authorized operator SMSC bind credentials */
export interface SmppConnectionDoc {
  id: string;
  name: string;
  operatorName: string;
  host: string;
  port: number;
  useTls: boolean;
  systemId: string;
  passwordEncrypted: string;
  systemType: string;
  bindMode: 'transceiver' | 'transmitter';
  interfaceVersion: '3.4';
  maxTps: number;
  priority: number;
  countryPrefixes: string[];
  dltTlvTags: {
    peIdTag: number;
    templateIdTag: number;
    telemarketerIdTag?: number;
  };
  telemarketerId?: string;
  enabled: boolean;
  updatedAt: Timestamp;
}

export type OtpChallengeStatus = 'pending' | 'verified' | 'expired' | 'locked';

export interface OtpChallengeDoc {
  id: string;
  orgId: string;
  projectId: string;
  channel: OtpChannel;
  recipientHash: string;
  recipientMasked: string;
  otpHash: string;
  attempts: number;
  maxAttempts: number;
  status: OtpChallengeStatus;
  expiresAt: Timestamp;
  ttlExpireAt: Timestamp;
  verifiedAt: Timestamp | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export type DeliveryStatus =
  | 'queued'
  | 'processing'
  | 'sent'
  | 'delivered'
  | 'bounced'
  | 'complained'
  | 'failed'
  | 'enqueue_failed';

export interface DeliveryAttemptLog {
  attempt: number;
  timestampIso: string;
  outcome: 'success' | 'transient_error' | 'permanent_error';
  providerCode?: string;
  message?: string;
}

export interface DeliveryRecordDoc {
  id: string;
  orgId: string;
  projectId: string;
  challengeId: string;
  channel: OtpChannel;
  recipientMasked: string;
  status: DeliveryStatus;
  attempts: number;
  processingLockId: string | null;
  providerMessageId: string | null;
  providerRoute: string | null;
  errorCode: string | null;
  errorMessage: string | null;
  idempotencyKey: string | null;
  attemptLogs: DeliveryAttemptLog[];
  sentAt: Timestamp | null;
  deliveredAt: Timestamp | null;
  createdAt: Timestamp;
  updatedAt: Timestamp;
}

export interface UsageAnalyticsDoc {
  id: string;
  orgId: string;
  projectId: string;
  date: string;
  emailQueued: number;
  emailSent: number;
  emailDelivered: number;
  emailBounced: number;
  emailComplained: number;
  smsQueued: number;
  smsSent: number;
  smsDelivered: number;
  smsFailed: number;
  otpVerified: number;
  updatedAt: Timestamp;
}

export interface CustomerSettingsDoc {
  orgId: string;
  defaultSenderFirstName: string;
  defaultSenderLastName: string;
  webhookUrl: string;
  alertEmail: string;
  defaultCountryCode: string;
  dltEntityId: string;
  updatedAt: Timestamp;
}

export interface AdminRecordDoc {
  id: string;
  category: 'mta_health' | 'smsc_connectivity' | 'worker_failure' | 'reputation_alert' | 'dlq_exhausted';
  severity: 'info' | 'warning' | 'critical';
  service: string;
  orgId?: string;
  projectId?: string;
  deliveryId?: string;
  message: string;
  metadata?: Record<string, string | number | boolean>;
  resolved: boolean;
  createdAt: Timestamp;
}

export interface RateLimitDoc {
  id: string;
  count: number;
  windowStartMs: number;
  ttlExpireAt: Timestamp;
  updatedAt: Timestamp;
}

export interface IdempotencyDoc {
  id: string;
  projectId: string;
  challengeId: string;
  deliveryId: string;
  expiresAtMs: number;
  ttlExpireAt: Timestamp;
  createdAt: Timestamp;
}

export interface EmailDeliveryJob {
  deliveryId: string;
  challengeId: string;
  orgId: string;
  projectId: string;
  domainId: string;
  recipientEmail: string;
  otpCode: string;
  expiresInSeconds: number;
  purpose: string;
  senderFirstName?: string;
  senderLastName?: string;
}

export interface SmsDeliveryJob {
  deliveryId: string;
  challengeId: string;
  orgId: string;
  projectId: string;
  senderConfigId: string;
  recipientPhone: string;
  otpCode: string;
  expiresInSeconds: number;
  dltTemplateId: string;
  purpose: string;
}
