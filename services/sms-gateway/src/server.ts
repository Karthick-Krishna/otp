import express, { type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  getAdminFirestore,
  recordAdminAlert,
  verifyInternalRequestSignature,
  type SmsSenderDoc,
} from '@otp-platform/shared';
import { validateAndBuildDltPayload } from './dlt.js';
import { SmppConnectionManager, SmppGatewayError } from './smpp-manager.js';

const seenNonces = new Map<string, number>();

interface RawBodyRequest extends Request {
  rawBody?: string;
}

function createHmacAuthMiddleware(secretProvider: () => string) {
  return (req: RawBodyRequest, res: Response, next: NextFunction): void => {
    const result = verifyInternalRequestSignature({
      method: req.method,
      path: req.originalUrl.split('?')[0],
      body: req.rawBody ?? '',
      secret: secretProvider(),
      timestampHeader: req.header('x-otp-timestamp'),
      nonceHeader: req.header('x-otp-nonce'),
      signatureHeader: req.header('x-otp-signature'),
      seenNonces,
    });
    if (!result.valid) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: result.reason });
      return;
    }
    next();
  };
}

const SendSmsSchema = z.object({
  deliveryId: z.string().min(4),
  orgId: z.string().min(4),
  senderConfigId: z.string().min(4),
  to: z.string().regex(/^\+[1-9]\d{7,14}$/, 'Must be E.164 phone number'),
  otpCode: z.string().regex(/^\d{4,8}$/),
  expiresInSeconds: z.number().int().min(30).max(3600),
  dltTemplateId: z.string().optional().default(''),
  purpose: z.string().min(1).max(64).default('verification'),
});

export function createSmsGatewayApp(manager: SmppConnectionManager) {
  const app = express();
  app.use(
    express.json({
      limit: '512kb',
      verify: (req, _res, buf) => {
        (req as RawBodyRequest).rawBody = buf.toString('utf8');
      },
    })
  );

  const authMiddleware = createHmacAuthMiddleware(
    () => process.env.INTERNAL_API_HMAC_SECRET || ''
  );

  app.get('/healthz', (_req, res) => {
    const routes = manager.getStatusSummary();
    const boundCount = routes.filter((r) => r.bound).length;
    res.status(boundCount > 0 ? 200 : 503).json({
      status: boundCount > 0 ? 'ok' : 'degraded_no_smsc_bound',
      service: 'sms-gateway',
      boundSmscs: boundCount,
      totalConfiguredSmscs: routes.length,
      routes,
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/internal/sms/routes', authMiddleware, (_req, res) => {
    res.json({ routes: manager.getStatusSummary() });
  });

  app.post('/internal/sms/send', authMiddleware, async (req, res) => {
    const parsed = SendSmsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'VALIDATION_ERROR', issues: parsed.error.issues });
      return;
    }

    const input = parsed.data;
    const db = getAdminFirestore();

    const senderSnap = await db.collection('smsSenders').doc(input.senderConfigId).get();
    if (!senderSnap.exists) {
      res.status(404).json({ error: 'SMS_SENDER_NOT_FOUND', retryable: false });
      return;
    }
    const sender = senderSnap.data() as SmsSenderDoc;
    if (sender.orgId !== input.orgId || sender.status !== 'active') {
      res.status(422).json({
        error: 'SMS_SENDER_INACTIVE',
        retryable: false,
        message: `Sender ${sender.senderId} is not active`,
      });
      return;
    }

    // Fail-closed: require an actively bound authorized operator SMSC
    const selectedConnection = manager.getRouteSnapshot(sender.smppConnectionId, input.to);
    if (!selectedConnection) {
      await recordAdminAlert(db, {
        category: 'smsc_connectivity',
        severity: 'critical',
        service: 'sms-gateway',
        orgId: input.orgId,
        deliveryId: input.deliveryId,
        message: 'SMS delivery rejected: no authorized operator SMSC connection is bound',
      }).catch(() => undefined);

      res.status(503).json({
        error: 'SMSC_NOT_BOUND',
        retryable: true,
        message: 'No authorized operator SMSC connection is bound. Carrier delivery is not simulated.',
      });
      return;
    }

    const dltCheck = validateAndBuildDltPayload({
      recipientPhone: input.to,
      sender,
      connection: selectedConnection,
      dltTemplateId: input.dltTemplateId,
      otpCode: input.otpCode,
      expiresInSeconds: input.expiresInSeconds,
      purpose: input.purpose,
    });

    if (!dltCheck.valid || !dltCheck.renderedMessage) {
      res.status(422).json({
        error: 'DLT_VALIDATION_FAILED',
        retryable: false,
        message: dltCheck.reason || 'DLT compliance validation failed',
      });
      return;
    }

    try {
      const result = await manager.submitSms({
        connectionId: selectedConnection.id,
        sourceAddr: sender.dltHeaderId || sender.senderId,
        destinationAddr: input.to,
        message: dltCheck.renderedMessage,
        tlvs: dltCheck.tlvParameters,
      });

      res.json({
        accepted: true,
        messageId: result.messageId,
        route: result.route,
      });
    } catch (err) {
      if (err instanceof SmppGatewayError) {
        res.status(err.retryable ? 503 : 422).json({
          error: err.code,
          retryable: err.retryable,
          message: err.message,
        });
        return;
      }
      res.status(500).json({ error: 'SMPP_GATEWAY_ERROR', retryable: true, message: (err as Error).message });
    }
  });

  return app;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const manager = new SmppConnectionManager();
  await manager.initializeFromFirestore().catch((err) => {
    console.error(
      JSON.stringify({
        level: 'warn',
        service: 'sms-gateway',
        msg: `Could not initialize SMSC connections from Firestore on startup: ${(err as Error).message}`,
      })
    );
  });

  const port = Number(process.env.PORT || '4200');
  const app = createSmsGatewayApp(manager);
  const server = app.listen(port, () => {
    console.log(JSON.stringify({ level: 'info', service: 'sms-gateway', msg: `Listening on :${port}` }));
  });

  process.on('SIGTERM', () => {
    manager.shutdown();
    server.close(() => process.exit(0));
  });
}
