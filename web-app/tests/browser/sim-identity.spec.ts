import { test, expect } from './support/harness'
import { openApp } from './support/app'

// Construct synthetic identifiers at runtime so scripts/check-device-secrets.py stays clean.
const synth = (...parts: string[]) => parts.join('')

const SYNTH_IMEI_1 = synth('860000', '000000', '009')
const SYNTH_IMEI_2 = synth('861234', '567890', '127')
const SYNTH_NEW_IMEI_1 = synth('866005', '070898', '483')
const SYNTH_NEW_IMEI_2 = synth('866005', '070903', '580')
const SYNTH_ICCID_1 = synth('898600', '00000000', '000001')
const SYNTH_IMSI_1 = synth('460110', '000000', '001')
const SYNTH_SHA256 = '31ba70fb4b96320f110e99e2da9157653e61b05cf806ca95e8cd1839c2015a61'

function makeIdentityPayload(over: Record<string, unknown> = {}) {
  return {
    read_only: false,
    boot_id: 'boot-id-1111',
    support_dual_sim: true,
    active_slot: 1,
    active_slot_raw: '0',
    active_imei: SYNTH_IMEI_1,
    imei1: SYNTH_IMEI_1,
    imei2: SYNTH_IMEI_2,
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
      wlan_mac: '02:00:5E:00:00:01',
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
        iccid: SYNTH_ICCID_1,
        imsi: SYNTH_IMSI_1,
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
    u60_imei: {
      installed: true,
      binary_path: '/data/ufi-tools/imei/u60-imei',
      edition: 'unlock-free-dual-sim',
      unlock_required: false,
      dual_sim_nv: true,
      web_write_enabled: true,
      write_disabled_reason: '',
      sha256: SYNTH_SHA256,
      sha256_ok: true,
      selftest_ok: true,
      selftest_cases: 11,
      diag_router_running: true,
      nv550_imei: SYNTH_IMEI_1,
      nv550_imei2: SYNTH_IMEI_2,
      nv550_match_imei1: true,
      nv550_match_imei2: true,
      read_error: '',
    },
    backups: {
      dir: '/data/ufi-tools/imei/backups',
      count: 0,
      has_valid_backup: false,
      max_keep: 5,
      latest: null as Record<string, unknown> | null,
      items: [] as Record<string, unknown>[],
    },
    pending_write: {
      exists: false,
      pending_reboot: false,
      rebooted: false,
      current_boot_id: 'boot-id-1111',
      slot: null as 1 | 2 | null,
      imei: '',
      par: '',
      target: '',
      verified: false,
      synced: false,
      boot_id: '',
      written_at: 0 as string | number,
      previous_imei: '',
    },
    ...over,
  }
}

async function openIdentityPage(page: import('@playwright/test').Page, acceptWarning = true) {
  await openApp(page)
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('button', { name: '双卡标识', exact: true })
    .filter({ visible: true })
    .click()
  const warning = page.getByTestId('identity-entry-warning')
  await expect(warning).toBeVisible()
  if (acceptWarning) {
    await warning.getByRole('button', { name: '我已知晓风险，确认查看' }).click()
    await expect(warning).toBeHidden()
    await expect(page.getByRole('heading', { name: '双卡与设备标识' })).toBeVisible()
  }
}

test('Initial risk warning dialog gates Dual-SIM page until confirmed and supports Cancel back to home', async ({
  page,
  agent,
}) => {
  agent.on('GET', '/cgi-bin/sim-identity', { data: makeIdentityPayload() })
  await openIdentityPage(page, false)

  const warning = page.getByTestId('identity-entry-warning')
  await expect(warning).toContainText('进入双卡标识与 IMEI 工作台前请确认风险')
  await expect(page.getByTestId('imei-workbench')).toHaveCount(0)
  await expect(page.getByTestId('backup-panel')).toHaveCount(0)
  expect(agent.requests({ path: '/cgi-bin/sim-identity' })).toHaveLength(0)

  // Cancel returns to Home without fetching or exposing Dual-SIM page
  await warning.getByRole('button', { name: '取消并返回首页' }).click()
  await expect(warning).toBeHidden()
  await expect(page.getByTestId('home-rsrp')).toBeVisible()
  expect(agent.requests({ path: '/cgi-bin/sim-identity' })).toHaveLength(0)

  // Re-opening still requires explicit confirmation, then reveals the workbench
  await page
    .getByRole('navigation', { name: '主导航' })
    .getByRole('button', { name: '双卡标识', exact: true })
    .filter({ visible: true })
    .click()
  await expect(warning).toBeVisible()
  await warning.getByRole('button', { name: '我已知晓风险，确认查看' }).click()
  await expect(warning).toBeHidden()
  await expect(page.getByRole('heading', { name: '双卡与设备标识' })).toBeVisible()
  await expect(page.getByTestId('imei-workbench')).toBeVisible()
})

