const REAL = Symbol('real statement')

type CountingStatement = D1PreparedStatement & { [REAL]: D1PreparedStatement }

export type CountingDb = { db: D1Database; count(): number; reset(): void }

// Counts what D1 bills per invocation: each run/all/first/raw is one query and a batch is one query.
export function countingDb(inner: D1Database): CountingDb {
  let queries = 0
  const wrap = (statement: D1PreparedStatement): CountingStatement => {
    const counted = {
      [REAL]: statement,
      bind: (...values: unknown[]) => wrap(statement.bind(...values)),
      first: (column?: string) => {
        queries += 1
        return column === undefined ? statement.first() : statement.first(column)
      },
      run: () => {
        queries += 1
        return statement.run()
      },
      all: () => {
        queries += 1
        return statement.all()
      },
      raw: (options?: { columnNames?: boolean }) => {
        queries += 1
        return options?.columnNames ? statement.raw({ columnNames: true }) : statement.raw()
      },
    }
    return counted as unknown as CountingStatement
  }
  const unwrap = (statement: D1PreparedStatement) =>
    (statement as Partial<CountingStatement>)[REAL] ?? statement

  const db = {
    prepare: (query: string) => wrap(inner.prepare(query)),
    batch: (statements: D1PreparedStatement[]) => {
      queries += 1
      return inner.batch(statements.map(unwrap))
    },
    exec: (query: string) => {
      queries += 1
      return inner.exec(query)
    },
    withSession: () => {
      throw new Error('countingDb does not support sessions')
    },
    dump: () => inner.dump(),
  }
  return {
    db: db as unknown as D1Database,
    count: () => queries,
    reset: () => {
      queries = 0
    },
  }
}
