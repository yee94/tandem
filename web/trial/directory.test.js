import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { ed25519 } from '@noble/curves/ed25519.js'
import { bytesToHex as hex } from '@noble/hashes/utils.js'
import { directory } from './directory.js'
import { authority } from './protocol.js'

test('registration requires proof and retries return the same account', () => {
  const db = new DatabaseSync(':memory:')
  const registry = directory({ exec: (sql, ...args) => db.prepare(sql).all(...args) })
  const pair = ed25519.keygen()
  const key = hex(pair.publicKey)
  const proof = ed25519.sign(new TextEncoder().encode(`Tandem/trial/v1|${key}`), pair.secretKey)
  const body = `${key}:${hex(proof)}`
  assert.match(registry.register(body), /^td-[0-9a-f]{20}$/)
  assert.equal(registry.register(body), registry.register(body))
  assert.throws(() => registry.register(`${key}:${'00'.repeat(64)}`))
  const server = authority(pair.secretKey)
  assert.throws(() => server.open(new Uint8Array(128), Date.now()))
  db.close()
})

test('account isolation, bilateral consent, expiration, replay and revocation', () => {
  const db = new DatabaseSync(':memory:')
  const registry = directory({ exec: (sql, ...args) => db.prepare(sql).all(...args) })
  const card = id => `td1.${id.repeat(64)}.host-${id}`
  const [a, b, c] = ['a','b','c'].map(card)
  let now = Date.now(), stamp = BigInt(now) * 1000000n
  for (const name of ['one', 'two']) db.prepare('INSERT INTO accounts VALUES (?,?)').run(name, name)
  function send(mine, op, target = '-', account = 'one', issued = ++stamp) {
    return registry.handle({ mine, op, account, target, stamp: String(issued),
      prove(key) { assert.equal(key, account); return target },
      reply(name, state) { assert.equal(name, account); return state }
    }, now)
  }
  send(a, 'join')
  send(b, 'join')
  send(c, 'join', '-', 'two')
  assert.throws(() => send(c, 'join'))
  assert.throws(() => send(c, 'discover'))
  assert.throws(() => send(a, 'pair', c))
  assert.equal(send(a, 'discover'), `new ${b}`)
  assert.equal(send(a, 'pair', b), 'offer')
  assert.equal(send(b, 'inbox'), a)
  assert.throws(() => send(a, 'desktop', b))
  now += 600001
  assert.equal(send(b, 'inbox'), 'none')
  assert.equal(send(b, 'pair', a), 'offer')
  assert.equal(send(a, 'pair', b), 'ready')
  const accepted = stamp
  assert.equal(send(a, 'relay', b), 'ready')
  assert.equal(send(b, 'forget', a), 'off')
  assert.throws(() => send(a, 'pair', b, 'one', accepted))
  send(a, 'revoke', b)
  assert.throws(() => send(b, 'join'))
  assert.throws(() => send(b, 'login'))
  assert.equal(send(a, 'discover'), '')
  db.close()
})