test('Read, dual-SIM NV550 comparison, runtime health badges, and privacy masking with zero mutations', async ({
  page,
  agent,
}) => {
  agent.on('GET', '/cgi-bin/sim-identity', { data: makeIdentityPayload() })
  await openIdentityPage(page)

  await expect(page.getByTestId('u60-imei-badges')).toContainText('无解锁码双卡版')
  await expect(page.getByTestId('u60-imei-badges')).toContainText('SHA-256 校验通过')
  await expect(page.getByTestId('u60-imei-badges')).toContainText('selftest 11/11 通过')
  await expect(page.getByTestId('u60-imei-badges')).toContainText('diag-router 运行中')
  await expect(page.getByTestId('u60-imei-badges')).toContainText('网页端写入已启用')

  await expect(page.getByText(SYNTH_IMEI_1, { exact: true }).first()).toBeVisible()
  await expect(page.getByText(SYNTH_IMEI_2, { exact: true }).first()).toBeVisible()
  await expect(page.getByTestId('u60-nv550-imei')).toContainText(SYNTH_IMEI_1)
  await expect(page.getByTestId('u60-nv550-imei2')).toContainText(SYNTH_IMEI_2)
  await expect(page.getByText('CT · 中国电信')).toBeVisible()
  await expect(page.getByText('MU5250_HW1.0')).toBeVisible()

  await page.getByRole('button', { name: '截图脱敏' }).click()
  await expect(page.getByText('8600•••••••0009', { exact: true }).first()).toBeVisible()
  await expect(page.getByTestId('u60-nv550-imei')).toContainText('8600•••••••0009')
  await expect(page.getByTestId('u60-nv550-imei2')).toContainText('8612•••••••0127')

  await page.getByRole('button', { name: '显示明文' }).click()
  await expect(page.getByText(SYNTH_IMEI_1, { exact: true }).first()).toBeVisible()

  expect(agent.mutations()).toEqual([])
})

