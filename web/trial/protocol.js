import nacl from 'tweetnacl'
import { ed25519 } from '@noble/curves/ed25519.js'
import { blake2b } from '@noble/hashes/blake2.js'
import { bytesToHex as hex, hexToBytes as bytes, concatBytes } from '@noble/hashes/utils.js'

const encode = text => new TextEncoder().encode(text)
const nonce = (ephemeral, recipient) => blake2b(concatBytes(ephemeral, recipient), { dkLen: 24 })
export const digest = text => hex(blake2b(encode(text), { dkLen: 32 }))
export const deviceKey = card => card.slice(4, 68)
export const validCard = card => /^td1\.[a-f0-9]{64}\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(card)
export function requireValid(condition) {
  if (!condition) throw new Error('Denied')
}

export function verify(key, message, signature) {
  const publicKey = bytes(key)
  requireValid(ed25519.utils.isValidPublicKey(publicKey, false))
  const point = ed25519.Point.fromBytes(publicKey)
  requireValid(!point.isSmallOrder() && point.isTorsionFree())
  requireValid(ed25519.verify(bytes(signature), encode(message), publicKey, { zip215: false }))
}

// libsodium crypto_box_seal uses a fresh sender key and a 24-byte BLAKE2b nonce.
export function authority(seed) {
  const publicKey = ed25519.getPublicKey(seed)
  const pin = hex(publicKey)
  const recipient = ed25519.utils.toMontgomery(publicKey)
  const secret = ed25519.utils.toMontgomerySecret(seed)
  return {
    pin,
    open(data, now) {
      const sender = data.slice(0, 32)
      const plain = nacl.box.open(data.slice(32), nonce(sender, recipient), sender, secret)
      requireValid(plain && plain.every(b => b >= 33 && b <= 126))
      const request = new TextDecoder().decode(plain)
      const f = request.split('|')
      const [version, server, mine, scope, target, challenge, stamp, signature] = f
      requireValid(f.length === 8 && version === 'TQ1' && server === pin && validCard(mine))
      requireValid(/^[0-9a-f]{64}$/.test(challenge) && /^\d{19}$/.test(stamp))
      requireValid(Math.abs(Number(BigInt(stamp) / 1000000n) - now) <= 30000)
      verify(deviceKey(mine), f.slice(0, 7).join('|'), signature)
      const [op, account] = scope.split(':')
      requireValid(data.length <= 1024 || op === 'putdomains' || (op === 'revoke' && data.length <= 131072))
      requireValid(scope === 'login' || /^[a-z]+:[a-z0-9-]{1,32}$/.test(scope) && op !== 'login')
      function prove(key) {
        const parts = target.split(':')
        requireValid(parts.length === (op === 'join' ? 3 : 4))
        if (op === 'revoke') requireValid(parts[3] === '-' || (parts[3].length <= 120000 && parts[3].split(',').every(k => /^[a-f0-9]{64}$/.test(k))))
        verify(key, `Tandem/account/v2|${pin}|${mine}|${scope}|${parts[0]}|${challenge}|${stamp}`, parts[1])
        const subject = op === 'join' ? mine : `${parts[0]} ${parts[3]}`
        verify(key, `Tandem/device/v1|${pin}|${scope}|${subject}`, parts[2])
        return { peer: parts[0], signature: parts.slice(2).join(' ') }
      }
      function reply(name, state) {
        const body = `${name}|${state}`
        const proof = hex(ed25519.sign(encode(`TA1|${body}|${request}`), seed))
        const peer = ed25519.utils.toMontgomery(bytes(deviceKey(mine)))
        const pair = nacl.box.keyPair()
        const box = nacl.box(encode(`${body}|${proof}`), nonce(pair.publicKey, peer), peer, pair.secretKey)
        return hex(concatBytes(pair.publicKey, box))
      }
      function approval(issuer, anchor, card, proof) {
        verify(deviceKey(mine), `Tandem/approve/v1|${pin}|${account}|${issuer}|${anchor}|${card}`, proof)
      }
      return { op, account, mine, target, stamp, prove, reply, approval }
    }
  }
}
