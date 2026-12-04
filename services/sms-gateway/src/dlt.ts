import type { SmsSenderDoc, SmppConnectionDoc } from '@otp-platform/shared';

export interface DltValidationResult {
  valid: boolean;
  reason?: string;
  renderedMessage?: string;
  tlvParameters?: Array<{ tag: number; type: 'string'; value: string }>;
}

export function isIndianDestination(phone: string, sender: SmsSenderDoc): boolean {
  const normalized = phone.trim();
  return normalized.startsWith('+91') || sender.countryCode === '+91' || sender.countryCode === 'IN';
}

export function renderDltOtpMessage(
  templatePattern: string,
  otpCode: string,
  expiresInSeconds: number,
  purpose: string
): string {
  const minutes = String(Math.max(1, Math.round(expiresInSeconds / 60)));
  let msg = templatePattern;
  const replacements = [otpCode, minutes, purpose];
  for (const val of replacements) {
    if (msg.includes('{#var#}')) {
      msg = msg.replace('{#var#}', val);
    }
  }
  if (!msg.includes(otpCode)) {
    msg = `${msg} ${otpCode}`.trim();
  }
  return msg;
}

export function validateAndBuildDltPayload(params: {
  recipientPhone: string;
  sender: SmsSenderDoc;
  connection: SmppConnectionDoc;
  dltTemplateId: string;
  otpCode: string;
  expiresInSeconds: number;
  purpose: string;
}): DltValidationResult {
  const { recipientPhone, sender, connection, dltTemplateId, otpCode, expiresInSeconds, purpose } = params;

  if (!isIndianDestination(recipientPhone, sender)) {
    const minutes = Math.max(1, Math.round(expiresInSeconds / 60));
    return {
      valid: true,
      renderedMessage: `Your ${purpose} verification code is ${otpCode}. Valid for ${minutes} min(s).`,
      tlvParameters: [],
    };
  }

  if (!/^\d{15,22}$/.test(sender.dltPrincipalEntityId)) {
    return { valid: false, reason: 'Invalid Indian DLT Principal Entity ID format' };
  }

  if (!/^[A-Za-z0-9]{3,11}$/.test(sender.dltHeaderId || sender.senderId)) {
    return { valid: false, reason: 'Invalid Indian DLT Header / Sender ID' };
  }

  const template = sender.dltTemplates.find((t) => t.templateId === dltTemplateId && t.approved);
  if (!template) {
    return { valid: false, reason: `DLT template ${dltTemplateId} not found or not approved` };
  }

  const renderedMessage = renderDltOtpMessage(template.contentPattern, otpCode, expiresInSeconds, purpose);

  const tlvParameters: Array<{ tag: number; type: 'string'; value: string }> = [
    {
      tag: connection.dltTlvTags.peIdTag || 0x1400,
      type: 'string',
      value: sender.dltPrincipalEntityId,
    },
    {
      tag: connection.dltTlvTags.templateIdTag || 0x1401,
      type: 'string',
      value: template.templateId,
    },
  ];

  if (connection.dltTlvTags.telemarketerIdTag && connection.telemarketerId) {
    tlvParameters.push({
      tag: connection.dltTlvTags.telemarketerIdTag,
      type: 'string',
      value: connection.telemarketerId,
    });
  }

  return {
    valid: true,
    renderedMessage,
    tlvParameters,
  };
}