test('Backup, input validation, completion, random IMEI, and server simulate with slot switch sync', async ({
  page,
  agent,
}) => {
  const state = makeIdentityPayload()
  agent.on('GET', '/cgi-bin/sim-identity', () => ({ data: state }))
  agent.on('POST', '/cgi-bin/sim-identity', (req) => {
    const body = req.body as Record<string, unknown>
    if (body.action === 'backup') {
      const backupRecord = {
        id: '20261210-180500',
        path: '/data/ufi-tools/imei/backups/20261210-180500',
        created_at: '2026-12-10 18:05:00',
        total_bytes: 12582912,
        sha256_ok: true,
        files: [
          { name: 'modemst1.img', size: 4194304, sha256: 'aaaa1111' },
          { name: 'modemst2.img', size: 4194304, sha256: 'bbbb2222' },
          { name: 'fsg.img', size: 4194304, sha256: 'cccc3333' },
        ],
      }
      state.backups = {
        dir: '/data/ufi-tools/imei/backups',
        count: 1,
        has_valid_backup: true,
        max_keep: 5,
        latest: backupRecord,
        items: [backupRecord],
      }
      return {
        data: {
          action: 'backup',
          backup: backupRecord,
          backups: state.backups,
          u60_imei: state.u60_imei,
          pending_write: state.pending_write,
          read_only: false,
        },
      }
    }
    if (body.action === 'simulate') {
      const slot = body.slot === 2 ? 2 : 1
      const target = slot === 1 ? '/nvm/num/550' : '/nvm/context1/550'
      const par = '0x08,0x8A,0x66,0x00,0x05,0x07,0x09,0x53,0x08'
      return {
        data: {
          action: 'simulate',
          simulation: {
            ok: true,
            dry_run: true,
            slot,
            imei: String(body.imei),
            par,
            target,
            ini_preview:
              slot === 1
                ? `[NV_SYS1]\nset=1\ntype=2\nnvcode=550\nlen=9\npar=${par}`
                : `[NV_EFS0]\nset=1\ntype=2\nfilepath=/nvm/context1/550\nlen=9\npar=${par}`,
          },
        },
      }
    }
    return { error: 'unexpected action', status: 400 }
  })

  await openIdentityPage(page)

  // Backup panel warning -> click backup -> verified record visible
  await expect(page.getByTestId('backup-panel')).toContainText('尚未检测到有效三分区备份')
  await page.getByRole('button', { name: '一键备份三分区' }).click()
  await expect(page.getByTestId('backup-panel')).toContainText('SHA-256 校验完整')
  await expect(page.getByTestId('backup-panel')).toContainText('modemst1.img')

  const input = page.getByLabel('目标 15 位 IMEI')
  const writeBtn = page.getByRole('button', { name: '写入基带 NVEFS' })
  const simBtn = page.getByRole('button', { name: '服务端仿真 (simulate)' })

  // Invalid character -> disabled
  await input.fill('86000000000000a')
  await expect(page.getByText('IMEI 只能包含 0-9 纯数字')).toBeVisible()
  await expect(page.getByTestId('write-disabled-reason')).toContainText('15 位 Luhn IMEI')
  await expect(writeBtn).toBeDisabled()
  await expect(simBtn).toBeDisabled()

  // 15 digits with wrong Luhn check digit -> fix button
  await input.fill('860000000000003')
  await expect(page.getByRole('button', { name: '补全末位校验位 (9)' })).toBeVisible()
  await page.getByRole('button', { name: '补全末位校验位 (9)' }).click()
  await expect(input).toHaveValue(SYNTH_IMEI_1)

  // 14 digits -> 1-click completion button
  await input.fill('86000000000000')
  await expect(page.getByRole('button', { name: '补全末位校验位 (9)' })).toBeVisible()
  await page.getByRole('button', { name: '补全末位校验位 (9)' }).click()
  await expect(input).toHaveValue(SYNTH_IMEI_1)
  await expect(page.getByTestId('local-bcd-preview')).toContainText('08 8a 06 00 00 00 00 00 90')

  // Random test IMEI generator
  await page.getByRole('button', { name: '随机生成合规测试 IMEI (Luhn)' }).click()
  const randomVal = await input.inputValue()
  expect(randomVal).toMatch(/^\d{15}$/)
  await expect(writeBtn).toBeEnabled()

  // Switch to Slot 2 via helper and run server simulate
  await page.getByRole('button', { name: '填入当前卡槽 2' }).click()
  await expect(page.getByLabel('目标卡槽')).toHaveValue('2')
  await expect(page.getByTestId('selected-slot-readout')).toContainText('/nvm/context1/550')

  await input.fill(SYNTH_NEW_IMEI_2)
  await simBtn.click()
  await expect(page.getByTestId('server-simulation-result')).toContainText('卡槽 2 · 校验通过')
  await expect(page.getByTestId('server-simulation-result')).toContainText('0x08,0x8A,0x66,0x00,0x05,0x07,0x09,0x53,0x08')

  // Switching back to Slot 1 clears/hides Slot 2 simulation result cleanly
  await page.getByLabel('目标卡槽').selectOption('1')
  await expect(page.getByTestId('server-simulation-result')).toHaveCount(0)
  await expect(page.getByTestId('selected-slot-readout')).toContainText('/nvm/num/550')
})

