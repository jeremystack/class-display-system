import type {
  BatchOp,
  D1Like,
  D1Prepared,
  ListOptions,
  Row,
  Store,
  TableName,
} from '../types';

const IDENT = /^[a-z_][a-z0-9_]*$/i;

function ident(name: string): string {
  if (!IDENT.test(name)) {
    throw new Error(`unsafe SQL identifier: ${name}`);
  }
  return name;
}

interface Clause {
  sql: string;
  binds: unknown[];
}

function clause(where: Row): Clause {
  const keys = Object.keys(where);
  if (keys.length === 0) {
    return { sql: '', binds: [] };
  }
  const parts: string[] = [];
  const binds: unknown[] = [];
  for (const key of keys) {
    const value = where[key];
    if (value === null) {
      parts.push(`${ident(key)} IS NULL`);
    } else {
      parts.push(`${ident(key)} = ?`);
      binds.push(value);
    }
  }
  return { sql: ` WHERE ${parts.join(' AND ')}`, binds };
}

function setClause(patch: Row): Clause {
  const keys = Object.keys(patch);
  const parts = keys.map((key) => `${ident(key)} = ?`);
  return { sql: parts.join(', '), binds: keys.map((key) => patch[key]) };
}

function insertSql(table: TableName, row: Row): Clause {
  const keys = Object.keys(row);
  const columns = keys.map(ident).join(', ');
  const placeholders = keys.map(() => '?').join(', ');
  return {
    sql: `INSERT INTO ${ident(table)} (${columns}) VALUES (${placeholders})`,
    binds: keys.map((key) => row[key]),
  };
}

function statementsFor(op: BatchOp): Clause[] {
  switch (op.op) {
    case 'insert':
      return [insertSql(op.table, op.row)];
    case 'update': {
      const set = setClause(op.patch);
      const where = clause(op.where);
      return [
        { sql: `UPDATE ${ident(op.table)} SET ${set.sql}${where.sql}`, binds: [...set.binds, ...where.binds] },
      ];
    }
    case 'replace': {
      const where = clause(op.key);
      return [
        { sql: `DELETE FROM ${ident(op.table)}${where.sql}`, binds: where.binds },
        ...[insertSql(op.table, op.row)],
      ];
    }
    case 'remove': {
      const where = clause(op.where);
      return [{ sql: `DELETE FROM ${ident(op.table)}${where.sql}`, binds: where.binds }];
    }
  }
}

function matches(row: Row, where: Row): boolean {
  return Object.keys(where).every((key) => {
    const expected = where[key];
    return expected === null ? row[key] === null || row[key] === undefined : row[key] === expected;
  });
}

/** Cloudflare D1 实现；所有写操作通过 batch 保证同一 D1 本地事务。 */
export class D1Store implements Store {
  constructor(private readonly db: D1Like) {}

  private prepare(sql: string, binds: unknown[]): D1Prepared {
    return this.db.prepare(sql).bind(...binds);
  }

  async get(table: TableName, where: Row): Promise<Row | null> {
    const found = await this.list(table, where, { limit: 1 });
    return found[0] ?? null;
  }

  async list(table: TableName, where: Row = {}, options: ListOptions = {}): Promise<Row[]> {
    const wherePart = clause(where);
    let sql = `SELECT * FROM ${ident(table)}${wherePart.sql}`;
    const binds = [...wherePart.binds];
    if (options.limit !== undefined) {
      sql += ' LIMIT ?';
      binds.push(options.limit);
      if (options.offset !== undefined) {
        sql += ' OFFSET ?';
        binds.push(options.offset);
      }
    }
    const result = await this.prepare(sql, binds).all();
    return result.results;
  }

  async count(table: TableName, where: Row = {}): Promise<number> {
    const wherePart = clause(where);
    const result = await this.prepare(
      `SELECT COUNT(*) AS n FROM ${ident(table)}${wherePart.sql}`,
      wherePart.binds,
    ).first();
    return Number(result?.n ?? 0);
  }

  async insert(table: TableName, row: Row): Promise<void> {
    const statement = insertSql(table, row);
    await this.prepare(statement.sql, statement.binds).run();
  }

  async update(table: TableName, where: Row, patch: Row): Promise<void> {
    const set = setClause(patch);
    const wherePart = clause(where);
    await this.prepare(
      `UPDATE ${ident(table)} SET ${set.sql}${wherePart.sql}`,
      [...set.binds, ...wherePart.binds],
    ).run();
  }

  async replace(table: TableName, key: Row, row: Row): Promise<void> {
    await this.batch([{ op: 'replace', table, key, row }]);
  }

  async remove(table: TableName, where: Row): Promise<void> {
    const wherePart = clause(where);
    await this.prepare(`DELETE FROM ${ident(table)}${wherePart.sql}`, wherePart.binds).run();
  }

  async batch(ops: BatchOp[]): Promise<void> {
    if (ops.length === 0) {
      return;
    }
    const statements = ops.flatMap(statementsFor);
    await this.db.batch(statements.map((item) => this.prepare(item.sql, item.binds)));
  }
}

/** 内存实现：供契约测试与本地 dry-run 使用，不接生产 D1。 */
export class MemoryStore implements Store {
  private readonly tables = new Map<TableName, Row[]>();

  constructor() {
    this.tables.set('playback_state', [
      { id: 1, current_item: null, current_type: 'standby', playback_time: 0, volume: 50, is_playing: 0, device_id: null },
    ]);
  }

  seed(table: TableName, rows: Row[]): void {
    this.tables.set(table, rows.map((row) => ({ ...row })));
  }

  snapshot(table: TableName): Row[] {
    return (this.tables.get(table) ?? []).map((row) => ({ ...row }));
  }

  private rows(table: TableName): Row[] {
    if (!this.tables.has(table)) {
      this.tables.set(table, []);
    }
    return this.tables.get(table) as Row[];
  }

  async get(table: TableName, where: Row): Promise<Row | null> {
    const found = await this.list(table, where, { limit: 1 });
    return found[0] ?? null;
  }

  async list(table: TableName, where: Row = {}, options: ListOptions = {}): Promise<Row[]> {
    const filtered = this.rows(table)
      .filter((row) => matches(row, where))
      .map((row) => ({ ...row }));
    const offset = options.offset ?? 0;
    return options.limit === undefined
      ? filtered.slice(offset)
      : filtered.slice(offset, offset + options.limit);
  }

  async count(table: TableName, where: Row = {}): Promise<number> {
    return this.rows(table).filter((row) => matches(row, where)).length;
  }

  async insert(table: TableName, row: Row): Promise<void> {
    this.rows(table).push({ ...row });
  }

  async update(table: TableName, where: Row, patch: Row): Promise<void> {
    for (const row of this.rows(table)) {
      if (matches(row, where)) {
        Object.assign(row, patch);
      }
    }
  }

  async replace(table: TableName, key: Row, row: Row): Promise<void> {
    await this.remove(table, key);
    await this.insert(table, row);
  }

  async remove(table: TableName, where: Row): Promise<void> {
    const kept = this.rows(table).filter((row) => !matches(row, where));
    this.tables.set(table, kept);
  }

  async batch(ops: BatchOp[]): Promise<void> {
    for (const op of ops) {
      switch (op.op) {
        case 'insert':
          await this.insert(op.table, op.row);
          break;
        case 'update':
          await this.update(op.table, op.where, op.patch);
          break;
        case 'replace':
          await this.replace(op.table, op.key, op.row);
          break;
        case 'remove':
          await this.remove(op.table, op.where);
          break;
      }
    }
  }
}
