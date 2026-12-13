import mysql from 'mysql2/promise';

export type Row = Record<string, unknown>;

export interface DbRunResult {
  changes: number;
  lastInsertRowid: number;
}

export interface DbAdapter {
  all<T = Row>(sql: string, ...params: unknown[]): Promise<T[]>;
  get<T = Row>(sql: string, ...params: unknown[]): Promise<T | undefined>;
  run(sql: string, ...params: unknown[]): Promise<DbRunResult>;
  transaction<T>(fn: (tx: DbAdapter) => Promise<T>): Promise<T>;
}

type Params = unknown[] | Record<string, unknown>;

function normalizeParams(params: unknown[]): Params {
  if (params.length === 1) {
    const p = params[0];
    if (p && typeof p === 'object' && !Array.isArray(p) && !(p instanceof Buffer) && !(p instanceof Date)) {
      return p as Record<string, unknown>;
    }
  }
  return params;
}

/** Adapter sobre better-sqlite3 (motor local por defecto). */
export class SqliteDb implements DbAdapter {
  constructor(private readonly database: import('better-sqlite3').Database) {}

  async all<T = Row>(sql: string, ...params: unknown[]): Promise<T[]> {
    const p = normalizeParams(params);
    const stmt = this.database.prepare(sql) as any;
    return (Array.isArray(p) ? stmt.all(...p) : stmt.all(p)) as T[];
  }

  async get<T = Row>(sql: string, ...params: unknown[]): Promise<T | undefined> {
    const p = normalizeParams(params);
    const stmt = this.database.prepare(sql) as any;
    return (Array.isArray(p) ? stmt.get(...p) : stmt.get(p)) as T | undefined;
  }

  async run(sql: string, ...params: unknown[]): Promise<DbRunResult> {
    const p = normalizeParams(params);
    const stmt = this.database.prepare(sql) as any;
    const result = Array.isArray(p) ? stmt.run(...p) : stmt.run(p);
    return { changes: Number(result.changes ?? 0), lastInsertRowid: Number(result.lastInsertRowid ?? 0) };
  }

  async transaction<T>(fn: (tx: DbAdapter) => Promise<T>): Promise<T> {
    this.database.exec('BEGIN IMMEDIATE');
    try {
      const result = await fn(this);
      this.database.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        this.database.exec('ROLLBACK');
      } catch {
        /* sin transacción activa */
      }
      throw error;
    }
  }
}

type Executor = mysql.Pool | mysql.PoolConnection;

/** Adapter sobre MySQL (Dokploy) vía mysql2; mismo SQL con placeholders. */
export class MysqlDb implements DbAdapter {
  constructor(private readonly executor: Executor) {}

  private prepare(sql: string, params: Params): [string, Params] {
    let prepared = sql.replace(/COLLATE\s+NOCASE/gi, 'COLLATE utf8mb4_0900_ai_ci');
    if (!Array.isArray(params)) prepared = prepared.replace(/@([A-Za-z_][A-Za-z0-9_]*)/g, ':$1');
    return [prepared, params];
  }

  async all<T = Row>(sql: string, ...params: unknown[]): Promise<T[]> {
    const [prepared, p] = this.prepare(sql, normalizeParams(params));
    const [rows] = await (this.executor.query as any)(prepared, p);
    return rows as T[];
  }

  async get<T = Row>(sql: string, ...params: unknown[]): Promise<T | undefined> {
    const rows = await this.all<T>(sql, ...params);
    return rows[0];
  }

  async run(sql: string, ...params: unknown[]): Promise<DbRunResult> {
    const [prepared, p] = this.prepare(sql, normalizeParams(params));
    const [result] = await (this.executor.query as any)(prepared, p);
    const packet = result as mysql.ResultSetHeader;
    return { changes: Number(packet.affectedRows ?? 0), lastInsertRowid: Number(packet.insertId ?? 0) };
  }

  async transaction<T>(fn: (tx: DbAdapter) => Promise<T>): Promise<T> {
    if (!('getConnection' in this.executor)) throw new Error('Las transacciones anidadas no están soportadas en MySQL.');
    const conn = await (this.executor as mysql.Pool).getConnection();
    try {
      await conn.beginTransaction();
      const result = await fn(new MysqlDb(conn));
      await conn.commit();
      return result;
    } catch (error) {
      try {
        await conn.rollback();
      } catch {
        /* sin transacción activa */
      }
      throw error;
    } finally {
      conn.release();
    }
  }
}
