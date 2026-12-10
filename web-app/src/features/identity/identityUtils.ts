export interface ImeiValidationResult {
  ok: boolean
  empty?: boolean
  text: string
  expectedDigit?: number
  suggested?: string
}

export function luhnExpectedCheck(imei14: string): number {
  let sum = 0
  for (let i = 0; i < 14; i++) {
    let d = Number.parseInt(imei14[i], 10)
    if (i % 2 === 1) {
      d *= 2
      if (d > 9) d -= 9
    }
    sum += d
  }
  return (10 - (sum % 10)) % 10
}

export function validateImeiLocal(raw: string): ImeiValidationResult {
  const s = raw.trim()
  if (!s) return { ok: false, empty: true, text: '请输入 15 位数字 IMEI（支持输入前 14 位补全末位校验位）' }
  if (!/^\d+$/.test(s)) return { ok: false, text: 'IMEI 只能包含 0-9 纯数字' }
  if (s.length === 14) {
    const expectedDigit = luhnExpectedCheck(s)
    const suggested = `${s}${expectedDigit}`
    return {
      ok: false,
      text: `已输入 14 位，末位校验位应为 ${expectedDigit}（可一键补全：${suggested}）`,
      expectedDigit,
      suggested,
    }
  }
  if (s.length !== 15) return { ok: false, text: `当前长度 ${s.length} 位，需要正好 15 位` }
  const expectedDigit = luhnExpectedCheck(s.slice(0, 14))
  const got = Number.parseInt(s[14], 10)
  if (got !== expectedDigit) {
    const suggested = s.slice(0, 14) + String(expectedDigit)
    return {
      ok: false,
      text: `Luhn 校验未通过（末位应为 ${expectedDigit}，修正参考：${suggested}）`,
      expectedDigit,
      suggested,
    }
  }
  return { ok: true, text: '15 位格式与 Luhn 校验通过', expectedDigit, suggested: s }
}

/** Completes or fixes the 15th Luhn check digit when 14 or 15 ASCII digits are provided. */
export function completeImeiCheckDigit(raw: string): string | null {
  const s = raw.trim()
  if (!/^\d{14,15}$/.test(s)) return null
  const prefix14 = s.slice(0, 14)
  return `${prefix14}${luhnExpectedCheck(prefix14)}`
}

function defaultRandomFloat(): number {
  const cryptoObj = globalThis.crypto
  if (cryptoObj?.getRandomValues) {
    const buf = new Uint32Array(1)
    cryptoObj.getRandomValues(buf)
    return buf[0] / 4294967296
  }
  return Math.random()
}

/** Generates a Luhn-valid 15-digit test IMEI (pure client math; deterministic when rng is provided). */
export function generateRandomTestImei(prefix = '86600507', rng: () => number = defaultRandomFloat): string {
  const cleanPrefix = prefix.replace(/\D+/g, '').slice(0, 14) || '86600507'
  let base = cleanPrefix
  while (base.length < 14) {
    const sample = rng()
    const bounded = Number.isFinite(sample) ? Math.max(0, Math.min(0.999999999999, sample)) : 0
    base += String(Math.floor(bounded * 10))
  }
  return `${base}${luhnExpectedCheck(base)}`
}

export interface Nv550Preview {
  slot: 1 | 2
  bytes9Hex: string
  parHex: string
  decodedImei: string
  targetNvPath: string
  iniPreview: string
}

