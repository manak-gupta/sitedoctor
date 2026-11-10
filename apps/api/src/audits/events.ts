import type pg from 'pg';

export interface AuditEvent {
  auditId: string;
  type: 'step' | 'status';
  [key: string]: unknown;
}

type Listener = (event: AuditEvent) => void;

export interface AuditEvents {
  subscribe(auditId: string, listener: Listener): () => void;
}

// One LISTEN connection per API process, fanned out to every browser watching an audit.
// The worker publishes with pg_notify('audit_events', ...) in the same statement that writes the step.
export class AuditEventHub implements AuditEvents {
  private readonly listeners = new Map<string, Set<Listener>>();
  private client: pg.PoolClient | null = null;
  private closed = false;
  private readonly pool: pg.Pool;

  private constructor(pool: pg.Pool) {
    this.pool = pool;
  }

  static async start(pool: pg.Pool): Promise<AuditEventHub> {
    const hub = new AuditEventHub(pool);
    await hub.connect().catch(() => hub.reconnectSoon()); // DB not up yet: keep trying in the background
    return hub;
  }

  subscribe(auditId: string, listener: Listener): () => void {
    let set = this.listeners.get(auditId);
    if (!set) this.listeners.set(auditId, (set = new Set()));
    set.add(listener);
    return () => {
      set.delete(listener);
      if (!set.size) this.listeners.delete(auditId);
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    const client = this.client;
    this.client = null;
    if (client) {
      await client.query('UNLISTEN audit_events').catch(() => {});
      client.release();
    }
  }

  private async connect(): Promise<void> {
    const client = await this.pool.connect();
    client.on('notification', (msg) => {
      if (!msg.payload) return;
      const event = JSON.parse(msg.payload) as AuditEvent;
      for (const listener of this.listeners.get(event.auditId) ?? []) listener(event);
    });
    client.on('error', () => {
      client.release(true);
      if (this.client === client) this.client = null;
      this.reconnectSoon();
    });
    await client.query('LISTEN audit_events');
    this.client = client;
  }

  private reconnectSoon(): void {
    if (this.closed) return;
    setTimeout(() => this.connect().catch(() => this.reconnectSoon()), 2_000).unref();
  }
}

export const noEvents: AuditEvents = { subscribe: () => () => {} };
