import { afterEach, describe, expect, test } from 'vitest';
import { neon, neonConfig } from '@neondatabase/serverless';

const DUMMY_URL = 'postgresql://user:pass@ep-test.example.com/db';

const numericAsNumberTypes = {
  getTypeParser: (oid: number) =>
    oid === 1700 ? (val: string) => Number(val) : (val: string) => val,
};

const numericAsTaggedTypes = {
  getTypeParser: (oid: number) =>
    oid === 1700 ? (val: string) => `num:${val}` : (val: string) => val,
};

describe('neon() and sql.transaction() HTTP option resolution', () => {
  const origFetchFunction = neonConfig.fetchFunction;

  afterEach(() => {
    neonConfig.fetchFunction = origFetchFunction;
  });

  function mockNumericFetch() {
    const capturedHeaders: Record<string, string>[] = [];
    neonConfig.fetchFunction = async (
      _url: string,
      opts: { body: string; headers: Record<string, string> },
    ) => {
      capturedHeaders.push(opts.headers);
      const body = JSON.parse(opts.body);
      const single = {
        fields: [{ name: 'n', dataTypeID: 1700 }],
        rows: [['42.5']],
        command: 'SELECT',
        rowCount: 1,
      };
      return {
        ok: true,
        json: async () =>
          body.queries ? { results: body.queries.map(() => single) } : single,
      };
    };
    return capturedHeaders;
  }

  test('applies neon(..., { types }) to tagged templates, sql.query(), and sql.transaction()', async () => {
    mockNumericFetch();
    const sql = neon(DUMMY_URL, { types: numericAsNumberTypes });

    const templateRows = await sql`SELECT 42.5::numeric AS n`;
    expect(templateRows).toStrictEqual([{ n: 42.5 }]);

    const queryRows = await sql.query('SELECT 42.5::numeric AS n');
    expect(queryRows).toStrictEqual([{ n: 42.5 }]);

    const txnRows = await sql.transaction([sql`SELECT 42.5::numeric AS n`]);
    expect(txnRows).toStrictEqual([[{ n: 42.5 }]]);
  });

  test('applies sql.transaction(..., { types }) and allows per-query override', async () => {
    mockNumericFetch();
    const sql = neon(DUMMY_URL, { types: numericAsNumberTypes });

    const txnRows = await sql.transaction(
      [
        sql`SELECT 42.5::numeric AS n`,
        sql.query('SELECT 42.5::numeric AS n', [], {
          types: numericAsNumberTypes,
        }),
      ],
      { types: numericAsTaggedTypes },
    );

    expect(txnRows).toStrictEqual([[{ n: 'num:42.5' }], [{ n: 42.5 }]]);
  });

  test('applies sql.transaction(..., { authToken }) and overrides neon(..., { authToken })', async () => {
    const capturedHeaders = mockNumericFetch();
    const sql = neon(DUMMY_URL, { authToken: 'base-jwt' });

    await sql.transaction([sql`SELECT 42.5::numeric AS n`], {
      authToken: 'txn-jwt',
    });

    expect(capturedHeaders).toHaveLength(1);
    expect(capturedHeaders[0].Authorization).toBe('Bearer txn-jwt');
  });

  test('supports async authToken function in sql.transaction()', async () => {
    const capturedHeaders = mockNumericFetch();
    const sql = neon(DUMMY_URL);

    await sql.transaction([sql`SELECT 42.5::numeric AS n`], {
      authToken: async () => 'async-txn-jwt',
    });

    expect(capturedHeaders).toHaveLength(1);
    expect(capturedHeaders[0].Authorization).toBe('Bearer async-txn-jwt');
  });
});