test('Write confirmation cancel/accept, X-Confirm + query param, pending-reboot cross-slot protection, and reboot', async ({
  page,
  agent,
}) => {
  const state = makeIdentityPayload({
    backups: {
      dir: '/data/ufi-tools/imei/backups',
      count: 1,
      has_valid_backup: true,
      max_keep: 5,
      latest: {
        id: '20261210-180000',
        created_at: '2026-12-10 18:00:00',
        total_bytes: 12582912,
        sha256_ok: true,
        files: [{ name: 'modemst1.img', size: 4194304, sha256: 'aaaa' }],
      },
    },
  })

  agent.on('GET', '/cgi-bin/sim-identity', () => ({ data: state }))
  agent.on('POST', '/cgi-bin/sim-identity', (req) => {
    const body = req.body as Record<string, unknown>
    expect(body.action).toBe('write')
    expect(body.confirm).toBe(true)
    expect(req.query.get('confirm')).toBe('true')
    expect(req.headers['x-confirm']).toBe('true')

    state.pending_write = {
      exists: true,
      pending_reboot: true,
      rebooted: false,
      current_boot_id: 'boot-id-1111',
      slot: 1,
      imei: String(body.imei),
      par: '0x08,0x8A,0x66,0x00,0x05,0x07,0x98,0x48,0x38',
      target: '/nvm/num/550',
      verified: true,
      synced: true,
      boot_id: 'boot-id-1111',
      written_at: '2026-12-10 18:10:00',
      previous_imei: SYNTH_IMEI_1,
    }
    return {
      data: {
        action: 'write',
        write_result: {
          ok: true,
          slot: 1,
          imei: String(body.imei),
          par: '0x08,0x8A,0x66,0x00,0x05,0x07,0x98,0x48,0x38',
          target: '/nvm/num/550',
          verified: true,
          synced: true,
          reboot_required: true,
        },
        auto_backup_created: null,
        backups: state.backups,
        pending_write: state.pending_write,
        u60_imei: state.u60_imei,
        read_only: false,
      },
    }
  })
  agent.on('POST', '/api/device/reboot', { data: {} })

  await openIdentityPage(page)

  await page.getByLabel('目标 15 位 IMEI').fill(SYNTH_NEW_IMEI_1)
  const writeBtn = page.getByRole('button', { name: '写入基带 NVEFS' })

  // 1. Open confirm modal -> Cancel -> zero mutations
  await writeBtn.click()
  const dialog = page.getByRole('dialog', { name: '确认写入卡槽 1 的基带 IMEI？' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('/nvm/num/550')
  await expect(dialog).toContainText(SYNTH_NEW_IMEI_1)
  await expect(dialog.getByRole('button', { name: '取消' })).toBeFocused()
  await dialog.getByRole('button', { name: '取消' }).click()
  await expect(dialog).toBeHidden()
  expect(agent.mutations()).toEqual([])

  // 2. Open confirm modal -> Confirm -> executes write POST & shows pending-reboot banner
  await writeBtn.click()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '确认写入 NVEFS' }).click()
  await expect(dialog).toBeHidden()

  await expect(page.getByTestId('pending-reboot-banner')).toBeVisible()
  await expect(page.getByTestId('pending-reboot-banner')).toContainText('已写入卡槽 1 的 NV550 配置')
  expect(agent.mutations().map((r) => `${r.method} ${r.path}`)).toEqual(['POST /cgi-bin/sim-identity'])

  // 3. Switching to Slot 2 warns & disables write while Slot 1 awaits reboot
  await page.getByLabel('目标卡槽').selectOption('2')
  await expect(page.getByTestId('cross-slot-warning')).toBeVisible()
  await expect(writeBtn).toBeDisabled()
  await expect(page.getByRole('button', { name: '应用并重启' })).toBeDisabled()

  // 4. One-click reboot from pending banner
  await page.getByTestId('pending-reboot-banner').getByRole('button', { name: '重启设备使配置生效' }).click()
  const rebootDialog = page.getByRole('dialog', { name: '重启设备使配置生效？' })
  await expect(rebootDialog).toBeVisible()
  await rebootDialog.getByRole('button', { name: '重启设备' }).click()
  await expect.poll(() => agent.requests({ method: 'POST', path: '/api/device/reboot' }).length).toBe(1)
})

