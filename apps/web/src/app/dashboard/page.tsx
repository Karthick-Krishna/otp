'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { signOut } from 'firebase/auth';
import { getFirebaseClientAuth, isFirebaseClientConfigured } from '@/lib/firebase-client';

type TabKey = 'overview' | 'domains' | 'keys' | 'playground' | 'sms';

interface OverviewResponse {
  defaultFromEmail?: string;
  session: {
    uid: string;
    email: string;
    displayName: string;
    firstName: string;
    lastName: string;
    orgId: string;
    orgRole: string;
  };
  organization: { id: string; name: string; plan: string; status: string } | null;
  projects: Array<{
    id: string;
    name: string;
    environment: string;
    status: string;
    defaultEmailDomainId?: string | null;
    defaultSmsSenderId?: string | null;
  }>;
  apiKeys: Array<{
    id: string;
    projectId: string;
    name: string;
    keyPrefix: string;
    environment: string;
    scopes: string[];
    revokedAt: string | null;
    createdAt: string | null;
  }>;
  emailDomains: Array<{
    id: string;
    mode?: 'custom_smtp' | 'managed_mta';
    domain: string;
    fromAddress: string;
    fromName: string;
    senderFirstName?: string;
    senderLastName?: string;
    smtpHost?: string;
    smtpPort?: number;
    hasSmtpPassword?: boolean;
    smtpVerified?: boolean;
    dkimSelector: string;
    dkimPublicKeyTxt: string;
    spfRecord: string;
    dmarcRecord: string;
    returnPathDomain: string;
    reverseDnsHost: string;
    verificationStatus: 'pending' | 'verified' | 'failed';
    dnsChecks?: {
      spf: boolean;
      dkim: boolean;
      dmarc: boolean;
      mxOrReturnPath: boolean;
      reverseDns: boolean;
      details?: string;
    };
    reputation: {
      sentCount: number;
      deliveredCount: number;
      bounceCount: number;
      complaintCount: number;
      reputationScore: number;
    };
  }>;
  smsSenders: Array<{
    id: string;
    senderId: string;
    countryCode: string;
    dltPrincipalEntityId: string;
    smppConnectionId: string;
    maxTps: number;
    status: string;
  }>;
  deliveries: Array<{
    id: string;
    projectId: string;
    challengeId: string;
    channel: 'email' | 'sms';
    recipientMasked: string;
    status: string;
    attempts: number;
    providerRoute: string | null;
    errorCode: string | null;
    errorMessage?: string | null;
  }>;
  analytics: Array<{
    date: string;
    emailSent?: number;
    emailDelivered?: number;
    smsSent?: number;
    smsDelivered?: number;
    otpVerified?: number;
  }>;
  settings: {
    defaultSenderFirstName?: string;
    defaultSenderLastName?: string;
    webhookUrl: string;
    alertEmail: string;
    defaultCountryCode: string;
    dltEntityId: string;
  } | null;
}

