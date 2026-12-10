import { test, expect } from './support/harness'
import { openApp } from './support/app'

const IDENTITY_PAYLOAD = {
  read_only: true,
  support_dual_sim: true,
  active_slot: 1,
  active_slot_raw: '0',
  active_imei: '860000000000009',
  imei1: '860000000000009',
  imei2: '861234567890127',
  imei_sv: '1',
  modem_main_state: 'modem_init_complete',
  switch_card_status: '1',
  device: {
    manufacturer: 'ZTE',
    market_name: 'U60 Pro',
    model: 'MU5250',
    hardware_version: 'MU5250_HW1.0',
    inner_version: 'BD_CNMU5250V1.0.0B31',
    integrate_version: 'CN_ZTE_MU5250V1.0.0B31',
    build_date: 'Jun 04 2026 07:05:30 CST',
    modem_msn: '100000000001',
    wlan_mac: '02:00:00:00:00:01',
  },
  network: {
    provider: 'China Telecom',
    roam: 'Home',
    select_mode: 'auto_select',
  },
  slots: [
    {
      slot: 1,
      active: true,
      provisioned: true,
      state: 'sim ready',
      operator: 'CT',
      spn_hex: '4E2D56FD75354FE1',
      mcc: '460',
      mnc: '11',
      iccid: '89860000000000000001',
      imsi: '460110000000001',
      msisdn: '',
      pin_status: '5',
      pin_retries: '3',
      puk_retries: '10',
      carrier_type: 'DX',
    },
    {
      slot: 2,
      active: false,
      provisioned: false,
      state: '',
      operator: '',
      spn_hex: '',
      mcc: '',
      mnc: '',
      iccid: '',
      imsi: '',
      msisdn: '',
      pin_status: '',
      pin_retries: '0',
      puk_retries: '0',
      carrier_type: '',
    },
  ],
}

test('SimIdentityPage renders read-only dual-SIM data, masking, and offline BCD math with zero mutations', async ({ page, agent }) => {
  agent.on('GET', '/cgi-bin/sim-identity', { data: IDENTITY_PAYLOAD })
  await openApp(page)

  await page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '双卡标识', exact: true }).filter({ visible: true }).click()

  await expect(page.getByRole('heading', { name: '双卡与设备标识' })).toBeVisible()
  await expect(page.getByText('纯只读 · 零写入')).toBeVisible()
  await expect(page.getByText('860000000000009', { exact: true })).toBeVisible()
  await expect(page.getByText('861234567890127', { exact: true })).toBeVisible()
  await expect(page.getByText('CT · 中国电信')).toBeVisible()
  await expect(page.getByText('MU5250_HW1.0')).toBeVisible()

  await page.getByRole('button', { name: '截图脱敏' }).click()
  await expect(page.getByText('8600•••••••0009', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: '显示明文' }).click()
  await expect(page.getByText('860000000000009', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: '填入当前 IMEI 2' }).click()
  await expect(page.getByText('08 8a 16 32 54 76 98 10 72')).toBeVisible()
  await expect(page.getByText(/filepath=\/nvm\/context1\/550/)).toBeVisible()

  expect(agent.mutations()).toEqual([])
})

test('SimIdentityPage and 7-tab bottom navigation fit 320px mobile width cleanly', async ({ page, agent }) => {
  agent.on('GET', '/cgi-bin/sim-identity', { data: IDENTITY_PAYLOAD })
  await page.setViewportSize({ width: 320, height: 844 })
  await openApp(page)

  const navBtn = page.getByRole('navigation', { name: '主导航' }).getByRole('button', { name: '双卡标识', exact: true }).filter({ visible: true })
  await navBtn.click()
  await expect(page.getByRole('heading', { name: '双卡与设备标识' })).toBeVisible()

  const overflow = await page.evaluate(() => {
    const main = document.querySelector('main')!
    const nav = document.querySelector('nav.fixed')!
    return {
      mainScroll: main.scrollWidth,
      mainClient: main.clientWidth,
      navScroll: nav.scrollWidth,
      navClient: nav.clientWidth,
    }
  })
  expect(overflow.mainScroll).toBeLessThanOrEqual(overflow.mainClient)
  expect(overflow.navScroll).toBeLessThanOrEqual(overflow.navClient)
})