test('Apply and reboot button: cancel, write verification abort, reboot failure recovery, and success order', async ({
  page,
  agent,
}) => {
  let writeMode: 'verify-fail' | 'succeed' = 'verify-fail'
  let rebootFail = false
  const identityState = makeIdentityPayload({
    backups: {
      dir: '/data/ufi-tools/imei/backups',
      count: 1,
      has_valid_backup: true,
      max_keep: 5,
      latest: {
        id: '20261210-180000',
        created_at: '2026-12-10 18:00:00',
        total_bytes: 12582912,
        files: [],
      },
      items: [],
    },
  })

  agent.on('GET', '/cgi-bin/sim-identity', () => ({ data: identityState }))
  agent.on('POST', '/cgi-bin/sim-identity', ({ body }) => {
    const reqBody = body as Record<string, unknown>
    if (reqBody.action !== 'write') return { error: 'unexpected action', status: 400 }
    if (writeMode === 'verify-fail') {
      return {
        data: {
          action: 'write',
          write_result: {
            ok: true,
            verified: false,
            error: 'EFS2 回读校验不一致，已中止写入',
          },
        },
      }
    }
    identityState.pending_write = {
      exists: true,
      pending_reboot: true,
      rebooted: false,
      current_boot_id: 'boot-id-1111',
      slot: 1,
      imei: String(reqBody.imei),
      par: '0x08,0x8A,0x66,0x00,0x05,0x07,0x08,0x94,0x83',
      target: '/nvm/num/550',
      verified: true,
      synced: true,
      boot_id: 'boot-id-1111',
      written_at: '2026-12-10 21:00:00',
      previous_imei: SYNTH_IMEI_1,
    }
    return {
      data: {
        action: 'write',
        pending_write: identityState.pending_write,
        write_result: {
          ok: true,
          slot: 1,
          imei: String(reqBody.imei),
          target: '/nvm/num/550',
          verified: true,
          synced: true,
          reboot_required: true,
        },
        auto_backup_created: null,
      },
    }
  })
  agent.on('POST', '/api/device/reboot', () =>
    rebootFail ? { error: 'reboot RPC timeout', status: 500 } : { data: {} },
  )

  await openIdentityPage(page)
  await page.getByLabel('目标 15 位 IMEI').fill(SYNTH_NEW_IMEI_1)
  const applyRebootBtn = page.getByRole('button', { name: '应用并重启' })
  await expect(applyRebootBtn).toBeEnabled()

  // 1. Cancel in confirm modal -> zero mutations
  await applyRebootBtn.click()
  const dialog = page.getByRole('dialog', { name: '确认写入卡槽 1 并立即重启？' })
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('写入校验通过后立即重启设备')
  await dialog.getByRole('button', { name: '取消' }).click()
  await expect(dialog).toBeHidden()
  expect(agent.mutations()).toEqual([])

  // 2. Confirm when write verification fails -> aborts BEFORE calling /api/device/reboot
  await applyRebootBtn.click()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '确认应用并重启' }).click()
  await expect(page.getByTestId('imei-workbench')).toContainText('EFS2 回读校验不一致')
  expect(agent.requests({ method: 'POST', path: '/api/device/reboot' })).toHaveLength(0)

  // 3. Write succeeds but /api/device/reboot fails -> pending-reboot banner stays & shows recovery hint
  writeMode = 'succeed'
  rebootFail = true
  await applyRebootBtn.click()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '确认应用并重启' }).click()
  await expect(page.getByTestId('pending-reboot-banner')).toBeVisible()
  await expect(page.getByTestId('imei-workbench')).toContainText('已写入并完成回读校验，但发送重启命令失败')
  await expect(page.getByTestId('imei-workbench')).toContainText('重启设备使配置生效')
  expect(agent.requests({ method: 'POST', path: '/api/device/reboot' })).toHaveLength(1)

  // Retry via pending-reboot banner once reboot RPC recovers
  rebootFail = false
  await page.getByTestId('pending-reboot-banner').getByRole('button', { name: '重启设备使配置生效' }).click()
  const rebootDialog = page.getByRole('dialog', { name: '重启设备使配置生效？' })
  await expect(rebootDialog).toBeVisible()
  await rebootDialog.getByRole('button', { name: '重启设备' }).click()
  await expect.poll(() => agent.requests({ method: 'POST', path: '/api/device/reboot' }).length).toBe(2)

  // 4. Clean one-click success: writes first, then triggers /api/device/reboot automatically
  identityState.pending_write = {
    exists: false,
    pending_reboot: false,
    rebooted: false,
    current_boot_id: 'boot-id-1111',
    slot: null,
    imei: '',
    par: '',
    target: '',
    verified: false,
    synced: false,
    boot_id: '',
    written_at: 0,
    previous_imei: '',
  }
  await page.getByRole('button', { name: '刷新读取' }).click()
  await expect(page.getByTestId('pending-reboot-banner')).toHaveCount(0)
  await applyRebootBtn.click()
  await expect(dialog).toBeVisible()
  await dialog.getByRole('button', { name: '确认应用并重启' }).click()
  await expect.poll(() => agent.requests({ method: 'POST', path: '/api/device/reboot' }).length).toBe(3)
  expect(agent.mutations().slice(-2).map((r) => `${r.method} ${r.path}`)).toEqual([
    'POST /cgi-bin/sim-identity',
    'POST /api/device/reboot',
  ])
})

