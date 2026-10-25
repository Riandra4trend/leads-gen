import { describe, expect, it } from 'vitest'
import { svixSignature } from '../../scripts/lib/svix.mts'

// The worked example from the Svix "verifying payloads manually" guide (a public test secret).
const SECRET = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw'
const MESSAGE_ID = 'msg_p5jXN8AQM9LWM0D4loKWxJek'
const TIMESTAMP = '1614265330'
const PAYLOAD = '{"test": 2432232314}'

describe('svixSignature (used by smoke --webhook)', () => {
  it('reproduces the Svix documentation vector', async () => {
    expect(await svixSignature(SECRET, MESSAGE_ID, TIMESTAMP, PAYLOAD)).toBe(
      'v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=',
    )
  })

  it('changes with the body and refuses a secret without the whsec_ prefix', async () => {
    const other = await svixSignature(SECRET, MESSAGE_ID, TIMESTAMP, `${PAYLOAD} `)
    expect(other).not.toBe('v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=')
    await expect(svixSignature('MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw', 'a', 'b', 'c')).rejects.toThrow(
      /whsec_/,
    )
  })
})
