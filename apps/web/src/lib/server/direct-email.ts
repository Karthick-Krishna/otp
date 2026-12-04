import dns from 'node:dns/promises';
import nodemailer from 'nodemailer';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import {
  decryptSecret,
  getAdminFirestore,
  type EmailDeliveryJob,
  type EmailDomainDoc,
  type EmailDomainSecretDoc,
} from '@otp-platform/shared';

export async function inferSmtpSettings(domain: string, explicitHost?: string, explicitPort?: number): Promise<{
  host: string;
  port: number;
  secure: boolean;
}> {
  if (explicitHost && explicitHost.trim()) {
    const port = explicitPort ?? 587;
    return { host: explicitHost.trim(), port, secure: port === 465 };
  }

  try {
    const mx = await dns.resolveMx(domain);
    const primary = (mx.sort((a, b) => a.priority - b.priority)[0]?.exchange || '').toLowerCase();
    if (primary.includes('google.com') || primary.includes('googlemail.com')) {
      return { host: 'smtp.gmail.com', port: explicitPort ?? 465, secure: (explicitPort ?? 465) === 465 };
    }
    if (primary.includes('outlook.com') || primary.includes('protection.outlook.com')) {
      return { host: 'smtp.office365.com', port: explicitPort ?? 587, secure: (explicitPort ?? 587) === 465 };
    }
    if (primary.includes('zoho.in')) {
      return { host: 'smtp.zoho.in', port: explicitPort ?? 465, secure: (explicitPort ?? 465) === 465 };
    }
    if (primary.includes('zoho.eu')) {
      return { host: 'smtp.zoho.eu', port: explicitPort ?? 465, secure: (explicitPort ?? 465) === 465 };
    }
    if (primary.includes('zoho.com.au')) {
      return { host: 'smtp.zoho.com.au', port: explicitPort ?? 465, secure: (explicitPort ?? 465) === 465 };
    }
    if (primary.includes('zoho.')) {
      return { host: 'smtp.zoho.com', port: explicitPort ?? 465, secure: (explicitPort ?? 465) === 465 };
    }
    if (primary.includes('fastmail.')) {
      return { host: 'smtp.fastmail.com', port: explicitPort ?? 465, secure: (explicitPort ?? 465) === 465 };
    }
  } catch {
    // Fallback to standard domain SMTP convention
  }

  const port = explicitPort ?? 587;
  return { host: `smtp.${domain}`, port, secure: port === 465 };
}

export async function verifySmtpCredentials(params: {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
}): Promise<{ verified: boolean; error?: string }> {
  const transporter = nodemailer.createTransport({
    host: params.host,
    port: params.port,
    secure: params.secure,
    auth: { user: params.user, pass: params.pass },
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 10000,
  });

  try {
    await transporter.verify();
    return { verified: true };
  } catch (err) {
    return { verified: false, error: (err as Error).message };
  } finally {
    transporter.close();
  }
}