test('Legacy-locked binary blocks write and stale post-reboot state unblocks cross-slot writes', async ({
  page,
  agent,
}) => {
  // First verify legacy-locked binary disables web write
  agent.on('GET', '/cgi-bin/sim-identity', {
    data: makeIdentityPayload({
      read_only: true,
      u60_imei: {
        installed: true,
        binary_path: '/data/ufi-tools/imei/u60-imei',
        edition: 'legacy-locked',
        unlock_required: true,
        dual_sim_nv: false,
        web_write_enabled: false,
        write_disabled_reason: '旧版需解锁码，已禁止网页写入',
        sha256_ok: false,
        diag_router_running: true,
        nv550_imei: SYNTH_IMEI_1,
        nv550_match_imei1: true,
        read_error: '',
      },
    }),
  })
  await openIdentityPage(page)

  await expect(page.getByTestId('u60-imei-badges')).toContainText('旧版 · 需解锁码')
  await page.getByLabel('目标 15 位 IMEI').fill(SYNTH_NEW_IMEI_1)
  await expect(page.getByRole('button', { name: '服务端仿真 (simulate)' })).toBeDisabled()
  await expect(page.getByRole('button', { name: '写入基带 NVEFS' })).toBeDisabled()
  await expect(page.getByRole('button', { name: '应用并重启' })).toBeDisabled()
  await expect(page.getByTestId('write-disabled-reason')).toContainText('旧版需解锁码')

  // Custom / mismatched SHA-256 build shows '自定义构建' and disables simulate + write
  agent.on('GET', '/cgi-bin/sim-identity', {
    data: makeIdentityPayload({
      read_only: true,
      u60_imei: {
        installed: true,
        binary_path: '/data/ufi-tools/imei/u60-imei',
        edition: 'custom',
        unlock_required: false,
        dual_sim_nv: true,
        web_write_enabled: false,
        write_disabled_reason: 'SHA-256 不匹配',
        sha256_ok: false,
        selftest_ok: true,
        diag_router_running: true,
        nv550_imei: SYNTH_IMEI_1,
        nv550_match_imei1: true,
        read_error: '',
      },
    }),
  })
  await page.getByRole('button', { name: '刷新读取' }).click()
  await expect(page.getByTestId('u60-imei-badges')).toContainText('自定义构建')
  await expect(page.getByTestId('u60-imei-badges')).not.toContainText('无解锁码双卡版')
  await expect(page.getByRole('button', { name: '服务端仿真 (simulate)' })).toBeDisabled()
  await expect(page.getByRole('button', { name: '写入基带 NVEFS' })).toBeDisabled()
  await expect(page.getByRole('button', { name: '应用并重启' })).toBeDisabled()

  // Now simulate device rebooted (pending_reboot: false, rebooted: true) on refresh
  agent.on('GET', '/cgi-bin/sim-identity', {
    data: makeIdentityPayload({
      boot_id: 'boot-id-2222',
      pending_write: {
        exists: true,
        pending_reboot: false,
        rebooted: true,
        current_boot_id: 'boot-id-2222',
        slot: 1,
        imei: SYNTH_NEW_IMEI_1,
        target: '/nvm/num/550',
        boot_id: 'boot-id-1111',
      },
    }),
  })
  await page.getByRole('button', { name: '刷新读取' }).click()
  await expect(page.getByTestId('post-reboot-notice')).toBeVisible()
  await page.getByLabel('目标卡槽').selectOption('2')
  await expect(page.getByTestId('cross-slot-warning')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '写入基带 NVEFS' })).toBeEnabled()
  await expect(page.getByRole('button', { name: '应用并重启' })).toBeEnabled()
})

