import smpp, { type SmppPdu, type SmppSession } from 'smpp';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import {
  decryptSecret,
  getAdminFirestore,
  recordAdminAlert,
  type SmppConnectionDoc,
} from '@otp-platform/shared';
import { parseSmppDlrPayload } from './dlr-parser.js';
import { TpsRateLimiter } from './rate-limiter.js';

export class SmppGatewayError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, message: string, retryable: boolean) {
    super(message);
    this.name = 'SmppGatewayError';
    this.code = code;
    this.retryable = retryable;
  }
}

const TRANSIENT_SMPP_STATUSES = new Set([
  0x00000008, // ESME_RSYSERR
  0x00000014, // ESME_RMSGQFUL
  0x00000058, // ESME_RTHROTTLED
  0x00000061, // ESME_RSCHEDULED
]);

interface ManagedSmscBind {
  config: SmppConnectionDoc;
  limiter: TpsRateLimiter;
  session: SmppSession | null;
  bound: boolean;
  reconnectTimer: NodeJS.Timeout | null;
  enquireTimer: NodeJS.Timeout | null;
  reconnectAttempt: number;
}

export function selectAuthorizedSmscRoute(
  binds: Array<{ config: SmppConnectionDoc; bound: boolean }>,
  preferredConnectionId: string | undefined,
  destinationPhone: string
): SmppConnectionDoc | null {
  const boundBinds = binds.filter((b) => b.bound && b.config.enabled);
  if (boundBinds.length === 0) return null;

  if (preferredConnectionId) {
    const exact = boundBinds.find((b) => b.config.id === preferredConnectionId);
    if (exact) return exact.config;
  }

  const normalizedPhone = destinationPhone.trim();
  const matching = boundBinds
    .filter((b) =>
      b.config.countryPrefixes.length === 0 ||
      b.config.countryPrefixes.some((p) => normalizedPhone.startsWith(p))
    )
    .sort((a, b) => a.config.priority - b.config.priority);

  return matching[0]?.config ?? null;
}

export class SmppConnectionManager {
  private readonly binds = new Map<string, ManagedSmscBind>();
  private stopped = false;

  async initializeFromFirestore(): Promise<void> {
    const db = getAdminFirestore();
    const snap = await db
      .collection('smppConnections')
      .where('enabled', '==', true)
      .orderBy('priority', 'asc')
      .get();

    for (const doc of snap.docs) {
      const config = doc.data() as SmppConnectionDoc;
      this.registerConnection(config);
    }
  }

  registerConnection(config: SmppConnectionDoc): void {
    if (this.binds.has(config.id)) {
      return;
    }
    const managed: ManagedSmscBind = {
      config,
      limiter: new TpsRateLimiter(config.maxTps),
      session: null,
      bound: false,
      reconnectTimer: null,
      enquireTimer: null,
      reconnectAttempt: 0,
    };
    this.binds.set(config.id, managed);
    if (config.enabled && !this.stopped) {
      this.connectBind(managed);
    }
  }

