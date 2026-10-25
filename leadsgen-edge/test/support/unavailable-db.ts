// A D1 binding where every query fails, as when D1 is unavailable.
export function unavailableDb(message = 'D1 is unavailable'): D1Database {
  const fail = async () => {
    throw new Error(message)
  }
  const statement = { bind: () => statement, first: fail, run: fail, all: fail, raw: fail }
  return {
    prepare: () => statement,
    batch: fail,
    exec: fail,
    withSession: () => {
      throw new Error(message)
    },
    dump: fail,
  } as unknown as D1Database
}
