import { afterEach, describe, expect, test } from 'vitest';
import { Client, Pool, neonConfig } from '@neondatabase/serverless';

/**
 * Minimal fake WebSocket that opens after `openDelayMs` (or errors immediately
 * if `failOpen` is true) so pipelineConnect='password' timing races can be
 * tested deterministically without a live database.
 */
function makeFakeWebSocket(opts: { openDelayMs?: number; failOpen?: boolean }) {
  return class FakeWebSocket {
    static OPEN = 1;
    static CLOSED = 3;
    readyState = 0;
    binaryType = 'arraybuffer';
    private listeners = new Map<string, Set<(...args: any[]) => void>>();

    constructor(_url: string) {
      const delay = opts.openDelayMs ?? 30;
      setTimeout(() => {
        if (this.readyState === FakeWebSocket.CLOSED) return;
        if (opts.failOpen) {
          this.readyState = FakeWebSocket.CLOSED;
          this.emit('error', new Error('ws connect failed'));
          this.emit('close', {});
          return;
        }
        this.readyState = FakeWebSocket.OPEN;
        this.emit('open', {});
      }, delay);
    }

    addEventListener(type: string, fn: (...args: any[]) => void) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type)!.add(fn);
    }

    removeEventListener(type: string, fn: (...args: any[]) => void) {
      this.listeners.get(type)?.delete(fn);
    }

    private emit(type: string, event: any) {
      for (const fn of this.listeners.get(type) ?? []) fn(event);
    }

    send(_data: any) {}

    close() {
      if (this.readyState === FakeWebSocket.CLOSED) return;
      this.readyState = FakeWebSocket.CLOSED;
      queueMicrotask(() => this.emit('close', {}));
    }
  };
}