  private connectBind(managed: ManagedSmscBind): void {
    const { config } = managed;
    const protocol = config.useTls ? 'ssmpp' : 'smpp';
    const url = `${protocol}://${config.host}:${config.port}`;

    let password = '';
    try {
      const masterKey = process.env.ENCRYPTION_MASTER_KEY || '';
      password = decryptSecret(config.passwordEncrypted, masterKey);
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'error',
          service: 'sms-gateway',
          smscId: config.id,
          msg: `Failed to decrypt SMPP password: ${(err as Error).message}`,
        })
      );
      return;
    }

    const session = smpp.connect({ url });
    managed.session = session;

    session.on('connect', () => {
      const bindOptions = {
        system_id: config.systemId,
        password,
        system_type: config.systemType || '',
        interface_version: 0x34,
      };
      const bindCallback = (pdu: SmppPdu) => {
        if (pdu.command_status === 0) {
          managed.bound = true;
          managed.reconnectAttempt = 0;
          managed.enquireTimer = setInterval(() => {
            if (managed.bound && managed.session) {
              managed.session.enquire_link();
            }
          }, 25_000);
          console.log(
            JSON.stringify({
              level: 'info',
              service: 'sms-gateway',
              smscId: config.id,
              msg: `Bound to authorized SMSC ${config.operatorName} (${config.host}:${config.port})`,
            })
          );
        } else {
          managed.bound = false;
          void this.alertOperatorDisconnect(config, `SMPP bind rejected with status 0x${pdu.command_status.toString(16)}`);
          session.close();
        }
      };

      if (config.bindMode === 'transmitter') {
        session.bind_transmitter(bindOptions, bindCallback);
      } else {
        session.bind_transceiver(bindOptions, bindCallback);
      }
    });

    session.on('deliver_sm', (pdu: SmppPdu & { sequence_number?: number; response?: () => void }) => {
      if (typeof pdu.response === 'function') {
        pdu.response();
      }
      const rawMsg =
        typeof pdu.short_message === 'string'
          ? pdu.short_message
          : Buffer.isBuffer(pdu.short_message)
            ? pdu.short_message.toString('utf8')
            : pdu.short_message?.message?.toString() ?? '';

      const dlr = parseSmppDlrPayload(rawMsg);
      if (dlr) {
        void this.handleIncomingDlr(config.id, dlr);
      }
    });

    session.on('error', (err: Error) => {
      managed.bound = false;
      console.error(
        JSON.stringify({
          level: 'error',
          service: 'sms-gateway',
          smscId: config.id,
          msg: `SMPP session error: ${err.message}`,
        })
      );
    });

    session.on('close', () => {
      const wasBound = managed.bound;
      managed.bound = false;
      if (managed.enquireTimer) {
        clearInterval(managed.enquireTimer);
        managed.enquireTimer = null;
      }
      if (wasBound) {
        void this.alertOperatorDisconnect(config, 'SMPP session closed unexpectedly');
      }
      if (!this.stopped) {
        this.scheduleReconnect(managed);
      }
    });
  }

  private scheduleReconnect(managed: ManagedSmscBind): void {
    if (managed.reconnectTimer) return;
    managed.reconnectAttempt += 1;
    const delayMs = Math.min(60_000, 1000 * 2 ** Math.min(6, managed.reconnectAttempt));
    managed.reconnectTimer = setTimeout(() => {
      managed.reconnectTimer = null;
      if (!this.stopped) {
        this.connectBind(managed);
      }
    }, delayMs);
  }

  private async alertOperatorDisconnect(config: SmppConnectionDoc, reason: string): Promise<void> {
    try {
      const db = getAdminFirestore();
      await recordAdminAlert(db, {
        category: 'smsc_connectivity',
        severity: 'critical',
        service: 'sms-gateway',
        message: `SMSC ${config.operatorName} (${config.id}) unbound: ${reason}`,
        metadata: {
          smscId: config.id,
          host: config.host,
          port: config.port,
        },
      });
    } catch {
      // Avoid crashing gateway on alert failure
    }
  }

  private async handleIncomingDlr(
    smscId: string,
    dlr: NonNullable<ReturnType<typeof parseSmppDlrPayload>>
  ): Promise<void> {
    try {
      const db = getAdminFirestore();
      const snap = await db
        .collection('deliveryRecords')
        .where('providerMessageId', '==', dlr.messageId)
        .where('channel', '==', 'sms')
        .limit(1)
        .get();

      if (snap.empty) return;
      const doc = snap.docs[0];
      const data = doc.data() as { orgId: string; projectId: string };
      const nowTs = Timestamp.now();

      await doc.ref.update({
        status: dlr.delivered ? 'delivered' : dlr.finalFailure ? 'failed' : 'sent',
        errorCode: dlr.delivered ? null : `DLR_${dlr.stat}_${dlr.err}`,
        errorMessage: dlr.delivered ? null : dlr.rawText.slice(0, 240),
        deliveredAt: dlr.delivered ? nowTs : null,
        updatedAt: nowTs,
      });

      if (dlr.delivered || dlr.finalFailure) {
        const dateKey = new Date().toISOString().slice(0, 10);
        await db
          .collection('usageAnalytics')
          .doc(`${data.projectId}_${dateKey}`)
          .set(
            {
              id: `${data.projectId}_${dateKey}`,
              orgId: data.orgId,
              projectId: data.projectId,
              date: dateKey,
              [dlr.delivered ? 'smsDelivered' : 'smsFailed']: FieldValue.increment(1),
              updatedAt: nowTs,
            },
            { merge: true }
          );
      }

      console.log(
        JSON.stringify({
          level: 'info',
          service: 'sms-gateway',
          smscId,
          deliveryId: doc.id,
          stat: dlr.stat,
          msg: 'Processed SMPP DLR',
        })
      );
    } catch (err) {
      console.error(
        JSON.stringify({
          level: 'error',
          service: 'sms-gateway',
          msg: `Failed to persist DLR: ${(err as Error).message}`,
        })
      );
    }
  }

  getRouteSnapshot(preferredConnectionId: string | undefined, destinationPhone: string): SmppConnectionDoc | null {
    const entries = Array.from(this.binds.values()).map((b) => ({
      config: b.config,
      bound: b.bound,
    }));
    return selectAuthorizedSmscRoute(entries, preferredConnectionId, destinationPhone);
  }

  getStatusSummary() {
    return Array.from(this.binds.values()).map((b) => ({
      id: b.config.id,
      operatorName: b.config.operatorName,
      host: b.config.host,
      port: b.config.port,
      bound: b.bound,
      maxTps: b.config.maxTps,
      priority: b.config.priority,
    }));
  }

  async submitSms(params: {
    connectionId: string;
    sourceAddr: string;
    destinationAddr: string;
    message: string;
    tlvs?: Array<{ tag: number; type: 'string'; value: string }>;
  }): Promise<{ messageId: string; route: string }> {
    const managed = this.binds.get(params.connectionId);
    if (!managed || !managed.bound || !managed.session) {
      throw new SmppGatewayError(
        'SMSC_NOT_BOUND',
        `Authorized SMSC connection ${params.connectionId} is not bound`,
        true
      );
    }

    const acquired = await managed.limiter.waitForSlot(4000);
    if (!acquired) {
      throw new SmppGatewayError(
        'TPS_LIMIT_REACHED',
        `Throughput cap (${managed.config.maxTps} TPS) reached on SMSC ${managed.config.id}`,
        true
      );
    }

    const submitOptions: Record<string, unknown> = {
      source_addr_ton: 5, // Alphanumeric
      source_addr_npi: 0,
      source_addr: params.sourceAddr,
      dest_addr_ton: 1, // International E.164
      dest_addr_npi: 1,
      destination_addr: params.destinationAddr.replace(/^\+/, ''),
      registered_delivery: 1,
      short_message: params.message,
    };

    if (params.tlvs && params.tlvs.length > 0) {
      for (const tlv of params.tlvs) {
        submitOptions[`tlv_${tlv.tag.toString(16)}`] = tlv.value;
      }
    }

    const session = managed.session;
    return new Promise((resolve, reject) => {
      session.submit_sm(submitOptions, (pdu: SmppPdu) => {
        if (pdu.command_status === 0 && pdu.message_id) {
          resolve({
            messageId: pdu.message_id,
            route: `smpp:${managed.config.id}`,
          });
          return;
        }
        const retryable = TRANSIENT_SMPP_STATUSES.has(pdu.command_status);
        reject(
          new SmppGatewayError(
            `SMPP_0x${pdu.command_status.toString(16)}`,
            `SMSC submit_sm failed with command_status 0x${pdu.command_status.toString(16)}`,
            retryable
          )
        );
      });
    });
  }

  shutdown(): void {
    this.stopped = true;
    for (const managed of this.binds.values()) {
      if (managed.reconnectTimer) clearTimeout(managed.reconnectTimer);
      if (managed.enquireTimer) clearInterval(managed.enquireTimer);
      if (managed.session) managed.session.close();
    }
  }
}