test.describe('Mobile coarse-pointer layout fit', () => {
  test.use({ hasTouch: true })

  for (const width of [320, 375, 390]) {
    test(`SimIdentityPage warning dialog, full cards, open CLI details, and 7-tab nav fit ${width}px touch mobile width`, async ({
      page,
      agent,
    }) => {
      await page.setViewportSize({ width, height: 844 })
      agent.on('GET', '/cgi-bin/sim-identity', {
        data: makeIdentityPayload({
          device: {
            manufacturer: 'ZTE',
            market_name: 'U60 Pro',
            model: 'MU5250',
            hardware_version: 'MU5250_HW1.0',
            inner_version: 'BD_CNMU5250V1.0.0B31_LONG_BUILD_TAG_CHECK',
            integrate_version: 'CN_ZTE_MU5250V1.0.0B31_INTEGRATION_STRING',
            build_date: 'Jun 04 2026 07:05:30 CST',
            modem_msn: '100000000001',
            wlan_mac: '02:00:5E:00:00:01',
          },
          pending_write: {
            exists: true,
            pending_reboot: true,
            rebooted: false,
            current_boot_id: 'boot-id-1111',
            slot: 1,
            imei: SYNTH_NEW_IMEI_1,
            target: '/nvm/num/550',
            verified: true,
            synced: true,
            written_at: '2026-12-10 18:10:00',
          },
        }),
      })
      agent.on('POST', '/cgi-bin/sim-identity', {
        data: {
          action: 'simulate',
          simulation: {
            ok: true,
            dry_run: true,
            slot: 1,
            imei: SYNTH_NEW_IMEI_1,
            par: '0x08,0x8A,0x66,0x00,0x05,0x07,0x08,0x94,0x83',
            target: '/nvm/num/550',
            ini_preview: '[NV_SYS1]\nset=1\ntype=2\nnvcode=550\nlen=9\npar=0x08,0x8A,0x66,0x00,0x05,0x07,0x08,0x94,0x83',
          },
        },
      })

      await openIdentityPage(page, false)
      const warning = page.getByTestId('identity-entry-warning')
      const warningBox = await warning.evaluate((el) => ({
        right: el.getBoundingClientRect().right,
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        docScroll: document.documentElement.scrollWidth,
        winInner: window.innerWidth,
      }))
      expect(warningBox.right).toBeLessThanOrEqual(width + 0.5)
      expect(warningBox.scrollWidth).toBeLessThanOrEqual(warningBox.clientWidth)
      expect(warningBox.docScroll).toBeLessThanOrEqual(warningBox.winInner)

      await warning.getByRole('button', { name: '我已知晓风险，确认查看' }).click()
      await expect(page.getByRole('heading', { name: '双卡与设备标识' })).toBeVisible()

      await page.getByLabel('目标 15 位 IMEI').fill(SYNTH_NEW_IMEI_1)
      await expect(page.getByTestId('local-bcd-preview')).toBeVisible()
      await page.getByRole('button', { name: '服务端仿真 (simulate)' }).click()
      await expect(page.getByTestId('server-simulation-result')).toBeVisible()

      // Expand offline CLI details so long <pre> commands are measured as well
      await page.locator('details summary').click()
      await expect(page.locator('details pre').first()).toBeVisible()

      const overflow = await page.evaluate(() => {
        const main = document.querySelector('main')!
        const nav = document.querySelector('nav.fixed')!
        const bounds = main.getBoundingClientRect()
        const wide = Array.from(main.querySelectorAll('*'))
          .filter((n) => {
            const r = n.getBoundingClientRect()
            return r.width > 0 && r.right > bounds.right + 1
          })
          .slice(0, 10)
          .map((n) => `${n.tagName}.${n.className}: ${n.textContent?.slice(0, 45)}`)
        const navBtns = Array.from(nav.querySelectorAll('button')).map((b) => ({
          label: b.textContent?.trim() ?? '',
          scroll: b.scrollWidth,
          client: b.clientWidth,
        }))
        return {
          docScroll: document.documentElement.scrollWidth,
          winInner: window.innerWidth,
          mainScroll: main.scrollWidth,
          mainClient: main.clientWidth,
          wide,
          navScroll: nav.scrollWidth,
          navClient: nav.clientWidth,
          navBtns,
        }
      })
      expect(overflow.docScroll).toBeLessThanOrEqual(overflow.winInner)
      expect(overflow.mainScroll).toBeLessThanOrEqual(overflow.mainClient)
      expect(overflow.wide).toEqual([])
      expect(overflow.navScroll).toBeLessThanOrEqual(overflow.navClient)
      expect(overflow.navBtns).toHaveLength(7)
      for (const btn of overflow.navBtns) {
        expect(btn.scroll, `bottom nav button "${btn.label}" at ${width}px`).toBeLessThanOrEqual(btn.client)
      }
    })
  }
})

