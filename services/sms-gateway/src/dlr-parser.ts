export interface ParsedSmppDlr {
  messageId: string;
  stat: string;
  err: string;
  delivered: boolean;
  finalFailure: boolean;
  rawText: string;
}

/**
 * Parses standard SMPP v3.4 Delivery Receipt short_message payload:
 * "id:123456 sub:001 dlvrd:001 submit date:2612041410 done date:2612041411 stat:DELIVRD err:000 text:..."
 */
export function parseSmppDlrPayload(rawText: string): ParsedSmppDlr | null {
  if (!rawText) return null;
  const idMatch = rawText.match(/\bid:([^\s]+)/i);
  const statMatch = rawText.match(/\bstat:([A-Z]+)/i);
  const errMatch = rawText.match(/\berr:([^\s]+)/i);

  if (!idMatch || !statMatch) {
    return null;
  }

  const stat = statMatch[1].toUpperCase();
  const err = errMatch ? errMatch[1] : '000';
  const delivered = stat === 'DELIVRD';
  const finalFailure = ['EXPIRED', 'DELETED', 'UNDELIV', 'REJECTD'].includes(stat);

  return {
    messageId: idMatch[1],
    stat,
    err,
    delivered,
    finalFailure,
    rawText,
  };
}
