const assert = require('node:assert/strict')
const test = require('node:test')

const {
  luhnExpectedCheck,
  validateImeiLocal,
  buildNv550Preview,
  decodeUtf16BeHex,
  maskIdentifier,
} = require('../src/features/identity/identityUtils.ts')

test('Luhn check digit matches reference IMEI', () => {
  assert.equal(luhnExpectedCheck('86000000000000'), 9)
  assert.equal(validateImeiLocal('860000000000009').ok, true)
  const bad = validateImeiLocal('860000000000003')
  assert.equal(bad.ok, false)
  assert.equal(bad.expectedDigit, 9)
  assert.equal(bad.suggested, '860000000000009')
})

test('Qualcomm NV550 9-byte BCD encoder matches reference vectors', () => {
  const s1 = buildNv550Preview('860000000000009', 1)
  assert.ok(s1)
  assert.equal(s1.bytes9Hex, '08 8a 06 00 00 00 00 00 90')
  assert.equal(s1.targetNvPath, '/nvm/num/550')
  assert.match(s1.iniPreview, /^\[NV_SYS1\]/)
  assert.match(s1.iniPreview, /par=0x08,0x8A,0x06,0x00,0x00,0x00,0x00,0x00,0x90/)

  const s2 = buildNv550Preview('861234567890127', 2)
  assert.ok(s2)
  assert.equal(s2.bytes9Hex, '08 8a 16 32 54 76 98 10 72')
  assert.equal(s2.targetNvPath, '/nvm/context1/550')
  assert.match(s2.iniPreview, /^\[NV_EFS0\]/)
  assert.match(s2.iniPreview, /filepath=\/nvm\/context1\/550/)
})

test('UTF-16BE SPN hex decoder & masking helper', () => {
  assert.equal(decodeUtf16BeHex('4E2D56FD75354FE1'), '中国电信')
  assert.equal(decodeUtf16BeHex(''), '')
  assert.equal(maskIdentifier('860000000000009', 4, 4), '8600•••••••0009')
})
