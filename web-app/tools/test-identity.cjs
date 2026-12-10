const assert = require('node:assert/strict')
const test = require('node:test')

const {
  luhnExpectedCheck,
  validateImeiLocal,
  completeImeiCheckDigit,
  generateRandomTestImei,
  buildNv550Preview,
  decodeUtf16BeHex,
  maskIdentifier,
  buildU60ImeiCommands,
} = require('../src/features/identity/identityUtils.ts')

test('Luhn check digit matches reference IMEI and supports 14-digit completion', () => {
  assert.equal(luhnExpectedCheck('86000000000000'), 9)
  assert.equal(validateImeiLocal('860000000000009').ok, true)

  const bad15 = validateImeiLocal('860000000000003')
  assert.equal(bad15.ok, false)
  assert.equal(bad15.expectedDigit, 9)
  assert.equal(bad15.suggested, '860000000000009')

  const partial14 = validateImeiLocal('86000000000000')
  assert.equal(partial14.ok, false)
  assert.equal(partial14.expectedDigit, 9)
  assert.equal(partial14.suggested, '860000000000009')

  assert.equal(completeImeiCheckDigit('86000000000000'), '860000000000009')
  assert.equal(completeImeiCheckDigit('860000000000003'), '860000000000009')
  assert.equal(completeImeiCheckDigit('8600000000000'), null)
  assert.equal(completeImeiCheckDigit('86000000000000a'), null)
})

test('Deterministic random test IMEI generator produces valid Luhn IMEIs', () => {
  const fixedSeq = [0.1, 0.2, 0.3, 0.4, 0.5, 0.6]
  let idx = 0
  const generated = generateRandomTestImei('86600507', () => fixedSeq[idx++ % fixedSeq.length])
  assert.equal(generated, '866005071234563')
  assert.equal(validateImeiLocal(generated).ok, true)

  const zeroImei = generateRandomTestImei('86', () => 0)
  assert.equal(zeroImei.length, 15)
  assert.equal(validateImeiLocal(zeroImei).ok, true)
})

test('Qualcomm NV550 9-byte BCD encoder matches C reference vectors', () => {
  const s1 = buildNv550Preview('866005070898483', 1)
  assert.ok(s1)
  assert.equal(s1.parHex, '0x08,0x8A,0x66,0x00,0x05,0x07,0x98,0x48,0x38')
  assert.equal(s1.targetNvPath, '/nvm/num/550')
  assert.match(s1.iniPreview, /^\[NV_SYS1\]/)

  const s2 = buildNv550Preview('866005070903580', 2)
  assert.ok(s2)
  assert.equal(s2.parHex, '0x08,0x8A,0x66,0x00,0x05,0x07,0x09,0x53,0x08')
  assert.equal(s2.targetNvPath, '/nvm/context1/550')
  assert.match(s2.iniPreview, /^\[NV_EFS0\]/)
  assert.match(s2.iniPreview, /filepath=\/nvm\/context1\/550/)
})

test('UTF-16BE SPN hex decoder & masking helper', () => {
  assert.equal(decodeUtf16BeHex('4E2D56FD75354FE1'), '中国电信')
  assert.equal(decodeUtf16BeHex(''), '')
  assert.equal(maskIdentifier('860000000000009', 4, 4), '8600•••••••0009')
})

test('Unlock-free CLI command builder omits unlock code and escapes unsafe characters', () => {
  const emptyCmds = buildU60ImeiCommands()
  assert.equal(emptyCmds.imeiValid, false)
  assert.equal(emptyCmds.slot, 1)
  assert.match(emptyCmds.verify, /selftest/)
  assert.match(emptyCmds.verify, /read --slot all/)
  assert.match(emptyCmds.write, /write <15位IMEI> --slot 1$/)
  assert.doesNotMatch(emptyCmds.write, /unlock/)

  const readyCmds = buildU60ImeiCommands({
    imei: ['866005', '070903', '580'].join(''),
    slot: 2,
    binaryPath: '/data/ufi-tools/imei/u60-imei',
  })
  assert.equal(readyCmds.imeiValid, true)
  assert.equal(readyCmds.slot, 2)
  assert.equal(readyCmds.simulate, '/data/ufi-tools/imei/u60-imei simulate 866005070903580 --slot 2')
  assert.equal(readyCmds.write, '/data/ufi-tools/imei/u60-imei write 866005070903580 --slot 2')
})
