import { deviceKey, digest, requireValid, verify } from './protocol.js'

// The login operation carries only the device card. Keep a unique device index
// across accounts, including revoked keys, just like the self-hosted Relay.
export function directory(sql) {
  const run = (query, ...params) => [...sql.exec(query, ...params)]
  run('CREATE TABLE IF NOT EXISTS accounts (name TEXT PRIMARY KEY, public TEXT UNIQUE)')
  run(`CREATE TABLE IF NOT EXISTS devices (key TEXT PRIMARY KEY, name TEXT, card TEXT UNIQUE,
    host TEXT COLLATE NOCASE, stamp TEXT, UNIQUE(name, host))`)
  run('CREATE TABLE IF NOT EXISTS links (a TEXT, b TEXT, sender TEXT, ready INTEGER, created INTEGER, PRIMARY KEY(a,b))')
  run('CREATE INDEX IF NOT EXISTS incoming ON links(b)')
  run('CREATE TABLE IF NOT EXISTS domains (name TEXT PRIMARY KEY, revision INTEGER, box TEXT)')
  run('CREATE TABLE IF NOT EXISTS grants (name TEXT, card TEXT, kind TEXT, signature TEXT, PRIMARY KEY(name, card))')
  run('CREATE TABLE IF NOT EXISTS founders (name TEXT PRIMARY KEY, anchor TEXT)')
  run('CREATE TABLE IF NOT EXISTS approvals (name TEXT, card TEXT, signer TEXT, proof TEXT, PRIMARY KEY(name,card))')
  run('CREATE TABLE IF NOT EXISTS waiting (name TEXT, card TEXT, signature TEXT, stamp TEXT, PRIMARY KEY(name,card))')

  function register(body) {
    const [key, proof] = body.split(':')
    requireValid(/^[a-f0-9]{64}:[a-f0-9]{128}$/.test(body))
    verify(key, `Tandem/trial/v1|${key}`, proof)
    const name = 'td-' + crypto.randomUUID().replaceAll('-', '').slice(0, 20)
    run('INSERT INTO accounts VALUES (?,?) ON CONFLICT(public) DO NOTHING', name, key)
    return run('SELECT name FROM accounts WHERE public=?', key)[0].name
  }

  function handle({ op, account, mine, target, stamp, prove, reply, approval }) {
    const key = deviceKey(mine)
    const [device] = run('SELECT * FROM devices WHERE key=?', key)
    if (op === 'login') {
      requireValid(device?.card === mine && target === '-')
      return reply(device.name, 'ok')
    }
    const registered = device?.card === mine && device.name === account
    const certified = (name, card) => run("SELECT 1 FROM grants WHERE name=? AND card=? AND kind='join'", name, card).length > 0
    const member = registered && certified(account, mine)
    const respond = state => reply(account, state)
    const anchor = run('SELECT anchor FROM founders WHERE name=?', account)[0]?.anchor
    const request = card => run('SELECT * FROM waiting WHERE name=? AND card=?', account, card)[0]
    function enroll(card, issued, signature) {
      const id = deviceKey(card)
      const [prior] = run('SELECT * FROM devices WHERE key=?', id)
      if (prior) requireValid(issued > prior.stamp && (prior.name === null || (prior.name === account && prior.card === card)))
      if (!prior?.card) requireValid(run('SELECT count(*) AS n FROM devices WHERE name=? AND card IS NOT NULL', account)[0].n < 256)
      run(`INSERT INTO devices VALUES (?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET
        name=excluded.name,card=excluded.card,host=excluded.host,stamp=excluded.stamp`, id, account, card, card.slice(69), issued)
      run("INSERT OR REPLACE INTO grants VALUES (?,?,'join',?)", account, card, signature)
    }
    function advance() {
      requireValid(stamp > device.stamp)
      run('UPDATE devices SET stamp=? WHERE key=?', stamp, key)
    }
    if (op === 'leave') {
      requireValid(target === '-' && (device?.name == null || device.name === account))
      run('DELETE FROM waiting WHERE name=? AND card=?', account, mine)
      if (device?.card) {
        advance()
        run('DELETE FROM links WHERE a=? OR b=?', device.card, device.card)
        // Keep the timestamp to reject stale joins. Revoked keys retain their account.
        run('UPDATE devices SET name=NULL, host=NULL, card=NULL WHERE key=?', key)
      }
      return respond('left')
    }
    if (op === 'join' || op === 'revoke') {
      const [owner] = run('SELECT public FROM accounts WHERE name=?', account)
      requireValid(owner)
      const { peer, signature } = prove(owner.public)
      if (op === 'join') {
        requireValid(peer === '-' && (!device || ((registered || device.name === null) && stamp > device.stamp)))
        if (anchor && anchor !== key && !certified(account, mine)) {
          const previous = request(mine)
          requireValid(previous ? stamp > previous.stamp : run('SELECT COUNT(*) AS n FROM waiting WHERE name=?', account)[0].n < 256)
          run('INSERT OR REPLACE INTO waiting VALUES (?,?,?,?)', account, mine, signature, stamp)
          return respond(`pending ${anchor}`)
        }
        enroll(mine, stamp, signature)
        if (!anchor) run('INSERT INTO founders VALUES (?,?)', account, key)
        return respond(`ok ${anchor || key}`)
      } else {
        requireValid(member && peer !== mine && run('SELECT 1 FROM devices WHERE name=? AND card=?', account, peer).length)
        advance()
        run('UPDATE devices SET host=NULL, card=NULL WHERE card=?', peer)
        run('DELETE FROM links WHERE a=? OR b=?', peer, peer)
      }
      run("INSERT OR REPLACE INTO grants VALUES (?,?,'revoke',?)", account, peer, signature)
      return respond('ok')
    }
    if (op === 'admission' && !member) return respond(request(mine) ? 'pending' : 'rejected')
    requireValid(member)
    if (op === 'approve' || op === 'reject') {
      const [card, proof] = target.split(':')
      const pending = request(card)
      requireValid(pending && card !== mine)
      advance()
      if (op === 'approve') {
        const issuer = run('SELECT public FROM accounts WHERE name=?', account)[0].public
        approval(issuer, anchor, card, proof)
        enroll(card, pending.stamp, pending.signature)
        run('INSERT INTO approvals VALUES (?,?,?,?)', account, card, key, proof)
      }
      run('DELETE FROM waiting WHERE name=? AND card=?', account, card)
      return respond('ok')
    }
    if (op === 'domains' || op === 'putdomains') {
      const [row] = run('SELECT revision, box FROM domains WHERE name=?', account)
      const revision = row?.revision ?? 0
      if (op === 'domains') {
        requireValid(/^(0|[1-9]\d{0,14})$/.test(target))
        return respond(target === String(revision) ? 'same' : row ? `${revision}:${row.box}` : 'empty')
      }
      const parts = target.split(':')
      requireValid(parts.length === 2 && parts[1].length >= 82 && parts[1].length <= 2096000 &&
        parts[1].length % 2 === 0 && /^[0-9a-f]+$/.test(parts[1]))
      if (parts[0] !== String(revision + 1)) return respond('conflict')
      run('INSERT OR REPLACE INTO domains VALUES (?,?,?)', account, revision + 1, parts[1])
      return respond('saved')
    }
    if (op === 'admission') {
      requireValid(target === '-')
    } else if (op === 'discover' || op === 'inbox') {
      requireValid(target === '-' || /^same:[0-9a-f]{64}$/.test(target))
    } else {
      requireValid(['check', 'desktop', 'relay'].includes(op))
      requireValid(target !== mine && run('SELECT 1 FROM devices WHERE name=? AND card=?', account, target).length)
    }
    const isFull = op === 'discover' || op === 'inbox' || op === 'admission'
    const grants = run(`SELECT g.kind, g.card, g.signature FROM grants g
      LEFT JOIN devices d ON d.card=g.card AND d.name=g.name
      WHERE g.name=? AND (g.kind='revoke' OR d.card=? OR (d.card IS NOT NULL AND (?=1 OR d.card=?)))
      ORDER BY g.kind, g.card`, account, mine, isFull ? 1 : 0, target)
    const rows = run('SELECT * FROM approvals WHERE name=? ORDER BY rowid', account)
      .map(({ card, signer, proof }) => `allow ${card} ${signer} ${proof}`)
    if (op === 'inbox') rows.push(...run('SELECT * FROM waiting WHERE name=? ORDER BY card', account).map(r => `pending ${r.card} ${r.signature}`))
    const body = rows.concat(grants.map(({ kind, card, signature }) => `${kind} ${card} ${signature}`)).join('\n')
    if ((op === 'discover' || op === 'inbox') && target === `same:${digest(body)}`) return respond('same')
    return respond(body)
  }
  return { register, handle }
}
