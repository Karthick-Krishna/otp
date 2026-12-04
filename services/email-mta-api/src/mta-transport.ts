import nodemailer from 'nodemailer';

export interface EmailInjectPayload {
  deliveryId: string;
  domainId: string;
  orgId: string;
  fromAddress: string;
  fromName: string;
  returnPath: string;
  to: string;
  subject: string;
  textBody: string;
  htmlBody: string;
  dkimSelector: string;
  dkimDomain: string;
  dkimPrivateKeyPem: string;
  dedicatedIpPool?: string;
}

export interface EmailInjectResult {
  messageId: string;
  route: string;
  accepted: boolean;
}

export class MtaDeliveryError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, message: string, retryable: boolean) {
    super(message);
    this.name = 'MtaDeliveryError';
    this.code = code;
    this.retryable = retryable;
  }
}

export async function injectEmailToMta(payload: EmailInjectPayload): Promise<EmailInjectResult> {
  const mode = (process.env.MTA_MODE || 'kumomta').toLowerCase();
  if (mode === 'kumomta') {
    return injectViaKumoMta(payload);
  }
  if (mode === 'postfix') {
    return injectViaPostfixSmtp(payload);
  }
  throw new MtaDeliveryError('UNSUPPORTED_MTA_MODE', `Unsupported MTA_MODE: ${mode}`, false);
}

async function injectViaKumoMta(payload: EmailInjectPayload): Promise<EmailInjectResult> {
  const endpoint = process.env.KUMOMTA_HTTP_URL || 'http://kumomta:8000/api/inject/v1';
  const authHeader = process.env.KUMOMTA_HTTP_AUTH_TOKEN;

  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (authHeader) {
    headers['authorization'] = `Bearer ${authHeader}`;
  }

  const body = {
    envelope_sender: payload.returnPath,
    recipients: [{ email: payload.to }],
    content: {
      from: {
        email: payload.fromAddress,
        name: payload.fromName,
      },
      subject: payload.subject,
      text_body: payload.textBody,
      html_body: payload.htmlBody,
      headers: {
        'X-OTP-Delivery-ID': payload.deliveryId,
        'X-OTP-Domain-ID': payload.domainId,
        'X-OTP-Org-ID': payload.orgId,
        'Feedback-ID': `${payload.orgId}:${payload.domainId}:otp:${payload.deliveryId}`,
        'Auto-Submitted': 'auto-generated',
      },
    },
    meta: {
      delivery_id: payload.deliveryId,
      domain_id: payload.domainId,
      org_id: payload.orgId,
      egress_pool: payload.dedicatedIpPool || 'otp-transactional',
      dkim_domain: payload.dkimDomain,
      dkim_selector: payload.dkimSelector,
    },
  };

  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    throw new MtaDeliveryError('KUMOMTA_UNREACHABLE', `KumoMTA HTTP injection unreachable: ${(err as Error).message}`, true);
  }

  const rawText = await response.text();
  if (!response.ok) {
    const retryable = response.status >= 500 || response.status === 429;
    throw new MtaDeliveryError(
      `KUMOMTA_HTTP_${response.status}`,
      `KumoMTA rejected message (${response.status}): ${rawText.slice(0, 240)}`,
      retryable
    );
  }

  let parsed: { success_count?: number; errors?: string[]; id?: string } = {};
  try {
    parsed = JSON.parse(rawText) as typeof parsed;
  } catch {
    // Non-JSON success response fallback
  }

  if (parsed.errors && parsed.errors.length > 0 && (parsed.success_count ?? 0) === 0) {
    throw new MtaDeliveryError('KUMOMTA_INJECT_REJECTED', parsed.errors.join('; '), false);
  }

  return {
    messageId: parsed.id || `<${payload.deliveryId}@${payload.dkimDomain}>`,
    route: `kumomta:${payload.dedicatedIpPool || 'otp-transactional'}`,
    accepted: true,
  };
}

async function injectViaPostfixSmtp(payload: EmailInjectPayload): Promise<EmailInjectResult> {
  const host = process.env.POSTFIX_SMTP_HOST || 'postfix';
  const port = Number(process.env.POSTFIX_SMTP_PORT || '587');
  const secure = process.env.POSTFIX_SMTP_SECURE === 'true';

  const transportConfig = {
    host,
    port,
    secure,
    requireTLS: process.env.POSTFIX_REQUIRE_TLS !== 'false',
    tls: {
      rejectUnauthorized: process.env.POSTFIX_TLS_REJECT_UNAUTHORIZED !== 'false',
    },
    ...(process.env.POSTFIX_SMTP_USER && process.env.POSTFIX_SMTP_PASS
      ? {
          auth: {
            user: process.env.POSTFIX_SMTP_USER,
            pass: process.env.POSTFIX_SMTP_PASS,
          },
        }
      : {}),
  };

  const transporter = nodemailer.createTransport(transportConfig);

  try {
    const info = await transporter.sendMail({
      envelope: {
        from: payload.returnPath,
        to: payload.to,
      },
      from: `"${payload.fromName}" <${payload.fromAddress}>`,
      to: payload.to,
      subject: payload.subject,
      text: payload.textBody,
      html: payload.htmlBody,
      headers: {
        'X-OTP-Delivery-ID': payload.deliveryId,
        'X-OTP-Domain-ID': payload.domainId,
        'X-OTP-Org-ID': payload.orgId,
        'Feedback-ID': `${payload.orgId}:${payload.domainId}:otp:${payload.deliveryId}`,
        'Auto-Submitted': 'auto-generated',
      },
      dkim: payload.dkimPrivateKeyPem
        ? {
            domainName: payload.dkimDomain,
            keySelector: payload.dkimSelector,
            privateKey: payload.dkimPrivateKeyPem,
          }
        : undefined,
    });

    return {
      messageId: info.messageId,
      route: `postfix:${host}:${port}`,
      accepted: info.accepted.length > 0,
    };
  } catch (err) {
    const smtpErr = err as Error & { responseCode?: number };
    const code = smtpErr.responseCode ?? 0;
    const retryable = code === 0 || (code >= 400 && code < 500);
    throw new MtaDeliveryError(
      code ? `SMTP_${code}` : 'POSTFIX_CONNECTION_ERROR',
      smtpErr.message,
      retryable
    );
  } finally {
    transporter.close();
  }
}