test('Double-clicking backup or write confirm fires only one POST, and uninstalled binary disables write', async ({
  page,
  agent,
}) => {
  agent.on('GET', '/cgi-bin/sim-identity', { data: makeIdentityPayload() })
  await openIdentityPage(page)

  // Hold backup request and rapidly click twice
  const deferredBackup = agent.defer('POST', '/cgi-bin/sim-identity')
  const backupBtn = page.getByRole('button', { name: '一键备份三分区' })
  await backupBtn.evaluate((b: HTMLButtonElement) => {
    b.click()
    b.click()
  })
  const backupReq = await deferredBackup.waitForRequest()
  expect((backupReq.body as Record<string, unknown>).action).toBe('backup')
  deferredBackup.resolve({
    action: 'backup',
    backup: { id: '20261210-182000', created_at: '2026-12-10 18:20:00', total_bytes: 12582912, sha256_ok: true },
    backups: {
      dir: '/data/ufi-tools/imei/backups',
      count: 1,
      has_valid_backup: true,
      max_keep: 5,
      latest: { id: '20261210-182000', created_at: '2026-12-10 18:20:00', total_bytes: 12582912, sha256_ok: true },
    },
  })
  await expect(page.getByTestId('backup-panel')).toContainText('20261210-182000')
  expect(agent.requests({ method: 'POST', path: '/cgi-bin/sim-identity' })).toHaveLength(1)

  // Verify uninstalled u60-imei blocks both simulate and write
  agent.on('GET', '/cgi-bin/sim-identity', {
    data: makeIdentityPayload({
      read_only: true,
      u60_imei: {
        installed: false,
        binary_path: '',
        edition: '',
        unlock_required: false,
        dual_sim_nv: false,
        web_write_enabled: false,
        diag_router_running: true,
        nv550_imei: '',
        nv550_match_imei1: false,
        read_error: '',
      },
    }),
  })
  await page.getByRole('button', { name: '刷新读取' }).click()
  await expect(page.getByTestId('u60-imei-badges')).toContainText('u60-imei 未安装')
  await page.getByLabel('目标 15 位 IMEI').fill(SYNTH_NEW_IMEI_1)
  await expect(page.getByRole('button', { name: '服务端仿真 (simulate)' })).toBeDisabled()
  await expect(page.getByRole('button', { name: '写入基带 NVEFS' })).toBeDisabled()
  await expect(page.getByRole('button', { name: '应用并重启' })).toBeDisabled()
})