describe('NeonClient pipelineConnect password function error handling', () => {
  const origWs = neonConfig.webSocketConstructor;
  const origPipeline = neonConfig.pipelineConnect;
  const origTls = neonConfig.pipelineTLS;
  const origSsl = neonConfig.forceDisablePgSSL;

  afterEach(() => {
    neonConfig.webSocketConstructor = origWs;
    neonConfig.pipelineConnect = origPipeline;
    neonConfig.pipelineTLS = origTls;
    neonConfig.forceDisablePgSSL = origSsl;
  });

  test('does not emit unhandledRejection when async password() rejects before WebSocket opens', async () => {
    neonConfig.pipelineConnect = 'password';
    neonConfig.pipelineTLS = false;
    neonConfig.forceDisablePgSSL = true;
    neonConfig.webSocketConstructor = makeFakeWebSocket({ openDelayMs: 40 });

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);

    try {
      const client = new Client({
        host: 'ep-test.example.com',
        user: 'u',
        database: 'd',
        password: async () => {
          throw new Error('fast async token failure');
        },
      });

      await expect(client.connect()).rejects.toThrow(
        'fast async token failure',
      );
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toStrictEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  test('does not emit unhandledRejection when async password() rejects and WebSocket fails to open', async () => {
    neonConfig.pipelineConnect = 'password';
    neonConfig.pipelineTLS = false;
    neonConfig.forceDisablePgSSL = true;
    neonConfig.webSocketConstructor = makeFakeWebSocket({
      openDelayMs: 25,
      failOpen: true,
    });

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);

    try {
      const client = new Client({
        host: 'ep-test.example.com',
        user: 'u',
        database: 'd',
        password: async () => {
          throw new Error('early auth failure');
        },
      });

      await expect(client.connect()).rejects.toThrow();
      await new Promise((r) => setTimeout(r, 40));
      expect(unhandled).toStrictEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  test('sync throwing password() rejects cleanly and releases Pool slot instead of deadlocking', async () => {
    neonConfig.pipelineConnect = 'password';
    neonConfig.pipelineTLS = false;
    neonConfig.forceDisablePgSSL = true;
    neonConfig.webSocketConstructor = makeFakeWebSocket({ openDelayMs: 10 });

    const pool = new Pool({
      host: 'ep-test.example.com',
      user: 'u',
      database: 'd',
      max: 1,
      password: () => {
        throw new Error('sync password boom');
      },
    });

    await expect(pool.query('SELECT 1')).rejects.toThrow('sync password boom');
    expect(pool.totalCount).toBe(0);
    expect(pool.idleCount).toBe(0);
    expect(pool.waitingCount).toBe(0);

    // Second query on max: 1 pool must also settle instead of hanging forever.
    await expect(pool.query('SELECT 2')).rejects.toThrow('sync password boom');
    expect(pool.totalCount).toBe(0);
    await pool.end();
  });

  test('propagates synchronous password-write errors when coalesceWrites is false', async () => {
    neonConfig.pipelineConnect = 'password';
    neonConfig.pipelineTLS = false;
    neonConfig.forceDisablePgSSL = true;
    const origCoalesce = neonConfig.coalesceWrites;
    neonConfig.coalesceWrites = false;

    const BaseFakeWS = makeFakeWebSocket({ openDelayMs: 10 });
    neonConfig.webSocketConstructor = class ThrowingSendWS extends BaseFakeWS {
      private sends = 0;
      send(data: any) {
        this.sends++;
        // Startup packet is send #1; password message is send #2.
        if (this.sends >= 2) {
          throw new Error('ws send failed on password frame');
        }
        super.send(data);
      }
    };

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);

    try {
      const pool = new Pool({
        host: 'ep-test.example.com',
        user: 'u',
        database: 'd',
        max: 1,
        password: async () => 'secret',
      });
      await expect(pool.query('SELECT 1')).rejects.toThrow(
        'ws send failed on password frame',
      );
      expect(pool.totalCount).toBe(0);
      await new Promise((r) => setTimeout(r, 20));
      expect(unhandled).toStrictEqual([]);
      await pool.end();
    } finally {
      process.off('unhandledRejection', onUnhandled);
      neonConfig.coalesceWrites = origCoalesce;
    }
  });

  test('normalizes falsy password rejection reasons so connect() and Pool reject cleanly', async () => {
    neonConfig.pipelineConnect = 'password';
    neonConfig.pipelineTLS = false;
    neonConfig.forceDisablePgSSL = true;
    neonConfig.webSocketConstructor = makeFakeWebSocket({ openDelayMs: 10 });

    const pool = new Pool({
      host: 'ep-test.example.com',
      user: 'u',
      database: 'd',
      max: 1,
      password: () => Promise.reject(null),
    });

    await expect(pool.query('SELECT 1')).rejects.toThrow(
      'Password function rejected',
    );
    expect(pool.totalCount).toBe(0);
    await expect(pool.query('SELECT 2')).rejects.toThrow(
      'Password function rejected',
    );
    await pool.end();
  });

  test('propagates password rejection even if client.end() completes while password is pending', async () => {
    neonConfig.pipelineConnect = 'password';
    neonConfig.pipelineTLS = false;
    neonConfig.forceDisablePgSSL = true;
    const BaseFakeWS = makeFakeWebSocket({ openDelayMs: 5 });
    let wsInstance: any;
    neonConfig.webSocketConstructor = class ClosableWS extends BaseFakeWS {
      constructor(url: string) {
        super(url);
        wsInstance = this;
      }
    };

    let rejectPw!: (err: Error) => void;
    const client = new Client({
      host: 'ep-test.example.com',
      user: 'u',
      database: 'd',
      password: () =>
        new Promise<string>((_res, rej) => {
          rejectPw = rej;
        }),
    });

    const connectPromise = client.connect();
    await new Promise((r) => setTimeout(r, 20));
    const endPromise = client.end();
    // Simulate transport finishing teardown during intentional end() so 'end' fires before password settles.
    wsInstance.close();
    await endPromise;

    rejectPw(new Error('late password rejection during end'));
    await expect(connectPromise).rejects.toThrow(
      'late password rejection during end',
    );
  });
});
