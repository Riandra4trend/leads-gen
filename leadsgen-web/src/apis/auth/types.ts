export type TLogoutResult = {
  ok: true
}

export type TChangePasswordInput = {
  current_password: string
  new_password: string
}

export type TChangePasswordResult = {
  ok: true
  revoked_sessions: number
}