/** Pure local math helper: encodes a valid 15-digit IMEI into Qualcomm 9-byte NV_UE_IMEI_I BCD format. */
export function buildNv550Preview(imei: string, slot: 1 | 2): Nv550Preview | null {
  const v = validateImeiLocal(imei)
  if (!v.ok) return null
  const s = imei.trim()
  const d = Array.from(s, (ch) => Number.parseInt(ch, 10))
  const bytes = [0x08, (d[0] << 4) | 0x0a]
  for (let i = 1; i < 15; i += 2) {
    bytes.push((d[i + 1] << 4) | d[i])
  }
  const bytes9Hex = bytes.map((b) => b.toString(16).padStart(2, '0')).join(' ')
  const parHex = bytes.map((b) => `0x${b.toString(16).toUpperCase().padStart(2, '0')}`).join(',')
  const decodedDigits = [String((bytes[1] >> 4) & 0x0f)]
  for (let i = 2; i < 9; i++) {
    decodedDigits.push(String(bytes[i] & 0x0f))
    decodedDigits.push(String((bytes[i] >> 4) & 0x0f))
  }
  const targetNvPath = slot === 1 ? '/nvm/num/550' : '/nvm/context1/550'
  const iniPreview =
    slot === 1
      ? `[NV_SYS1]\nset=1\ntype=2\nnvcode=550\nlen=9\npar=${parHex}`
      : `[NV_EFS0]\nset=1\ntype=2\nfilepath=/nvm/context1/550\nlen=9\npar=${parHex}`
  return {
    slot,
    bytes9Hex,
    parHex,
    decodedImei: decodedDigits.join(''),
    targetNvPath,
    iniPreview,
  }
}

export function decodeUtf16BeHex(hex: string): string {
  const clean = hex.trim()
  if (!clean || clean.length % 4 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) return ''
  let out = ''
  for (let i = 0; i < clean.length; i += 4) {
    const code = Number.parseInt(clean.slice(i, i + 4), 16)
    if (code === 0) break
    out += String.fromCharCode(code)
  }
  return out.trim()
}

export function maskIdentifier(value: string, keepStart = 4, keepEnd = 4): string {
  const clean = value.trim()
  if (!clean) return ''
  if (clean.length <= keepStart + keepEnd) return '*'.repeat(clean.length)
  return `${clean.slice(0, keepStart)}${'•'.repeat(Math.min(8, clean.length - keepStart - keepEnd))}${clean.slice(-keepEnd)}`
}

const DEFAULT_U60_IMEI_BIN = '/data/ufi-tools/imei/u60-imei'

function shellQuoteOrPlaceholder(val: string | undefined, placeholder: string): string {
  const trimmed = (val ?? '').trim()
  if (!trimmed) return placeholder
  if (/^[A-Za-z0-9_.:/@-]+$/.test(trimmed)) return trimmed
  return `'${trimmed.replace(/'/g, `'\\''`)}'`
}

export interface U60ImeiCommands {
  slot: 1 | 2
  imeiValid: boolean
  verify: string
  simulate: string
  backup: string
  write: string
}

/** Builds offline SSH CLI reference commands for the unlock-free Dual-SIM u60-imei binary. */
export function buildU60ImeiCommands(opts: {
  imei?: string
  slot?: 1 | 2
  binaryPath?: string
} = {}): U60ImeiCommands {
  const bin = shellQuoteOrPlaceholder(opts.binaryPath, DEFAULT_U60_IMEI_BIN)
  const rawImei = (opts.imei ?? '').trim()
  const slot: 1 | 2 = opts.slot === 2 ? 2 : 1
  const imeiValid = validateImeiLocal(rawImei).ok
  const safeImei = shellQuoteOrPlaceholder(rawImei, '<15位IMEI>')
  return {
    slot,
    imeiValid,
    verify: [
      `sha256sum ${bin}`,
      `${bin} selftest`,
      `${bin} read --slot all`,
    ].join('\n'),
    simulate: `${bin} simulate ${safeImei} --slot ${slot}`,
    backup: [
      'mkdir -p /data/ufi-tools/imei/backups/manual',
      'dd if=/dev/block/bootdevice/by-name/modemst1 of=/data/ufi-tools/imei/backups/manual/modemst1.img bs=4096',
      'dd if=/dev/block/bootdevice/by-name/modemst2 of=/data/ufi-tools/imei/backups/manual/modemst2.img bs=4096',
      'dd if=/dev/block/bootdevice/by-name/fsg of=/data/ufi-tools/imei/backups/manual/fsg.img bs=4096',
      '(cd /data/ufi-tools/imei/backups/manual && sha256sum modemst1.img modemst2.img fsg.img > SHA256SUMS)',
    ].join('\n'),
    write: `${bin} write ${safeImei} --slot ${slot}`,
  }
}
