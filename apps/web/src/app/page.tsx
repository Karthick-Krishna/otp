import Link from 'next/link';

export default function HomePage() {
  return (
    <div>
      <header className="site-header">
        <div className="container site-header-inner">
          <Link href="/" className="brand">
            OTP Mail &amp; SMS Cloud
          </Link>
          <nav aria-label="Primary">
            <ul className="nav-links">
              <li>
                <Link href="/" aria-current="page">
                  Overview
                </Link>
              </li>
              <li>
                <Link href="/dashboard">Dashboard</Link>
              </li>
              <li>
                <Link href="/login" className="btn btn-primary">
                  Sign in
                </Link>
              </li>
            </ul>
          </nav>
        </div>
      </header>

      <main className="container" style={{ paddingBlock: '2.5rem' }}>
        <section style={{ maxInlineSize: '46rem', marginBlockEnd: '2rem' }}>
          <h1 style={{ fontSize: '2.25rem', lineHeight: 1.2, marginBlockEnd: '0.75rem' }}>
            Dedicated OTP Infrastructure on Firebase + Your Own Delivery Servers
          </h1>
          <p style={{ color: 'var(--text-muted)', fontSize: '1.1rem', marginBlockEnd: '1.5rem' }}>
            Zero third-party OTP SaaS dependencies. Issue and verify one-time passcodes with atomic
            Firestore transactions, persistent BullMQ delivery workers, your own KumoMTA / Postfix
            email servers, and authorized SMPP v3.4 SMSC gateways with Indian DLT compliance.
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem' }}>
            <Link href="/dashboard" className="btn btn-primary">
              Open Control Plane
            </Link>
            <Link href="/login" className="btn btn-secondary">
              Customer Sign In
            </Link>
          </div>
        </section>

        <section className="grid-cards" aria-label="Architecture pillars">
          <article className="card">
            <h2>Firebase Auth &amp; Firestore</h2>
            <p className="hint">
              Customer authentication, strict Firestore Security Rules, and server-side atomic
              transactions for OTP verification, attempt counters, rate limiting, and idempotency.
            </p>
          </article>
          <article className="card">
            <h2>Own Email MTA (KumoMTA / Postfix)</h2>
            <p className="hint">
              Dedicated IP egress, automated DKIM/SPF/DMARC/rDNS verification, bounce &amp; FBL
              complaint webhooks, and HMAC-authenticated internal injection API.
            </p>
          </article>
          <article className="card">
            <h2>Own SMS Gateway (SMPP v3.4)</h2>
            <p className="hint">
              Direct authorized operator SMSC connectivity, TPS rate limiting, DLR tracking, and
              Indian DLT PE/Header/Template TLV injection. Never simulates carrier delivery.
            </p>
          </article>
          <article className="card">
            <h2>Redis + BullMQ Workers</h2>
            <p className="hint">
              Persistent Node.js workers on your VPS with distributed Firestore lease locks,
              exponential retries, dead-letter alerts, and real-time delivery status updates.
            </p>
          </article>
        </section>
      </main>
    </div>
  );
}