export async function dispatchEmailDirectSmtp(job: EmailDeliveryJob): Promise<{
  messageId: string;
  route: string;
  smtpResponse: string;
}> {
  const db = getAdminFirestore();
  const masterKey = process.env.ENCRYPTION_MASTER_KEY || '';
  const defaultDisplayName = process.env.SMTP_FROM_NAME || 'Coralgenz Verification';
  const fullName =
    [job.senderFirstName, job.senderLastName].filter(Boolean).join(' ').trim() || defaultDisplayName;

  let smtpHost = process.env.SMTP_HOST || process.env.DEFAULT_SMTP_HOST || '';
  let smtpPort = Number(process.env.SMTP_PORT || process.env.DEFAULT_SMTP_PORT || '587');
  const secureEnv = process.env.SMTP_SECURE || process.env.DEFAULT_SMTP_SECURE;
  let smtpSecure = secureEnv ? secureEnv === 'true' : smtpPort === 465;
  let smtpUser = process.env.SMTP_USER || process.env.DEFAULT_SMTP_USER || '';
  let smtpPass = process.env.SMTP_PASS || process.env.DEFAULT_SMTP_PASS || '';
  let fromAddress =
    process.env.SMTP_FROM_EMAIL || process.env.DEFAULT_FROM_EMAIL || smtpUser || 'contact@coralgenz.net';
  let route = `default-smtp:${fromAddress}`;

  if (job.domainId && job.domainId !== 'default' && job.domainId !== 'dom_default_coralgenz') {
    const [domSnap, secSnap] = await Promise.all([
      db.collection('emailDomains').doc(job.domainId).get(),
      db.collection('emailDomainSecrets').doc(job.domainId).get(),
    ]);

    if (!domSnap.exists) {
      throw new Error('Configured email domain not found');
    }
    const dom = domSnap.data() as EmailDomainDoc;
    const sec = secSnap.exists ? (secSnap.data() as EmailDomainSecretDoc) : undefined;

    if (dom.mode === 'custom_smtp' && dom.smtpHost && sec?.smtpPasswordEncrypted) {
      fromAddress = dom.fromAddress;
      smtpHost = dom.smtpHost;
      smtpPort = dom.smtpPort ?? 587;
      smtpSecure = dom.smtpSecure ?? smtpPort === 465;
      smtpUser = dom.smtpUsername || dom.fromAddress;
      smtpPass = decryptSecret(sec.smtpPasswordEncrypted, masterKey);
      route = `custom-smtp:${dom.domain}`;
    } else if (smtpHost && smtpUser && smtpPass) {
      route = `platform-relay:${dom.domain}`;
    }
  }

  if (!smtpHost || !smtpUser || !smtpPass) {
    throw new Error(
      'No email transport configured. Configure SMTP_HOST/SMTP_USER/SMTP_PASS, add custom SMTP credentials, or attach WORKER_ENQUEUE_URL.'
    );
  }

  const transporter = nodemailer.createTransport({
    host: smtpHost,
    port: smtpPort,
    secure: smtpSecure,
    auth: { user: smtpUser, pass: smtpPass },
    connectionTimeout: 10000,
    socketTimeout: 12000,
  });

  const minutes = Math.max(1, Math.round(job.expiresInSeconds / 60));
  const safePurpose = job.purpose.replace(/[<>&"]/g, '');
  const safeName = fullName.replace(/[\r\n"]/g, '').trim();

  try {
    const info = await transporter.sendMail({
      envelope: {
        from: smtpUser,
        to: job.recipientEmail,
      },
      from: {
        name: safeName,
        address: fromAddress,
      },
      replyTo: fromAddress,
      to: job.recipientEmail,
      subject: `${safeName} verification code: ${job.otpCode}`,
      text: `Your ${safeName} verification code is: ${job.otpCode}\n\nThis code expires in ${minutes} minute(s).\nReference: ${job.deliveryId}`,
      html: `<!doctype html>
<html lang="en">
  <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #0f172a; padding: 24px;">
    <h1 style="font-size: 20px; margin-bottom: 12px;">${safeName.replace(/[<>&]/g, '')} verification code</h1>
    <p style="font-size: 15px; line-height: 1.5;">Use the one-time code below to complete your ${safePurpose}:</p>
    <p style="font-size: 32px; font-weight: 700; letter-spacing: 6px; margin: 20px 0; color: #1d4ed8;">${job.otpCode}</p>
    <p style="font-size: 13px; color: #475569;">Sent by ${safeName.replace(/[<>&]/g, '')} • Expires in ${minutes} minute(s) • Ref: ${job.deliveryId}</p>
  </body>
</html>`,
      headers: {
        'X-OTP-Delivery-ID': job.deliveryId,
      },
    });

    if (!info.accepted || info.accepted.length === 0 || (info.rejected && info.rejected.length > 0)) {
      throw new Error(
        `SMTP server rejected recipient: ${info.rejected?.join(', ') || info.response || 'unknown reason'}`
      );
    }

    const nowTs = Timestamp.now();
    await db.collection('deliveryRecords').doc(job.deliveryId).update({
      status: 'sent',
      attempts: 1,
      providerMessageId: info.messageId,
      providerRoute: route,
      errorCode: null,
      errorMessage: null,
      sentAt: nowTs,
      updatedAt: nowTs,
    });

    const dateKey = new Date().toISOString().slice(0, 10);
    await db
      .collection('usageAnalytics')
      .doc(`${job.projectId}_${dateKey}`)
      .set(
        {
          id: `${job.projectId}_${dateKey}`,
          orgId: job.orgId,
          projectId: job.projectId,
          date: dateKey,
          emailSent: FieldValue.increment(1),
          updatedAt: nowTs,
        },
        { merge: true }
      );

    return {
      messageId: info.messageId,
      route,
      smtpResponse: info.response || '250 OK',
    };
  } finally {
    transporter.close();
  }
}
