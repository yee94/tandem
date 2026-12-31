import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { ed25519 } from '@noble/curves/ed25519.js'
import { bytesToHex as hex } from '@noble/hashes/utils.js'
import { directory } from './directory.js'
import { authority, digest } from './protocol.js'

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

test('account isolation, automatic access, replay and revocation', () => {
  const db = new DatabaseSync(':memory:')
  const registry = directory({ exec: (sql, ...args) => db.prepare(sql).all(...args) })
  const card = id => `td1.${id.repeat(64)}.host-${id}`
  const [a, b, c] = ['a','b','c'].map(card)
  let now = Date.now(), stamp = BigInt(now) * 1000000n
  for (const name of ['one', 'two']) db.prepare('INSERT INTO accounts VALUES (?,?)').run(name, name)
  function send(mine, op, target = '-', account = 'one', issued = ++stamp) {
    return registry.handle({ mine, op, account, target, stamp: String(issued),
      prove(key) { assert.equal(key, account); return { peer: target, signature: 'proof' } },
      approval(issuer, anchor, card, proof) { assert.equal(proof, 'signed') },
      reply(name, state) { assert.equal(name, account); return state }
    }, now)
  }
  send(a, 'join')
  assert.equal(send(b, 'join'), `pending ${'a'.repeat(64)}`)
  assert.equal(send(b, 'admission'), 'pending')
  assert.throws(() => send(b, 'domains', '0'))
  assert.match(send(a, 'inbox'), /pending td1\.b/)
  send(a, 'reject', b)
  assert.equal(send(b, 'admission'), 'rejected')
  send(b, 'join')
  send(a, 'approve', `${b}:signed`)
  assert.match(send(b, 'admission'), /allow td1\.b/)
  send(c, 'join', '-', 'two')
  assert.throws(() => send(c, 'join'))
  assert.throws(() => send(c, 'discover'))
  assert.throws(() => send(a, 'relay', c))
  assert.throws(() => send(a, 'pair', b))
  assert.ok(send(a, 'discover').includes(`join ${b} proof`))
  assert.equal(digest(''), '0e5751c026e543b2e8ab2eb06099daa1d1e5df47778f7787faab45cdf12fe3a8')
  const discBody = send(a, 'discover')
  assert.equal(send(a, 'discover', `same:${digest(discBody)}`), 'same')
  assert.equal(send(a, 'discover', `same:${'00'.repeat(32)}`), discBody)
  const inboxBody = send(a, 'inbox')
  assert.equal(send(a, 'inbox', `same:${digest(inboxBody)}`), 'same')
  assert.throws(() => send(a, 'discover', 'same:bad'))
  assert.throws(() => send(a, 'admission', `same:${digest(discBody)}`))
  assert.throws(() => send(a, 'relay', `same:${digest(discBody)}`))
  const snapshot = `1:${'af'.repeat(128)}`
  assert.equal(send(a, 'domains', '0'), 'same')
  assert.equal(send(a, 'putdomains', snapshot), 'saved')
  assert.equal(send(b, 'putdomains', snapshot), 'conflict')
  assert.equal(send(b, 'domains', '0'), snapshot)
  assert.equal(send(c, 'domains', '0', 'two'), 'same')
  assert.throws(() => send(c, 'domains', '0'))
  assert.throws(() => send(c, 'putdomains', snapshot))
  assert.throws(() => send(a, 'putdomains', '2:portal.tandem'))
  assert.ok(send(a, 'desktop', b).includes(`join ${b} proof`))
  assert.ok(send(b, 'relay', a).includes(`join ${a} proof`))
  assert.throws(() => send(a, 'leave', b))
  assert.throws(() => send(a, 'leave', '-', 'two'))
  const stale = stamp
  assert.equal(send(b, 'leave'), 'left')
  assert.equal(send(b, 'leave'), 'left')
  assert.ok(!send(a, 'discover').includes(`join ${b}`))
  assert.throws(() => send(b, 'login'))
  assert.throws(() => send(b, 'join', '-', 'one', stale))
  send(b, 'join')
  assert.ok(send(a, 'discover').includes(`join ${b} proof`))
  assert.throws(() => send(b, 'leave', '-', 'one', stale))
  assert.throws(() => send(a, 'revoke', b, 'one', 1n))
  send(a, 'revoke', b)
  assert.throws(() => send(b, 'domains', '0'))
  send(b, 'leave')
  assert.throws(() => send(a, 'relay', b))
  assert.throws(() => send(b, 'join'))
  assert.throws(() => send(b, 'login'))
  assert.ok(send(a, 'discover').includes(`revoke ${b} proof`))
  db.close()
})