export default function DashboardPage() {
  const [activeTab, setActiveTab] = useState<TabKey>('overview');
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [signingOut, setSigningOut] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [newRawKey, setNewRawKey] = useState('');

  // Default sender First & Last name
  const [defaultFirstName, setDefaultFirstName] = useState('Coralgenz');
  const [defaultLastName, setDefaultLastName] = useState('Verification');
  const [defaultWaitSeconds, setDefaultWaitSeconds] = useState(0);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Custom email domain setup (Sending domain + First/Last Name + optional SMTP password)
  const [customDomain, setCustomDomain] = useState('');
  const [customFirstName, setCustomFirstName] = useState('');
  const [customLastName, setCustomLastName] = useState('');
  const [showOptionalSmtp, setShowOptionalSmtp] = useState(false);
  const [customPassword, setCustomPassword] = useState('');
  const [showCustomPass, setShowCustomPass] = useState(false);
  const [smtpUsername, setSmtpUsername] = useState('');
  const [smtpHost, setSmtpHost] = useState('');
  const [smtpPort, setSmtpPort] = useState('587');
  const [savingDomain, setSavingDomain] = useState(false);

  // Per-domain inline name editing
  const [editingDomainId, setEditingDomainId] = useState<string | null>(null);
  const [editFirstName, setEditFirstName] = useState('');
  const [editLastName, setEditLastName] = useState('');

  // API keys & projects
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const [keyName, setKeyName] = useState('');

  // Playground
  const [pgApiKey, setPgApiKey] = useState('');
  const [pgRecipient, setPgRecipient] = useState('');
  const [pgDomainId, setPgDomainId] = useState('');
  const [pgChallengeId, setPgChallengeId] = useState('');
  const [pgOtpCode, setPgOtpCode] = useState('');
  const [pgOutput, setPgOutput] = useState('');

  // Optional SMS
  const [senderId, setSenderId] = useState('');
  const [dltEntityId, setDltEntityId] = useState('');
  const [dltTemplateId, setDltTemplateId] = useState('');
  const [dltPattern, setDltPattern] = useState('Your OTP is {#var#}. Valid for {#var#} minutes.');

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/v1/dashboard/overview', { cache: 'no-store' });
      if (res.status === 401) {
        window.location.assign('/login');
        return;
      }
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(err.message || 'Failed to load workspace');
      }
      const json = (await res.json()) as OverviewResponse;
      setData(json);
      setSelectedProjectId((prev) => prev || json.projects[0]?.id || '');
      if (json.settings) {
        setDefaultFirstName(json.settings.defaultSenderFirstName || 'Coralgenz');
        setDefaultLastName(json.settings.defaultSenderLastName ?? 'Verification');
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (defaultWaitSeconds <= 0) return;
    const timer = setInterval(() => {
      setDefaultWaitSeconds((prev) => (prev > 1 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [defaultWaitSeconds]);

  async function copyToClipboard(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => {
        setCopiedKey((cur) => (cur === key ? null : cur));
      }, 2000);
    } catch {
      setError('Clipboard copy failed; select and copy manually.');
    }
  }

  async function pasteDomainFromClipboard() {
    try {
      const text = (await navigator.clipboard.readText()).trim();
      if (text) setCustomDomain(text);
    } catch {
      setError('Clipboard read permission denied; paste directly with Cmd+V / Ctrl+V.');
    }
  }

  async function handleLogout() {
    if (signingOut) return;
    setSigningOut(true);
    try {
      if (isFirebaseClientConfigured()) {
        await Promise.race([
          signOut(getFirebaseClientAuth()).catch(() => undefined),
          new Promise((resolve) => setTimeout(resolve, 1500)),
        ]);
      }
      await fetch('/api/auth/logout', {
        method: 'POST',
        signal: AbortSignal.timeout(4000),
      }).catch(() => undefined);
    } finally {
      window.location.assign('/login');
    }
  }

  async function handleSaveDefaultSender(e: FormEvent) {
    e.preventDefault();
    setError('');
    setNotice('');
    const res = await fetch('/api/v1/dashboard/settings', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        defaultSenderFirstName: defaultFirstName,
        defaultSenderLastName: defaultLastName,
        alertEmail: data?.settings?.alertEmail || data?.session.email || '',
        webhookUrl: data?.settings?.webhookUrl || '',
        defaultCountryCode: data?.settings?.defaultCountryCode || '+91',
        dltEntityId: data?.settings?.dltEntityId || '',
      }),
    });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { message?: string };
      setError(err.message || 'Failed to save default sender name');
      return;
    }
    setDefaultWaitSeconds(120);
    setNotice(
      'Default email sender First & Last name saved to Firestore. Please wait up to 120 seconds for the updated sender name to configure.'
    );
    await loadOverview();
  }

  async function handleAddCustomDomain(e: FormEvent) {
    e.preventDefault();
    setError('');
    setNotice('');
    setSavingDomain(true);
    try {
      const res = await fetch('/api/v1/dashboard/email-domains', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          domain: customDomain.trim().toLowerCase(),
          senderFirstName: customFirstName.trim(),
          senderLastName: customLastName.trim(),
          password: showOptionalSmtp && customPassword ? customPassword : undefined,
          smtpUsername: showOptionalSmtp && smtpUsername.trim() ? smtpUsername.trim() : undefined,
          smtpHost: showOptionalSmtp && smtpHost.trim() ? smtpHost.trim() : undefined,
          smtpPort: showOptionalSmtp && smtpPort ? Number(smtpPort) : undefined,
          projectId: selectedProjectId || undefined,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        emailDomain?: { domain: string; smtpVerified?: boolean };
        message?: string;
      };
      if (!res.ok) {
        setError(json.message || 'Could not add custom sending domain');
        return;
      }
      setCustomDomain('');
      setCustomPassword('');
      setSmtpUsername('');
      setCustomFirstName('');
      setCustomLastName('');
      setSmtpHost('');
      setNotice(
        json.emailDomain?.smtpVerified
          ? `Sending domain ${json.emailDomain.domain} verified via SMTP and stored on Firebase.`
          : `Sending domain ${json.emailDomain?.domain || ''} registered with DKIM keys on Firebase. Publish the DNS records below and click Verify DNS.`
      );
      await loadOverview();
    } finally {
      setSavingDomain(false);
    }
  }

  async function handleSaveDomainName(domainId: string) {
    setError('');
    setNotice('');
    const res = await fetch('/api/v1/dashboard/email-domains', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        domainId,
        senderFirstName: editFirstName.trim(),
        senderLastName: editLastName.trim(),
      }),
    });
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as { message?: string };
      setError(json.message || 'Failed to update sender name');
      return;
    }
    setEditingDomainId(null);
    setNotice('Custom domain sender First & Last name updated in Firestore.');
    await loadOverview();
  }

  async function handleDeleteDomain(domainId: string) {
    setError('');
    setNotice('');
    const res = await fetch('/api/v1/dashboard/email-domains', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ domainId }),
    });
    if (res.ok) {
      setNotice('Custom email domain removed.');
      await loadOverview();
    }
  }

  async function handleVerifyDns(domainId: string) {
    setError('');
    setNotice('Checking live SPF, DKIM, DMARC, and MX records via public DNS...');
    const res = await fetch('/api/v1/dashboard/email-domains/verify', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ domainId }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      verificationStatus?: string;
      dnsChecks?: { allVerified?: boolean; details?: string };
      message?: string;
    };
    if (res.ok) {
      if (json.dnsChecks?.allVerified) {
        setNotice('All DNS records (SPF, DKIM, DMARC, MX) verified successfully!');
      } else {
        setError(
          `DNS verification incomplete (${json.verificationStatus}): ${json.dnsChecks?.details || 'Check missing records below.'}`
        );
      }
      await loadOverview();
    } else {
      setError(json.message || 'DNS verification failed');
    }
  }

  async function handleSetProjectSender(domainId: string) {
    if (!selectedProjectId) return;
    const res = await fetch('/api/v1/dashboard/projects', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: selectedProjectId,
        defaultEmailDomainId: domainId || null,
      }),
    });
    if (res.ok) {
      setNotice(domainId ? 'Active project sender switched to custom domain.' : 'Active project sender switched to Default Setup.');
      await loadOverview();
    }
  }

  async function handleCreateApiKey(e: FormEvent) {
    e.preventDefault();
    setError('');
    setNotice('');
    setNewRawKey('');
    const res = await fetch('/api/v1/dashboard/api-keys', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: selectedProjectId,
        name: keyName.trim() || 'Production Key',
      }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      apiKey?: { rawKey: string };
      message?: string;
    };
    if (!res.ok || !json.apiKey) {
      setError(json.message || 'Failed to generate API key');
      return;
    }
    setKeyName('');
    setNewRawKey(json.apiKey.rawKey);
    setPgApiKey(json.apiKey.rawKey);
    setNotice('API key generated and hash stored in Cloud Firestore.');
    await loadOverview();
  }

  async function handleRevokeKey(keyId: string) {
    const res = await fetch('/api/v1/dashboard/api-keys', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ keyId }),
    });
    if (res.ok) {
      setNotice('API key revoked.');
      await loadOverview();
    }
  }

  async function handlePlaygroundSend(e: FormEvent) {
    e.preventDefault();
    setError('');
    setPgOutput('Sending OTP...');
    const res = await fetch('/api/v1/otp/send', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${pgApiKey.trim()}`,
        'idempotency-key': `pg_${Date.now()}`,
      },
      body: JSON.stringify({
        channel: 'email',
        recipient: pgRecipient.trim(),
        ...(pgDomainId ? { emailDomainId: pgDomainId } : {}),
        purpose: 'verification',
      }),
    });
    const json = (await res.json().catch(() => ({}))) as { challengeId?: string };
    setPgOutput(JSON.stringify({ status: res.status, body: json }, null, 2));
    if (json.challengeId) {
      setPgChallengeId(json.challengeId);
    }
    await loadOverview();
  }

  async function handlePlaygroundVerify(e: FormEvent) {
    e.preventDefault();
    setError('');
    setPgOutput('Verifying OTP...');
    const res = await fetch('/api/v1/otp/verify', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${pgApiKey.trim()}`,
      },
      body: JSON.stringify({
        challengeId: pgChallengeId.trim(),
        code: pgOtpCode.trim(),
      }),
    });
    const json = await res.json().catch(() => ({}));
    setPgOutput(JSON.stringify({ status: res.status, body: json }, null, 2));
    await loadOverview();
  }

  async function handleAddSmsSender(e: FormEvent) {
    e.preventDefault();
    setError('');
    setNotice('');
    const res = await fetch('/api/v1/dashboard/sms-senders', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        senderId,
        dltHeaderId: senderId,
        dltPrincipalEntityId: dltEntityId,
        templateId: dltTemplateId,
        contentPattern: dltPattern,
        projectId: selectedProjectId || undefined,
      }),
    });
    if (!res.ok) {
      const json = (await res.json().catch(() => ({}))) as { message?: string };
      setError(json.message || 'Failed to save SMS sender');
      return;
    }
    setSenderId('');
    setDltTemplateId('');
    setNotice('SMS sender & Indian DLT template saved to Firestore.');
    await loadOverview();
  }

  const defaultEmail = data?.defaultFromEmail || 'contact@coralgenz.net';
  const defaultDisplayName = [defaultFirstName, defaultLastName].filter(Boolean).join(' ') || 'Coralgenz Verification';
  const activeProject = data?.projects.find((p) => p.id === selectedProjectId) || data?.projects[0];
  const totals = (data?.analytics || []).reduce(
    (acc, row) => ({
      emailSent: acc.emailSent + (row.emailSent || 0),
      emailDelivered: acc.emailDelivered + (row.emailDelivered || 0),
      otpVerified: acc.otpVerified + (row.otpVerified || 0),
    }),
    { emailSent: 0, emailDelivered: 0, otpVerified: 0 }
  );

  return (
    <div>
      <header className="site-header">
        <div className="container site-header-inner">
          <Link href="/" className="brand">
            OTP Mail &amp; SMS Cloud
          </Link>
          <nav aria-label="Dashboard">
            <ul className="nav-links">
              <li>
                <Link href="/dashboard" aria-current="page">
                  Control Plane
                </Link>
              </li>
              <li>
                <span className="hint">{data?.session.email}</span>
              </li>
              <li>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => void handleLogout()}
                  disabled={signingOut}
                >
                  {signingOut ? 'Signing out...' : 'Sign out'}
                </button>
              </li>
            </ul>
          </nav>
        </div>
      </header>

      <main className="container" style={{ paddingBlock: '2rem' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '1rem' }}>
          <div>
            <h1 style={{ margin: 0 }}>{data?.organization?.name || 'Workspace'}</h1>
            <p className="hint" style={{ marginTop: '0.25rem' }}>
              Isolated Firebase Workspace: <code>{data?.organization?.id || '...'}</code>
            </p>
          </div>
        </div>

        <div className="tab-bar" role="tablist" aria-label="Control plane sections">
          {(
            [
              ['overview', 'Overview & Default Sender'],
              ['domains', 'Custom Email (Coming Soon)'],
              ['keys', 'API Keys'],
              ['playground', 'Test OTP & Logs'],
              ['sms', 'Phone OTP (SMS)'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={activeTab === key}
              className={`btn ${activeTab === key ? 'btn-primary' : 'btn-secondary'}`}
              onClick={() => setActiveTab(key)}
            >
              {label}
            </button>
          ))}
        </div>

        {notice && (
          <p role="status" className="card" style={{ borderColor: 'var(--success)', marginBlockEnd: '1rem' }}>
            {notice}
          </p>
        )}
        {error && (
          <p role="alert" className="card" style={{ borderColor: 'var(--danger)', color: 'var(--danger)', marginBlockEnd: '1rem' }}>
            {error}
          </p>
        )}

        {loading && !data ? (
          <p>Loading your Firebase workspace...</p>
        ) : (
          <>
            {activeTab === 'overview' && (
              <section style={{ display: 'grid', gap: '1.5rem' }}>
                <div className="grid-cards" aria-label="Usage analytics summary">
                  <article className="card">
                    <div className="hint">Emails Sent</div>
                    <div style={{ fontSize: '1.75rem', fontWeight: 700 }}>{totals.emailSent}</div>
                  </article>
                  <article className="card">
                    <div className="hint">OTPs Verified</div>
                    <div style={{ fontSize: '1.75rem', fontWeight: 700 }}>{totals.otpVerified}</div>
                  </article>
                  <article className="card">
                    <div className="hint">Custom Email Domains</div>
                    <div style={{ fontSize: '1.75rem', fontWeight: 700 }}>{data?.emailDomains.length || 0}</div>
                  </article>
                  <article className="card">
                    <div className="hint">Active API Keys</div>
                    <div style={{ fontSize: '1.75rem', fontWeight: 700 }}>
                      {data?.apiKeys.filter((k) => !k.revokedAt).length || 0}
                    </div>
                  </article>
                </div>

                <form className="card" style={{ maxInlineSize: '42rem' }} onSubmit={handleSaveDefaultSender}>
                  <h2 style={{ marginTop: 0 }}>Default Setup — Ready Out of the Box</h2>
                  <p className="hint" style={{ marginBlockEnd: '1rem' }}>
                    Your account sends OTPs by default from <code>{defaultEmail}</code> with zero setup. Generate an API key and start sending, or customize your sender First &amp; Last Name below.
                  </p>
                  <div className="grid-cards">
                    <div className="field">
                      <label htmlFor="def-first">First name</label>
                      <input
                        id="def-first"
                        className="input"
                        required
                        maxLength={80}
                        value={defaultFirstName}
                        onChange={(e) => setDefaultFirstName(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="def-last">Last name</label>
                      <input
                        id="def-last"
                        className="input"
                        maxLength={80}
                        value={defaultLastName}
                        onChange={(e) => setDefaultLastName(e.target.value)}
                      />
                    </div>
                  </div>
                  <p className="hint" style={{ marginBlockEnd: '0.5rem' }}>
                    From preview: <strong>&ldquo;{defaultDisplayName}&rdquo; &lt;{defaultEmail}&gt;</strong>
                  </p>
                  <p className="hint" role="note" style={{ marginBlockEnd: '1rem' }}>
                    Note: After changing the default sender name, please wait up to <strong>120 seconds</strong> to configure
                    {defaultWaitSeconds > 0 ? ` (${defaultWaitSeconds}s remaining)` : ''}.
                  </p>
                  <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap' }}>
                    <button type="submit" className="btn btn-primary">
                      Save Default Name
                    </button>
                    {activeProject?.defaultEmailDomainId &&
                      activeProject.defaultEmailDomainId !== 'dom_default_coralgenz' && (
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() => void handleSetProjectSender('')}
                        >
                          Switch Active API Sender to {defaultEmail}
                        </button>
                      )}
                  </div>
                </form>
              </section>
            )}

            {activeTab === 'domains' && (
              <section style={{ display: 'grid', gap: '1.5rem' }}>
                <form className="card" onSubmit={handleSaveDefaultSender}>
                  <h2 style={{ marginTop: 0 }}>Default Setup ({defaultEmail}) — Sender Name</h2>
                  <p className="hint" style={{ marginBlockEnd: '1rem' }}>
                    Ready to send immediately without adding a custom domain. Preview: <strong>&ldquo;{defaultDisplayName}&rdquo; &lt;{defaultEmail}&gt;</strong>
                  </p>
                  <div className="grid-cards">
                    <div className="field">
                      <label htmlFor="dom-def-first">First name</label>
                      <input
                        id="dom-def-first"
                        className="input"
                        required
                        maxLength={80}
                        value={defaultFirstName}
                        onChange={(e) => setDefaultFirstName(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="dom-def-last">Last name</label>
                      <input
                        id="dom-def-last"
                        className="input"
                        maxLength={80}
                        value={defaultLastName}
                        onChange={(e) => setDefaultLastName(e.target.value)}
                      />
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'center' }}>
                    <button type="submit" className="btn btn-secondary">
                      Save Default Name
                    </button>
                    <span className="hint" role="note">
                      Note: After changing the default name, wait up to <strong>120 seconds</strong> to configure
                      {defaultWaitSeconds > 0 ? ` (${defaultWaitSeconds}s remaining)` : ''}.
                    </span>
                  </div>
                </form>

                <form className="card" onSubmit={handleAddCustomDomain} style={{ opacity: 0.72 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBlockEnd: '0.5rem' }}>
                    <h2 style={{ margin: 0 }}>Custom Email Verification</h2>
                    <span className="badge badge-warning">Coming Soon</span>
                  </div>
                  <p className="hint" style={{ marginBlockEnd: '1rem' }}>
                    Custom email domain verification is frozen (Coming Soon). All OTP emails currently send reliably from the default domain <code>{defaultEmail}</code>.
                  </p>
                  <fieldset disabled style={{ border: 0, padding: 0, margin: 0 }}>
                    <legend className="visually-hidden">Custom Email Verification (Coming Soon)</legend>
                  <div className="grid-cards">
                    <div className="field">
                      <label htmlFor="dom-domain">Sending domain</label>
                      <div className="password-wrap">
                        <input
                          id="dom-domain"
                          className="input"
                          required
                          placeholder="yourdomain.com"
                          value={customDomain}
                          onChange={(e) => setCustomDomain(e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn btn-secondary"
                          onClick={() => void pasteDomainFromClipboard()}
                        >
                          Paste
                        </button>
                      </div>
                    </div>
                    <div className="field">
                      <label htmlFor="dom-first">First name</label>
                      <input
                        id="dom-first"
                        className="input"
                        required
                        maxLength={80}
                        placeholder="Acme"
                        value={customFirstName}
                        onChange={(e) => setCustomFirstName(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="dom-last">Last name</label>
                      <input
                        id="dom-last"
                        className="input"
                        maxLength={80}
                        placeholder="Auth"
                        value={customLastName}
                        onChange={(e) => setCustomLastName(e.target.value)}
                      />
                    </div>
                  </div>

                  <div style={{ marginBlockEnd: '1rem' }}>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => setShowOptionalSmtp((v) => !v)}
                    >
                      {showOptionalSmtp ? 'Hide SMTP login (optional)' : 'Use custom SMTP login / password (optional)'}
                    </button>
                  </div>

                  {showOptionalSmtp && (
                    <div className="grid-cards">
                      <div className="field">
                        <label htmlFor="smtp-user">SMTP login email (optional)</label>
                        <input
                          id="smtp-user"
                          type="email"
                          className="input"
                          placeholder={customDomain ? `noreply@${customDomain}` : 'noreply@yourdomain.com'}
                          value={smtpUsername}
                          onChange={(e) => setSmtpUsername(e.target.value)}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="dom-pass">SMTP password</label>
                        <div className="password-wrap">
                          <input
                            id="dom-pass"
                            type={showCustomPass ? 'text' : 'password'}
                            className="input"
                            placeholder="SMTP / App password"
                            value={customPassword}
                            onChange={(e) => setCustomPassword(e.target.value)}
                          />
                          <button
                            type="button"
                            className="btn btn-secondary"
                            aria-pressed={showCustomPass}
                            onClick={() => setShowCustomPass((v) => !v)}
                          >
                            {showCustomPass ? 'Hide' : 'Show'}
                          </button>
                        </div>
                      </div>
                      <div className="field">
                        <label htmlFor="smtp-host">SMTP host (auto-detected if blank)</label>
                        <input
                          id="smtp-host"
                          className="input"
                          placeholder="smtp.yourdomain.com"
                          value={smtpHost}
                          onChange={(e) => setSmtpHost(e.target.value)}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="smtp-port">SMTP port</label>
                        <input
                          id="smtp-port"
                          type="number"
                          className="input"
                          value={smtpPort}
                          onChange={(e) => setSmtpPort(e.target.value)}
                        />
                      </div>
                    </div>
                  )}

                  <button type="submit" className="btn btn-secondary" disabled>
                    Coming Soon
                  </button>
                  </fieldset>
                </form>

                {(data?.emailDomains || []).map((dom) => {
                  const isActiveSender = activeProject?.defaultEmailDomainId === dom.id;
                  const isEditing = editingDomainId === dom.id;
                  return (
                    <article key={dom.id} className="card">
                      <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '1rem' }}>
                        <div>
                          <h3 style={{ margin: 0 }}>
                            {dom.fromName} &lt;{dom.fromAddress}&gt;
                          </h3>
                          <p className="hint" style={{ marginTop: '0.25rem' }}>
                            Domain: {dom.domain} | Mode: {dom.mode === 'custom_smtp' ? `Custom SMTP (${dom.smtpHost}:${dom.smtpPort})` : 'Managed MTA'}
                          </p>
                        </div>
                        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', alignItems: 'center' }}>
                          <span className="badge badge-warning">Coming Soon</span>
                          <button
                            type="button"
                            className="btn btn-danger"
                            onClick={() => void handleDeleteDomain(dom.id)}
                          >
                            Delete
                          </button>
                        </div>
                      </div>

                      {isEditing && (
                        <div style={{ marginTop: '1rem', display: 'flex', gap: '0.75rem', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                          <div className="field" style={{ marginBlockEnd: 0 }}>
                            <label htmlFor={`ef-${dom.id}`}>First name</label>
                            <input
                              id={`ef-${dom.id}`}
                              className="input"
                              value={editFirstName}
                              onChange={(e) => setEditFirstName(e.target.value)}
                            />
                          </div>
                          <div className="field" style={{ marginBlockEnd: 0 }}>
                            <label htmlFor={`el-${dom.id}`}>Last name</label>
                            <input
                              id={`el-${dom.id}`}
                              className="input"
                              value={editLastName}
                              onChange={(e) => setEditLastName(e.target.value)}
                            />
                          </div>
                          <button
                            type="button"
                            className="btn btn-primary"
                            onClick={() => void handleSaveDomainName(dom.id)}
                          >
                            Save Name
                          </button>
                        </div>
                      )}

                      <details open style={{ marginTop: '0.875rem' }}>
                        <summary style={{ cursor: 'pointer', fontWeight: 600 }}>
                          DNS Records (Copy &amp; Paste into your DNS provider)
                        </summary>
                        <p className="hint" style={{ marginTop: '0.5rem' }}>
                          Most registrars (GoDaddy, Namecheap, Hostinger, Zoho DNS) automatically append <code>.{dom.domain}</code>, so use the short Host name below (e.g. <code>@</code>, <code>{dom.dkimSelector}._domainkey</code>, <code>_dmarc</code>, <code>bounce</code>).
                        </p>
                        {dom.dnsChecks && (
                          <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBlock: '0.5rem' }}>
                            <span className={`badge ${dom.dnsChecks.spf ? 'badge-success' : 'badge-danger'}`}>
                              SPF {dom.dnsChecks.spf ? '✓' : '✗'}
                            </span>
                            <span className={`badge ${dom.dnsChecks.dkim ? 'badge-success' : 'badge-danger'}`}>
                              DKIM {dom.dnsChecks.dkim ? '✓' : '✗'}
                            </span>
                            <span className={`badge ${dom.dnsChecks.dmarc ? 'badge-success' : 'badge-danger'}`}>
                              DMARC {dom.dnsChecks.dmarc ? '✓' : '✗'}
                            </span>
                            <span className={`badge ${dom.dnsChecks.mxOrReturnPath ? 'badge-success' : 'badge-danger'}`}>
                              MX {dom.dnsChecks.mxOrReturnPath ? '✓' : '✗'}
                            </span>
                          </div>
                        )}
                        {dom.dnsChecks?.details && (
                          <p className="hint" style={{ color: 'var(--danger)' }}>
                            {dom.dnsChecks.details}
                          </p>
                        )}
                        <div style={{ marginTop: '0.75rem', display: 'grid', gap: '0.75rem' }}>
                          {(
                            [
                              {
                                id: 'spf',
                                type: 'TXT',
                                hostShort: '@',
                                hostFull: dom.domain,
                                priority: '',
                                value: dom.spfRecord,
                              },
                              {
                                id: 'dkim',
                                type: 'TXT',
                                hostShort: `${dom.dkimSelector}._domainkey`,
                                hostFull: `${dom.dkimSelector}._domainkey.${dom.domain}`,
                                priority: '',
                                value: dom.dkimPublicKeyTxt,
                              },
                              {
                                id: 'dmarc',
                                type: 'TXT',
                                hostShort: '_dmarc',
                                hostFull: `_dmarc.${dom.domain}`,
                                priority: '',
                                value: dom.dmarcRecord,
                              },
                              {
                                id: 'mx',
                                type: 'MX',
                                hostShort: 'bounce',
                                hostFull: dom.returnPathDomain,
                                priority: '10',
                                value: dom.reverseDnsHost || 'mx.zoho.in',
                              },
                            ] as const
                          ).map((rec) => (
                            <div
                              key={rec.id}
                              style={{
                                border: '1px solid var(--border)',
                                borderRadius: 'var(--radius)',
                                padding: '0.75rem',
                                display: 'grid',
                                gap: '0.5rem',
                              }}
                            >
                              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
                                <strong>
                                  {rec.id.toUpperCase()} ({rec.type}){rec.priority ? ` • Priority: ${rec.priority}` : ''}
                                </strong>
                                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                                  <button
                                    type="button"
                                    className="btn btn-secondary"
                                    style={{ minBlockSize: '36px', padding: '0.25rem 0.65rem' }}
                                    onClick={() => void copyToClipboard(`${dom.id}-${rec.id}-host`, rec.hostShort)}
                                  >
                                    {copiedKey === `${dom.id}-${rec.id}-host` ? 'Copied Host!' : `Copy Host (${rec.hostShort})`}
                                  </button>
                                  {rec.priority && (
                                    <button
                                      type="button"
                                      className="btn btn-secondary"
                                      style={{ minBlockSize: '36px', padding: '0.25rem 0.65rem' }}
                                      onClick={() => void copyToClipboard(`${dom.id}-${rec.id}-prio`, rec.priority)}
                                    >
                                      {copiedKey === `${dom.id}-${rec.id}-prio` ? 'Copied Priority!' : `Copy Priority (${rec.priority})`}
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="btn btn-secondary"
                                    style={{ minBlockSize: '36px', padding: '0.25rem 0.65rem' }}
                                    onClick={() => void copyToClipboard(`${dom.id}-${rec.id}-val`, rec.value)}
                                  >
                                    {copiedKey === `${dom.id}-${rec.id}-val` ? 'Copied Value!' : 'Copy Value'}
                                  </button>
                                </div>
                              </div>
                              <div className="hint">
                                Host / Name: <code>{rec.hostShort}</code> (resolves to <code>{rec.hostFull}</code>)
                                {rec.priority ? (
                                  <>
                                    {' '}
                                    | Priority: <code>{rec.priority}</code>
                                  </>
                                ) : null}
                              </div>
                              <div className="code-block" style={{ padding: '0.5rem', wordBreak: 'break-all' }}>
                                {rec.value}
                              </div>
                            </div>
                          ))}
                          <div>
                            <button
                              type="button"
                              className="btn btn-secondary"
                              onClick={() =>
                                void copyToClipboard(
                                  `${dom.id}-all`,
                                  `SPF | Type: TXT | Host: @ | Value: ${dom.spfRecord}\nDKIM | Type: TXT | Host: ${dom.dkimSelector}._domainkey | Value: ${dom.dkimPublicKeyTxt}\nDMARC | Type: TXT | Host: _dmarc | Value: ${dom.dmarcRecord}\nMX | Type: MX | Host: bounce | Priority: 10 | Value: ${dom.reverseDnsHost || 'mx.zoho.in'}`
                                )
                              }
                            >
                              {copiedKey === `${dom.id}-all` ? 'Copied All DNS Records!' : 'Copy All DNS Records'}
                            </button>
                          </div>
                        </div>
                      </details>
                    </article>
                  );
                })}
              </section>
            )}

            {activeTab === 'keys' && (
              <section style={{ display: 'grid', gap: '1.5rem' }}>
                <form className="card" style={{ maxInlineSize: '36rem' }} onSubmit={handleCreateApiKey}>
                  <h2 style={{ marginTop: 0 }}>Generate API Key</h2>
                  <p className="hint">
                    API key hashes are stored strictly in Cloud Firestore under your isolated workspace (never in browser storage).
                  </p>
                  <div className="field">
                    <label htmlFor="key-name">Key label</label>
                    <input
                      id="key-name"
                      className="input"
                      required
                      minLength={2}
                      placeholder="Production Backend"
                      value={keyName}
                      onChange={(e) => setKeyName(e.target.value)}
                    />
                  </div>
                  <button type="submit" className="btn btn-primary">
                    Generate API key
                  </button>
                  {newRawKey && (
                    <div className="code-block" style={{ marginTop: '1rem' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem' }}>
                        <strong>Copy secret key now (shown once) — ready to send from {defaultEmail}:</strong>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          style={{ minBlockSize: '36px', padding: '0.25rem 0.75rem' }}
                          onClick={() => void copyToClipboard('new-api-key', newRawKey)}
                        >
                          {copiedKey === 'new-api-key' ? 'Copied Key!' : 'Copy API Key'}
                        </button>
                      </div>
                      <div style={{ marginBlock: '0.5rem' }}>{newRawKey}</div>
                      <pre style={{ margin: 0, whiteSpace: 'pre-wrap' }}>
{`curl -X POST http://localhost:3000/api/v1/otp/send \\
  -H "Authorization: Bearer ${newRawKey}" \\
  -H "Content-Type: application/json" \\
  -d '{"channel":"email","recipient":"user@example.com"}'`}
                      </pre>
                    </div>
                  )}
                </form>

                <div className="table-wrapper" tabIndex={0} role="region" aria-labelledby="keys-caption">
                  <table className="data-table">
                    <caption id="keys-caption">API Keys (Stored on Firebase Server)</caption>
                    <thead>
                      <tr>
                        <th>Label</th>
                        <th>Prefix</th>
                        <th>Status</th>
                        <th>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(data?.apiKeys || []).map((k) => (
                        <tr key={k.id}>
                          <th>{k.name}</th>
                          <td data-label="Prefix">
                            <code>{k.keyPrefix}...</code>
                          </td>
                          <td data-label="Status">
                            <span className={`badge ${k.revokedAt ? 'badge-danger' : 'badge-success'}`}>
                              {k.revokedAt ? 'Revoked' : 'Active'}
                            </span>
                          </td>
                          <td data-label="Action">
                            {!k.revokedAt && (
                              <button
                                type="button"
                                className="btn btn-danger"
                                onClick={() => void handleRevokeKey(k.id)}
                              >
                                Revoke
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {activeTab === 'playground' && (
              <section style={{ display: 'grid', gap: '1.5rem' }}>
                <div className="grid-cards">
                  <form className="card" onSubmit={handlePlaygroundSend}>
                    <h2 style={{ marginTop: 0 }}>Send Test Email OTP</h2>
                    <div className="field">
                      <label htmlFor="pg-key">API key</label>
                      <input
                        id="pg-key"
                        className="input"
                        required
                        placeholder="otp_live_..."
                        value={pgApiKey}
                        onChange={(e) => setPgApiKey(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="pg-dom">Sender profile</label>
                      <select
                        id="pg-dom"
                        className="select"
                        value={pgDomainId}
                        onChange={(e) => setPgDomainId(e.target.value)}
                      >
                        <option value="default">
                          Default Domain ({defaultDisplayName} &lt;{defaultEmail}&gt;)
                        </option>
                      </select>
                    </div>
                    <div className="field">
                      <label htmlFor="pg-rcpt">Recipient email</label>
                      <input
                        id="pg-rcpt"
                        type="email"
                        className="input"
                        required
                        placeholder="recipient@example.com"
                        value={pgRecipient}
                        onChange={(e) => setPgRecipient(e.target.value)}
                      />
                    </div>
                    <button type="submit" className="btn btn-primary">
                      Send OTP
                    </button>
                  </form>

                  <form className="card" onSubmit={handlePlaygroundVerify}>
                    <h2 style={{ marginTop: 0 }}>Verify OTP Code</h2>
                    <div className="field">
                      <label htmlFor="pg-chl">Challenge ID</label>
                      <input
                        id="pg-chl"
                        className="input"
                        required
                        placeholder="chl_..."
                        value={pgChallengeId}
                        onChange={(e) => setPgChallengeId(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="pg-code">OTP code</label>
                      <input
                        id="pg-code"
                        className="input"
                        inputMode="numeric"
                        pattern="\d{4,8}"
                        required
                        placeholder="123456"
                        value={pgOtpCode}
                        onChange={(e) => setPgOtpCode(e.target.value)}
                      />
                    </div>
                    <button type="submit" className="btn btn-primary">
                      Verify OTP
                    </button>
                  </form>
                </div>

                {pgOutput && (
                  <pre className="code-block" aria-live="polite">
                    {pgOutput}
                  </pre>
                )}

                <div className="table-wrapper" tabIndex={0} role="region" aria-labelledby="dlv-caption">
                  <table className="data-table">
                    <caption id="dlv-caption">Recent Delivery Logs</caption>
                    <thead>
                      <tr>
                        <th>Delivery ID</th>
                        <th>Channel</th>
                        <th>Recipient</th>
                        <th>Status</th>
                        <th>Route</th>
                        <th>Error</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(data?.deliveries || []).map((d) => (
                        <tr key={d.id}>
                          <th>
                            <code>{d.id}</code>
                          </th>
                          <td data-label="Channel">{d.channel}</td>
                          <td data-label="Recipient">{d.recipientMasked}</td>
                          <td data-label="Status">
                            <span
                              className={`badge ${
                                d.status === 'delivered' || d.status === 'sent'
                                  ? 'badge-success'
                                  : d.status === 'failed' || d.status === 'bounced' || d.status === 'enqueue_failed'
                                    ? 'badge-danger'
                                    : 'badge-warning'
                              }`}
                            >
                              {d.status}
                            </span>
                          </td>
                          <td data-label="Route">{d.providerRoute || '-'}</td>
                          <td data-label="Error">{d.errorMessage || d.errorCode || '-'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {activeTab === 'sms' && (
              <section style={{ display: 'grid', gap: '1.5rem' }}>
                <form className="card" onSubmit={handleAddSmsSender}>
                  <h2 style={{ marginTop: 0 }}>SMS Sender &amp; Indian DLT (SMPP Gateway)</h2>
                  <p className="hint">
                    Requires your authorized operator SMSC connection on the SMS Gateway VPS.
                  </p>
                  <div className="grid-cards">
                    <div className="field">
                      <label htmlFor="sms-sender">DLT Sender ID</label>
                      <input
                        id="sms-sender"
                        className="input"
                        required
                        pattern="[A-Za-z0-9]{3,11}"
                        placeholder="OTPMAL"
                        value={senderId}
                        onChange={(e) => setSenderId(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="sms-pe">DLT Principal Entity ID</label>
                      <input
                        id="sms-pe"
                        className="input"
                        required
                        pattern="\d{15,22}"
                        placeholder="1101590000000000001"
                        value={dltEntityId}
                        onChange={(e) => setDltEntityId(e.target.value)}
                      />
                    </div>
                    <div className="field">
                      <label htmlFor="sms-tpl">DLT Template ID</label>
                      <input
                        id="sms-tpl"
                        className="input"
                        required
                        placeholder="1107160000000000001"
                        value={dltTemplateId}
                        onChange={(e) => setDltTemplateId(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="field">
                    <label htmlFor="sms-pattern">Approved DLT Content Pattern</label>
                    <input
                      id="sms-pattern"
                      className="input"
                      required
                      value={dltPattern}
                      onChange={(e) => setDltPattern(e.target.value)}
                    />
                  </div>
                  <button type="submit" className="btn btn-primary">
                    Save SMS Sender
                  </button>
                </form>
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}
