import { promisify } from 'node:util'
import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

const derive = promisify(scrypt)
const params = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }

// Each credential has its own random salt. Limit concurrent memory use on small hosts.
export async function configureLogin(env) {
  const encoded = env.APP_PASSWORD_HASHES || ''
  const legacy = env.APP_PASSWORD || ''
  const entries = []
  if (encoded) {
    if (legacy) throw Error('两种密码配置不能同时启用')
    const records = encoded.split(',')
    if (records.length > 2) throw Error('仅支持一或两个密码')
    for (const record of records) {
      if (!/^s1:[a-f0-9]{32}:[a-f0-9]{64}$/.test(record)) throw Error('APP_PASSWORD_HASHES 格式错误')
      const [, salt, verifier] = record.split(':')
      entries.push([Buffer.from(salt, 'hex'), Buffer.from(verifier, 'hex')])
    }
  } else if (legacy) {
    if (legacy.length < 14) throw Error('单密码 APP_PASSWORD 请使用至少 14 位')
    const salt = randomBytes(16)
    entries.push([salt, await derive(legacy, salt, 32, params)])
  } else if (env.NODE_ENV === 'production') {
    throw Error('生产模式需要设置登录凭据')
  }
  let pending = 0
  async function verify(candidate) {
    if (typeof candidate !== 'string' || !candidate || !entries.length) return false
    if (pending >= 4) return false
    pending++
    try {
      let valid = 0
      for (const [salt, verifier] of entries) {
        const computed = await derive(candidate, salt, 32, params)
        valid |= Number(timingSafeEqual(computed, verifier))
      }
      return valid === 1
    } finally {
      pending--
    }
  }
  return { enabled: entries.length > 0, verify }
}
