import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../../data/api'
import { req } from '../../data/client'
import { Button, Field, Input, Select, Toggle } from '../../ui/controls'
import { confirm, toast, toastError } from '../../ui/feedback'
import { Card, Chip, InlineStatus, Row, Skeleton } from '../../ui/primitives'
import {
  buildNv550Preview,
  buildU60ImeiCommands,
  completeImeiCheckDigit,
  decodeUtf16BeHex,
  generateRandomTestImei,
  maskIdentifier,
  validateImeiLocal,
} from './identityUtils'

interface SlotIdentity {
  slot: 1 | 2
  active: boolean
  provisioned: boolean
  state: string
  operator: string
  spn_hex: string
  mcc: string
  mnc: string
  iccid: string
  imsi: string
  msisdn: string
  pin_status: string
  pin_retries: string
  puk_retries: string
  carrier_type: string
}

interface U60ImeiStatus {
  installed: boolean
  binary_path: string
  edition?: string
  unlock_required?: boolean
  dual_sim_nv?: boolean
  web_write_enabled?: boolean
  write_disabled_reason?: string
  sha256?: string
  sha256_ok?: boolean
  selftest_ok?: boolean
  selftest_cases?: number
  diag_router_running: boolean
  openssl_available?: boolean
  nv550_imei: string
  nv550_imei2?: string
  nv550_match_imei1: boolean
  nv550_match_imei2?: boolean
  fingerprint?: string
  read_error: string
}

interface BackupFileInfo {
  name: string
  size?: number
  sha256?: string
}

interface BackupRecord {
  id: string
  path?: string
  created_at?: string | number
  total_bytes?: number
  sha256_ok: boolean
  files?: BackupFileInfo[]
}

interface BackupsSummary {
  dir?: string
  count: number
  has_valid_backup: boolean
  max_keep?: number
  latest: BackupRecord | null
  items?: BackupRecord[]
}

interface PendingWriteState {
  exists: boolean
  pending_reboot: boolean
  rebooted?: boolean
  current_boot_id?: string
  slot: 1 | 2 | null
  imei: string
  par?: string
  target?: string
  verified?: boolean
  synced?: boolean
  boot_id?: string
  written_at?: string | number
  previous_imei?: string
}

interface SimulateResult {
  ok: boolean
  dry_run?: boolean
  slot: 1 | 2
  imei: string
  par: string
  target: string
  ini_preview?: string
}

interface SimIdentityPayload {
  read_only: boolean
  boot_id?: string
  support_dual_sim: boolean
  active_slot: number | null
  active_slot_raw: string
  active_imei: string
  imei1: string
  imei2: string
  imei_sv: string
  modem_main_state: string
  switch_card_status: string
  device: {
    manufacturer: string
    market_name: string
    model: string
    hardware_version: string
    inner_version: string
    integrate_version: string
    build_date: string
    modem_msn: string
    wlan_mac: string
  }
  network: {
    provider: string
    roam: string
    select_mode: string
  }
  slots: SlotIdentity[]
  u60_imei?: U60ImeiStatus
  backups?: BackupsSummary
  pending_write?: PendingWriteState
}

type BusyAction = 'backup' | 'simulate' | 'write' | 'write_reboot' | 'reboot' | null

function formatSimState(state: string): { label: string; present: boolean } {
  const norm = state.trim().toLowerCase()
  if (norm === 'sim ready' || norm === 'ready') return { label: '已就绪 (sim ready)', present: true }
  if (!norm || norm === 'no sim' || norm === 'absent' || norm === 'sim absent') {
    return { label: norm || '未插卡 / 空槽', present: false }
  }
  return { label: state, present: norm !== 'none' }
}

function formatPinStatus(code: string): string {
  switch (code.trim()) {
    case '5':
      return '就绪（未锁 PIN）'
    case '1':
      return '待验证 PIN'
    case '2':
      return '待验证 PUK'
    case '':
      return '—'
    default:
      return `状态码 ${code}`
  }
}

function formatTimestamp(val?: string | number): string {
  if (val === undefined || val === null || val === '') return '—'
  if (typeof val === 'number' || /^\d+$/.test(String(val).trim())) {
    const num = Number(val)
    if (!Number.isFinite(num) || num <= 0) return '—'
    const d = new Date(num < 1e12 ? num * 1000 : num)
    if (Number.isNaN(d.getTime())) return String(val)
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
  }
  return String(val).trim()
}

function formatBytes(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—'
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KiB`
  return `${bytes} B`
}

function nvTargetPath(slot: 1 | 2): string {
  return slot === 1 ? '/nvm/num/550' : '/nvm/context1/550'
}

export default function SimIdentityPage({ onCancel }: { onCancel?: () => void } = {}) {
  const [entryConfirmed, setEntryConfirmed] = useState(false)
  const [data, setData] = useState<SimIdentityPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [masked, setMasked] = useState(false)
  const [copiedKey, setCopiedKey] = useState('')

  const [targetSlot, setTargetSlot] = useState<1 | 2>(1)
  const [targetImei, setTargetImei] = useState('')
  const [autoBackupBeforeWrite, setAutoBackupBeforeWrite] = useState(true)
  const [simResult, setSimResult] = useState<SimulateResult | null>(null)
  const [busyAction, setBusyAction] = useState<BusyAction>(null)
  const actionLockRef = useRef(false)

  const fetchIdentity = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true)
    setError('')
    try {
      const res = await req('GET', '/cgi-bin/sim-identity', undefined, undefined, 15_000, '')
      setData(res as unknown as SimIdentityPayload)
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取双卡与设备标识失败')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    if (!entryConfirmed) return
    void fetchIdentity(false)
  }, [entryConfirmed, fetchIdentity])

  useEffect(() => {
    if (entryConfirmed || !onCancel) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [entryConfirmed, onCancel])

  const copyText = useCallback(async (key: string, text: string) => {
    if (!text) return
    try {
      await navigator.clipboard.writeText(text)
      setCopiedKey(key)
      window.setTimeout(() => setCopiedKey((cur) => (cur === key ? '' : cur)), 1600)
    } catch {
      /* Clipboard unavailable in non-HTTPS contexts; ignore silently. */
    }
  }, [])

  const showId = useCallback(
    (val: string, keepStart = 4, keepEnd = 4) => {
      if (!val) return '—'
      return masked ? maskIdentifier(val, keepStart, keepEnd) : val
    },
    [masked],
  )

  const u60 = data?.u60_imei
  const backups = data?.backups
  const pendingWrite = data?.pending_write

  const hasPendingReboot = Boolean(
    pendingWrite?.exists && pendingWrite.pending_reboot && (pendingWrite.slot === 1 || pendingWrite.slot === 2),
  )
  const pendingOtherSlot = Boolean(hasPendingReboot && pendingWrite?.slot && pendingWrite.slot !== targetSlot)
  const pendingSameSlot = Boolean(hasPendingReboot && pendingWrite?.slot === targetSlot)
  const showRebootedNotice = Boolean(
    pendingWrite?.exists && !pendingWrite.pending_reboot && pendingWrite.rebooted && (pendingWrite.slot === 1 || pendingWrite.slot === 2),
  )

  const isLegacyLocked = Boolean(u60?.installed && (u60.unlock_required || u60.edition === 'legacy-locked'))
  const isCustomEdition = Boolean(
    u60?.installed && !isLegacyLocked && (u60.edition === 'custom' || u60.sha256_ok === false),
  )
  const simulateReady = Boolean(
    u60?.installed && !isLegacyLocked && u60.sha256_ok !== false && u60.selftest_ok !== false,
  )
  const writeReady = Boolean(
    simulateReady &&
      u60?.web_write_enabled &&
      (u60.dual_sim_nv ?? true) &&
      u60.diag_router_running,
  )

  const imei1Check = useMemo(() => validateImeiLocal(data?.imei1 ?? ''), [data?.imei1])
  const imei2Check = useMemo(() => validateImeiLocal(data?.imei2 ?? ''), [data?.imei2])
  const cleanTargetImei = targetImei.trim()
  const targetValidation = useMemo(() => validateImeiLocal(targetImei), [targetImei])
  const completedImei = useMemo(() => completeImeiCheckDigit(targetImei), [targetImei])
  const localPreview = useMemo(() => buildNv550Preview(targetImei, targetSlot), [targetImei, targetSlot])
  const cliCommands = useMemo(
    () =>
      buildU60ImeiCommands({
        imei: targetImei,
        slot: targetSlot,
        binaryPath: u60?.binary_path || undefined,
      }),
    [targetImei, targetSlot, u60?.binary_path],
  )

  // Only show server simulation output when it matches the currently selected slot and IMEI.
  const activeSimulation =
    simResult && simResult.slot === targetSlot && simResult.imei === cleanTargetImei ? simResult : null

  const currentSlotUbusImei = targetSlot === 1 ? (data?.imei1 ?? '') : (data?.imei2 ?? '')
  const currentSlotNv550Imei = targetSlot === 1 ? (u60?.nv550_imei ?? '') : (u60?.nv550_imei2 ?? '')

  const mergeServerFragment = useCallback((res: Record<string, unknown>) => {
    setData((prev) => {
      if (!prev) return prev
      return {
        ...prev,
        ...(typeof res.read_only === 'boolean' ? { read_only: res.read_only } : {}),
        ...(res.u60_imei && typeof res.u60_imei === 'object' ? { u60_imei: res.u60_imei as U60ImeiStatus } : {}),
        ...(res.backups && typeof res.backups === 'object' ? { backups: res.backups as BackupsSummary } : {}),
        ...(res.pending_write && typeof res.pending_write === 'object'
          ? { pending_write: res.pending_write as PendingWriteState }
          : {}),
      }
    })
  }, [])

  const handleBackup = useCallback(async () => {
    if (actionLockRef.current || busyAction !== null) return
    actionLockRef.current = true
    setBusyAction('backup')
    setActionError('')
    try {
      const res = await req('POST', '/cgi-bin/sim-identity', { action: 'backup' }, undefined, 30_000, '')
      mergeServerFragment(res)
      if (!res.backups) await fetchIdentity(false)
      toast('三分区备份已完成（modemst1 / modemst2 / fsg）')
    } catch (e) {
      setActionError(e instanceof Error ? e.message : '执行基带分区备份失败')
    } finally {
      actionLockRef.current = false
      setBusyAction(null)
    }
  }, [busyAction, fetchIdentity, mergeServerFragment])

  const handleSimulate = useCallback(async () => {
    if (actionLockRef.current || busyAction !== null) return
    if (!targetValidation.ok || !simulateReady) return
    const frozenSlot = targetSlot
    const frozenImei = cleanTargetImei
    actionLockRef.current = true
    setBusyAction('simulate')
    setActionError('')
    try {
      const res = await req(
        'POST',
        '/cgi-bin/sim-identity',
        { action: 'simulate', slot: frozenSlot, imei: frozenImei },
        undefined,
        15_000,
        '',
      )
      const sim = (res.simulation && typeof res.simulation === 'object' ? res.simulation : res) as Partial<SimulateResult>
      if (!sim || sim.ok === false) {
        throw new Error('服务端仿真返回失败')
      }
      setSimResult({
        ok: true,
        dry_run: sim.dry_run ?? true,
        slot: sim.slot === 2 ? 2 : 1,
        imei: typeof sim.imei === 'string' && sim.imei ? sim.imei : frozenImei,
        par: typeof sim.par === 'string' ? sim.par : '',
        target: typeof sim.target === 'string' && sim.target ? sim.target : nvTargetPath(frozenSlot),
        ini_preview: typeof sim.ini_preview === 'string' ? sim.ini_preview : undefined,
      })
      toast(`服务端仿真通过（卡槽 ${frozenSlot}，未写入基带）`)
    } catch (e) {
      setActionError(e instanceof Error ? e.message : '服务端仿真失败')
    } finally {
      actionLockRef.current = false
      setBusyAction(null)
    }
  }, [busyAction, cleanTargetImei, simulateReady, targetSlot, targetValidation.ok])

  const handleReboot = useCallback(async () => {
    if (actionLockRef.current || busyAction !== null) return
    actionLockRef.current = true
    try {
      const pw = data?.pending_write
      const ok = await confirm({
        title: '重启设备使配置生效？',
        body: '设备将重启以让基带读取 /nvefs/nvconfig.ini 中的新 IMEI 配置，所有网络连接会中断约 10–30 秒。',
        details:
          pw?.exists && pw.pending_reboot && pw.slot
            ? [
                { label: '待生效卡槽', value: `卡槽 ${pw.slot}` },
                { label: '已写入 IMEI', value: showId(pw.imei, 4, 4) },
                { label: 'NV 路径', value: pw.target || nvTargetPath(pw.slot) },
              ]
            : undefined,
        confirmLabel: '重启设备',
        kind: 'danger',
      })
      if (!ok) return
      setBusyAction('reboot')
      setActionError('')
      await api.reboot()
      toast('重启命令已发送，请等待设备重新上线')
    } catch (e) {
      toastError(e, '发送重启命令失败')
    } finally {
      actionLockRef.current = false
      setBusyAction(null)
    }
  }, [busyAction, data?.pending_write, showId])

  const handleWrite = useCallback(
    async (rebootAfter = false) => {
      if (actionLockRef.current || busyAction !== null) return
      if (!writeReady || !targetValidation.ok || pendingOtherSlot) return

      const frozenSlot = targetSlot
      const frozenImei = cleanTargetImei
      const frozenAutoBackup = autoBackupBeforeWrite
      const frozenCurrentImei = currentSlotNv550Imei || currentSlotUbusImei
      const frozenTargetPath = nvTargetPath(frozenSlot)
      const frozenHasBackup = Boolean(backups?.has_valid_backup)
      const frozenBackupLabel = frozenHasBackup
        ? `已有有效备份 (${backups?.latest?.id || 'SHA-256 已校验'})`
        : frozenAutoBackup
          ? '暂无备份（本次写入前将自动备份）'
          : '暂无备份（未开启自动备份）'

      actionLockRef.current = true
      try {
        const ok = await confirm({
          title: rebootAfter
            ? `确认写入卡槽 ${frozenSlot} 并立即重启？`
            : `确认写入卡槽 ${frozenSlot} 的基带 IMEI？`,
          confirmLabel: rebootAfter ? '确认应用并重启' : '确认写入 NVEFS',
          kind: 'danger',
          details: [
            { label: '目标卡槽', value: `卡槽 ${frozenSlot} (${frozenSlot === 1 ? '[NV_SYS1]' : '[NV_EFS0]'})` },
            {
              label: '当前 → 新 IMEI',
              value: `${frozenCurrentImei ? showId(frozenCurrentImei, 4, 4) : '未读取'} → ${showId(frozenImei, 4, 4)}`,
            },
            { label: 'NV 目标路径', value: frozenTargetPath },
            { label: '分区备份状态', value: frozenBackupLabel },
            ...(rebootAfter ? [{ label: '后续动作', value: '写入校验通过后立即重启设备（断网约 10–30 秒）' }] : []),
          ],
          consequence: rebootAfter
            ? '将通过 DIAG EFS2 写入 /nvefs/nvconfig.ini 并完成逐字节回读校验与刷盘；校验通过后立即发送重启命令使基带生效。若写入或校验失败，将自动中止重启；建议提前拔出 SIM 卡或开启飞行模式。'
            : '将通过 DIAG EFS2 写入 /nvefs/nvconfig.ini 并完成逐字节回读校验与刷盘，需重启设备后基带才生效；同一重启周期仅建议写入一个卡槽，并建议提前拔出 SIM 卡或开启飞行模式、确认已完成分区备份。',
          recovery: rebootAfter
            ? '若写入成功但发送重启命令失败，可点击页面「重启设备使配置生效」重试；若需回退，可用同样方式写回原 IMEI 或通过三分区备份恢复。'
            : '写入后需重启设备使配置生效；若需回退，可用同样方式写回原 IMEI 或通过三分区备份恢复。',
        })
        if (!ok) return

        setBusyAction(rebootAfter ? 'write_reboot' : 'write')
        setActionError('')
        const res = await req(
          'POST',
          '/cgi-bin/sim-identity?confirm=true',
          {
            action: 'write',
            slot: frozenSlot,
            imei: frozenImei,
            confirm: true,
            auto_backup: frozenAutoBackup,
          },
          { 'X-Confirm': 'true' },
          30_000,
          '',
        )
        const wr =
          res.write_result && typeof res.write_result === 'object'
            ? (res.write_result as { ok?: boolean; verified?: boolean; error?: string })
            : null
        if (wr && (wr.ok !== true || wr.verified !== true)) {
          throw new Error(
            typeof wr.error === 'string' && wr.error ? wr.error : '写入回读校验未通过，已中止后续操作',
          )
        }
        mergeServerFragment(res)
        if (!res.pending_write) await fetchIdentity(false)
        const didAutoBackup = Boolean(res.auto_backup_created)

        if (!rebootAfter) {
          toast(
            didAutoBackup
              ? `已自动完成三分区备份并写入卡槽 ${frozenSlot} 的 NV550 配置，请重启设备生效`
              : `已写入卡槽 ${frozenSlot} 的 NV550 配置并完成逐字节回读校验，请重启设备生效`,
          )
          return
        }

        try {
          await api.reboot()
          toast(
            didAutoBackup
              ? `已自动完成三分区备份、写入卡槽 ${frozenSlot} 并发送重启命令，请等待设备重新上线`
              : `已写入卡槽 ${frozenSlot} 的 NV550 配置并发送重启命令，请等待设备重新上线`,
          )
        } catch (rebootErr) {
          const msg = rebootErr instanceof Error ? rebootErr.message : '发送重启命令失败'
          setActionError(
            `卡槽 ${frozenSlot} 的 NV550 配置已写入并完成回读校验，但发送重启命令失败：${msg}。请点击页面「重启设备使配置生效」重试。`,
          )
        }
      } catch (e) {
        setActionError(e instanceof Error ? e.message : '写入基带 NVEFS 失败')
      } finally {
        actionLockRef.current = false
        setBusyAction(null)
      }
    },
    [
      autoBackupBeforeWrite,
      backups?.has_valid_backup,
      backups?.latest?.id,
      busyAction,
      cleanTargetImei,
      currentSlotNv550Imei,
      currentSlotUbusImei,
      fetchIdentity,
      mergeServerFragment,
      pendingOtherSlot,
      showId,
      targetSlot,
      targetValidation.ok,
      writeReady,
    ],
  )

  const writeDisabledReason = useMemo(() => {
    if (!u60?.installed) return u60?.write_disabled_reason || '未检测到可执行的小体积无解锁码版 u60-imei'
    if (isLegacyLocked) return u60?.write_disabled_reason || '检测到旧版需解锁码的 u60-imei，已禁用网页直接写入'
    if (!u60.diag_router_running) return u60?.write_disabled_reason || 'diag-router 未运行，无法建立 DIAG DCI 通信'
    if (u60.sha256_ok === false) return u60?.write_disabled_reason || 'u60-imei SHA-256 校验未通过，已禁止网页写入'
    if (u60.selftest_ok === false) return u60?.write_disabled_reason || 'u60-imei selftest 自检未通过，已禁止网页写入'
    if (!writeReady) return u60?.write_disabled_reason || '网页写入条件未就绪'
    if (pendingOtherSlot && pendingWrite?.slot) {
      return `当前重启周期已写入卡槽 ${pendingWrite.slot} 且尚未重启，请先重启生效后再修改卡槽 ${targetSlot}`
    }
    if (!targetValidation.ok) return '请先在上方输入有效的 15 位 Luhn IMEI 后再写入'
    return ''
  }, [isLegacyLocked, pendingOtherSlot, pendingWrite?.slot, targetSlot, targetValidation.ok, u60, writeReady])

  if (!entryConfirmed) {
    return (
      <div className="min-w-0 w-full max-w-full py-6">
        <div
          className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-scrim/60 p-3 backdrop-blur-[2px] sm:p-4"
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="identity-warning-title"
            data-testid="identity-entry-warning"
            className="my-auto max-h-[calc(100dvh-1.5rem)] w-full max-w-lg min-w-0 overflow-y-auto rounded-panel border border-danger/35 bg-surface p-4 shadow-xl sm:p-5"
          >
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Chip tone="danger" wrap>高风险基带操作 · 进入前确认</Chip>
                <span className="label text-ink3">DUAL-SIM &amp; NVEFS</span>
              </div>
              <h2 id="identity-warning-title" className="font-display text-lg font-semibold text-ink">
                进入双卡标识与 IMEI 工作台前请确认风险
              </h2>
              <p className="break-words text-body text-ink2">
                该页面支持读取设备 <strong className="text-ink">IMEI / ICCID / IMSI</strong>、执行三分区备份以及直接写入基带{' '}
                <span className="break-all font-mono text-ink">/nvefs/nvconfig.ini</span>。在点击下方确认按钮之前，不会加载或显示页面内容。
              </p>
              <div className="space-y-1.5 rounded-ctl border border-warn/30 bg-warn/10 p-3 text-meta text-ink2">
                <p className="font-semibold text-warn">请仔细阅读以下安全与合规须知：</p>
                <ul className="list-disc space-y-1 pl-4">
                  <li>修改 IMEI 等基带标识仅限个人自用设备维修恢复及合法合规测试，切勿用于非法用途。</li>
                  <li>写入 NVEFS 可能导致蜂窝网络断连或基带异常；写入前务必先完成三分区（modemst1 / modemst2 / fsg）备份。</li>
                  <li>建议操作前先拔出 SIM 卡或开启飞行模式，并在写入后重启设备使配置生效。</li>
                </ul>
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line/10 pt-3">
                {onCancel && (
                  <Button size="md" variant="outline" wrap onClick={onCancel}>
                    取消并返回首页
                  </Button>
                )}
                <Button size="md" variant="danger" wrap autoFocus onClick={() => setEntryConfirmed(true)}>
                  我已知晓风险，确认查看
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (loading && !data) {
    return (
      <div className="min-w-0 w-full max-w-full space-y-4">
        <Skeleton className="h-8 w-56 max-w-full" />
        <Skeleton className="h-44 w-full" />
        <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2 [&>*]:min-w-0">
          <Skeleton className="h-56 w-full" />
          <Skeleton className="h-56 w-full" />
        </div>
      </div>
    )
  }

  const slot1 = data?.slots?.find((s) => s.slot === 1)
  const slot2 = data?.slots?.find((s) => s.slot === 2)
  const isBusy = busyAction !== null

  return (
    <div className="min-w-0 w-full max-w-full space-y-4">
      <header className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 max-w-full">
          <p className="label">DUAL-SIM &amp; IMEI WORKBENCH</p>
          <h1 className="font-display text-2xl font-semibold tracking-[-0.015em] text-ink">双卡与设备标识</h1>
          <p className="mt-0.5 break-words text-body text-ink2">
            读取双卡槽与 NV550 硬件标识，支持基带三分区备份、dry-run 仿真校验与免解锁码写入{' '}
            <span className="break-all font-mono">/nvefs/nvconfig.ini</span>。
          </p>
        </div>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          {hasPendingReboot && pendingWrite?.slot ? (
            <Chip tone="warn">待重启生效 · 卡槽 {pendingWrite.slot}</Chip>
          ) : writeReady ? (
            <Chip tone="ok">免解锁双卡版 · 可读写</Chip>
          ) : (
            <Chip tone="default">只读诊断模式</Chip>
          )}
          <Button size="sm" variant="subtle" onClick={() => setMasked((v) => !v)}>
            {masked ? '显示明文' : '截图脱敏'}
          </Button>
          <Button size="sm" variant="primary" loading={refreshing} disabled={isBusy} onClick={() => void fetchIdentity(true)}>
            刷新读取
          </Button>
        </div>
      </header>

      {error && (
        <InlineStatus kind="error" action={{ label: '重试', onClick: () => void fetchIdentity(true), loading: refreshing }}>
          {error}
        </InlineStatus>
      )}

      {/* Post-Write Pending Reboot Banner & One-Click Reboot */}
      {hasPendingReboot && pendingWrite?.slot && (
        <div className="min-w-0" data-testid="pending-reboot-banner">
          <InlineStatus
            kind="warn"
            action={{
              label: '重启设备使配置生效',
              onClick: () => void handleReboot(),
              loading: busyAction === 'reboot',
            }}
          >
            <div className="min-w-0 space-y-1 break-words">
              <p className="font-semibold text-ink">
                已写入卡槽 {pendingWrite.slot} 的 NV550 配置（{showId(pendingWrite.imei, 4, 4)}，
                <span className="break-all">{pendingWrite.target || nvTargetPath(pendingWrite.slot)}</span>）并完成逐字节回读校验
                {pendingWrite.synced ? '与 EFS2 刷盘' : ''}，当前基带尚未重启，重启设备后生效。
              </p>
              <p className="text-meta text-ink2">
                由于 <span className="break-all font-mono">/nvefs/nvconfig.ini</span> 写入时会截断重写文件，请先重启当前设备后再修改另一个卡槽。
                {pendingWrite.written_at ? ` · 写入时间：${formatTimestamp(pendingWrite.written_at)}` : ''}
              </p>
            </div>
          </InlineStatus>
        </div>
      )}

      {showRebootedNotice && pendingWrite?.slot && (
        <div data-testid="post-reboot-notice">
          <InlineStatus kind="ok" live={false}>
            上次写入记录（卡槽 {pendingWrite.slot} → {showId(pendingWrite.imei, 4, 4)}）已完成设备重启。请核对下方 ubus 与 NV550 DCI 读数。
          </InlineStatus>
        </div>
      )}

      {/* Graphite Readout Band — Dual IMEI & Active Slot summary */}
      <section className="band min-w-0 overflow-hidden rounded-panel border border-line/10" aria-label="双卡 IMEI 总览">
        <div className="grid min-w-0 grid-cols-1 gap-px bg-line/10 lg:grid-cols-3 [&>*]:min-w-0">
          <div className="min-w-0 bg-band p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="label">IMEI 1 · 卡槽 1</p>
              <Chip tone={imei1Check.ok ? 'ok' : 'warn'}>
                {data?.imei1 ? (imei1Check.ok ? 'Luhn 有效' : '校验异常') : '未读取'}
              </Chip>
            </div>
            <p className="tnum mt-2 break-all font-mono text-xl font-semibold tracking-wide text-ink">
              {showId(data?.imei1 ?? '', 4, 4)}
            </p>
            <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2">
              <span className="min-w-0 break-all font-mono text-caption text-ink3">[NV_SYS1] /nvm/num/550</span>
              {data?.imei1 && (
                <button
                  type="button"
                  onClick={() => void copyText('imei1', data.imei1)}
                  className="rounded-ctl border border-line/20 px-2 py-0.5 font-mono text-caption text-ink2 hover:border-accent hover:text-ink"
                >
                  {copiedKey === 'imei1' ? '已复制' : '复制'}
                </button>
              )}
            </div>
          </div>

          <div className="min-w-0 bg-band p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="label">IMEI 2 · 卡槽 2</p>
              <Chip tone={imei2Check.ok ? 'ok' : 'warn'}>
                {data?.imei2 ? (imei2Check.ok ? 'Luhn 有效' : '校验异常') : '未读取'}
              </Chip>
            </div>
            <p className="tnum mt-2 break-all font-mono text-xl font-semibold tracking-wide text-ink">
              {showId(data?.imei2 ?? '', 4, 4)}
            </p>
            <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2">
              <span className="min-w-0 break-all font-mono text-caption text-ink3">[NV_EFS0] /nvm/context1/550</span>
              {data?.imei2 && (
                <button
                  type="button"
                  onClick={() => void copyText('imei2', data.imei2)}
                  className="rounded-ctl border border-line/20 px-2 py-0.5 font-mono text-caption text-ink2 hover:border-accent hover:text-ink"
                >
                  {copiedKey === 'imei2' ? '已复制' : '复制'}
                </button>
              )}
            </div>
          </div>

          <div className="min-w-0 bg-band p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="label">当前活跃卡槽</p>
              <Chip tone={data?.support_dual_sim ? 'nr' : 'default'}>
                {data?.support_dual_sim ? '硬件支持双卡' : '单卡模式'}
              </Chip>
            </div>
            <p className="mt-2 font-display text-xl font-semibold text-ink">
              {data?.active_slot ? `卡槽 ${data.active_slot}` : '未知'}
            </p>
            <div className="mt-3 min-w-0 space-y-1 font-mono text-caption text-ink2">
              <p className="break-all">在用 IMEI：{showId(data?.active_imei ?? '', 4, 4)}</p>
              <p className="break-words text-ink3">
                原始索引：{data?.active_slot_raw ? data.active_slot_raw : '—'} · IMEISV：{data?.imei_sv || '—'}
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Dual SIM slot cards */}
      <div className="grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2 [&>*]:min-w-0">
        {[slot1, slot2].map((slot, idx) => {
          const slotNum = slot?.slot ?? (idx === 0 ? 1 : 2)
          const simState = formatSimState(slot?.state ?? '')
          const spnDecoded = decodeUtf16BeHex(slot?.spn_hex ?? '')
          const plmn = slot?.mcc || slot?.mnc ? `${slot?.mcc || '—'} / ${slot?.mnc || '—'}` : '—'
          return (
            <Card
              key={slotNum}
              title={`卡槽 ${slotNum}${slotNum === 1 ? '（主卡槽）' : '（副卡槽）'}`}
              action={
                <div className="flex flex-wrap items-center gap-1.5">
                  {slot?.active && <Chip tone="accent">当前活跃</Chip>}
                  <Chip tone={simState.present ? 'ok' : 'default'}>
                    {simState.present ? '在位' : '未插卡'}
                  </Chip>
                </div>
              }
            >
              <div className="min-w-0 space-y-1.5">
                <Row label="SIM 状态" value={simState.label} mono wrap />
                <Row label="配置激活状态" value={slot?.provisioned ? '已激活 (provision=1)' : '未激活 (provision=0)'} wrap />
                <Row
                  label="运营商 / SPN"
                  value={
                    [slot?.operator, spnDecoded].filter(Boolean).join(' · ') ||
                    (slot?.active ? data?.network?.provider || '—' : '—')
                  }
                  wrap
                />
                <Row label="MCC / MNC" value={plmn} mono />
                <Row label="ICCID" value={showId(slot?.iccid ?? '', 6, 4)} mono wrap />
                <Row label="IMSI" value={showId(slot?.imsi ?? '', 5, 4)} mono wrap />
                {slot?.msisdn && <Row label="本机号码" value={showId(slot.msisdn, 4, 4)} mono wrap />}
                <Row
                  label="PIN 状态与余次"
                  value={`${formatPinStatus(slot?.pin_status ?? '')}${
                    slot?.pin_retries ? ` · PIN ${slot.pin_retries} / PUK ${slot.puk_retries || '0'}` : ''
                  }`}
                  wrap
                />
              </div>
            </Card>
          )
        })}
      </div>

      {/* Hardware & Firmware Identity */}
      <Card title="硬件与基带固件信息">
        <div className="grid min-w-0 grid-cols-1 gap-x-8 gap-y-1.5 lg:grid-cols-2 [&>*]:min-w-0">
          <Row
            label="设备型号"
            value={[data?.device.manufacturer, data?.device.market_name, data?.device.model].filter(Boolean).join(' · ') || '—'}
            wrap
          />
          <Row label="硬件版本" value={data?.device.hardware_version || '—'} mono wrap />
          <Row label="内部固件版本" value={data?.device.inner_version || '—'} mono wrap />
          <Row label="集成版本" value={data?.device.integrate_version || '—'} mono wrap />
          <Row label="编译时间" value={data?.device.build_date || '—'} mono wrap />
          <Row label="Modem MSN" value={showId(data?.device.modem_msn ?? '', 4, 4)} mono wrap />
          <Row label="WLAN MAC" value={showId(data?.device.wlan_mac ?? '', 5, 5)} mono wrap />
          <Row label="基带主状态" value={data?.modem_main_state || '—'} mono wrap />
        </div>
      </Card>

      {/* u60-imei Runtime Health & Dual-SIM NV550 DCI Comparison */}
      <Card
        title="u60-imei 运行时健康与双卡 NV550 对照"
        action={
          <Chip tone={writeReady ? 'ok' : u60?.installed ? 'warn' : 'default'}>
            {writeReady ? '直写就绪' : u60?.installed ? '状态受限' : '未安装'}
          </Chip>
        }
      >
        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap items-center gap-1.5" data-testid="u60-imei-badges">
            <Chip tone={u60?.installed && !isLegacyLocked && !isCustomEdition ? 'ok' : 'warn'}>
              {u60?.installed
                ? isLegacyLocked
                  ? '旧版 · 需解锁码'
                  : isCustomEdition
                    ? '自定义构建'
                    : '无解锁码双卡版'
                : 'u60-imei 未安装'}
            </Chip>
            {u60?.installed && (
              <Chip tone={u60.sha256_ok ? 'ok' : 'warn'}>
                {u60.sha256_ok ? 'SHA-256 校验通过' : 'SHA-256 校验异常'}
              </Chip>
            )}
            {u60?.installed && u60.selftest_ok !== undefined && (
              <Chip tone={u60.selftest_ok ? 'ok' : 'warn'}>
                {u60.selftest_ok ? `selftest ${u60.selftest_cases || 11}/11 通过` : 'selftest 未通过'}
              </Chip>
            )}
            <Chip tone={u60?.diag_router_running ? 'ok' : u60?.installed ? 'danger' : 'default'}>
              {u60?.diag_router_running ? 'diag-router 运行中' : 'diag-router 未运行'}
            </Chip>
            {u60?.installed && (
              <Chip tone={u60.dual_sim_nv ? 'ok' : 'default'}>
                {u60.dual_sim_nv ? '双卡 NV550 支持' : '单卡模式'}
              </Chip>
            )}
            <Chip tone={writeReady ? 'accent' : 'default'}>
              {writeReady ? '网页端写入已启用' : '网页端写入已禁用'}
            </Chip>
          </div>

          {u60 && !u60.installed && (
            <InlineStatus kind="warn" live={false}>
              当前设备未检测到可执行的 /data/ufi-tools/imei/u60-imei（请先安装无解锁码双卡版）。下方仍支持离线 Luhn/BCD 预览与 CLI 命令生成。
            </InlineStatus>
          )}
          {isLegacyLocked && (
            <InlineStatus kind="warn" live={false}>
              检测到旧版需解锁码的 u60-imei，为保证安全已禁止网页端直接写入，请更新至无解锁码双卡版。
            </InlineStatus>
          )}
          {u60?.write_disabled_reason && u60.installed && !writeReady && (
            <InlineStatus kind="warn" live={false}>
              写入保护提示：{u60.write_disabled_reason}
            </InlineStatus>
          )}
          {u60?.read_error && (
            <InlineStatus kind="warn" live={false}>
              DCI 只读提示：{u60.read_error}
            </InlineStatus>
          )}

          {/* Dual-SIM ubus vs NV550 DCI Readout Band */}
          <div className="band min-w-0 overflow-hidden rounded-panel border border-line/10" aria-label="双卡 NV550 实时直读对照">
            <div className="grid min-w-0 grid-cols-1 gap-px bg-line/10 lg:grid-cols-2 [&>*]:min-w-0">
              <div className="min-w-0 bg-band p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="label min-w-0 break-words">卡槽 1 NV550 · DCI 直读 (/nvm/num/550)</p>
                  <Chip tone={u60?.nv550_imei ? (u60.nv550_match_imei1 ? 'ok' : 'warn') : 'default'}>
                    {u60?.nv550_imei ? (u60.nv550_match_imei1 ? '与 IMEI 1 一致' : '与 IMEI 1 不一致') : '未读取'}
                  </Chip>
                </div>
                <p
                  data-testid="u60-nv550-imei"
                  className="tnum mt-2 break-all font-mono text-base font-semibold tracking-wide text-ink"
                >
                  DCI 直读：{u60?.nv550_imei ? showId(u60.nv550_imei, 4, 4) : '—'}
                </p>
                <div className="mt-2.5 flex min-w-0 flex-wrap items-center gap-2">
                  <span className="min-w-0 break-all font-mono text-caption text-ink3">ubus IMEI 1：{showId(data?.imei1 ?? '', 4, 4)}</span>
                  {u60?.nv550_imei && (
                    <button
                      type="button"
                      onClick={() => void copyText('nv550_imei', u60.nv550_imei)}
                      className="rounded-ctl border border-line/20 px-2 py-0.5 font-mono text-caption text-ink2 hover:border-accent hover:text-ink"
                    >
                      {copiedKey === 'nv550_imei' ? '已复制' : '复制'}
                    </button>
                  )}
                </div>
              </div>

              <div className="min-w-0 bg-band p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="label min-w-0 break-words">卡槽 2 NV550 · DCI 直读 (/nvm/context1/550)</p>
                  <Chip tone={u60?.nv550_imei2 ? (u60.nv550_match_imei2 ? 'ok' : 'warn') : 'default'}>
                    {u60?.nv550_imei2 ? (u60.nv550_match_imei2 ? '与 IMEI 2 一致' : '与 IMEI 2 不一致') : '未读取'}
                  </Chip>
                </div>
                <p
                  data-testid="u60-nv550-imei2"
                  className="tnum mt-2 break-all font-mono text-base font-semibold tracking-wide text-ink"
                >
                  DCI 直读：{u60?.nv550_imei2 ? showId(u60.nv550_imei2, 4, 4) : '—'}
                </p>
                <div className="mt-2.5 flex min-w-0 flex-wrap items-center gap-2">
                  <span className="min-w-0 break-all font-mono text-caption text-ink3">ubus IMEI 2：{showId(data?.imei2 ?? '', 4, 4)}</span>
                  {u60?.nv550_imei2 && (
                    <button
                      type="button"
                      onClick={() => void copyText('nv550_imei2', u60.nv550_imei2 ?? '')}
                      className="rounded-ctl border border-line/20 px-2 py-0.5 font-mono text-caption text-ink2 hover:border-accent hover:text-ink"
                    >
                      {copiedKey === 'nv550_imei2' ? '已复制' : '复制'}
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>

          {u60?.sha256 && (
            <Row label="u60-imei 路径与 SHA-256" value={`${u60.binary_path || '—'} · ${u60.sha256.slice(0, 12)}…`} mono wrap />
          )}
        </div>
      </Card>

      {/* Partition Backup Panel (modemst1, modemst2, fsg) */}
      <Card
        title="关键基带分区备份（modemst1 / modemst2 / fsg）"
        action={
          <Chip tone={backups?.has_valid_backup ? 'ok' : 'warn'}>
            {backups?.has_valid_backup ? `已有 ${backups.count} 份备份` : '尚未备份'}
          </Chip>
        }
      >
        <div className="min-w-0 space-y-3" data-testid="backup-panel">
          {!backups?.has_valid_backup && (
            <InlineStatus kind="warn" live={false}>
              尚未检测到有效三分区备份（modemst1 / modemst2 / fsg）。修改基带 NV 前请务必先备份；若开启下方自动备份开关，写入前也会自动执行一次备份。
            </InlineStatus>
          )}

          <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
            <p className="min-w-0 flex-1 basis-52 break-words text-meta text-ink2">
              备份保存至路由器闪存 <span className="break-all font-mono text-ink">{backups?.dir || '/data/ufi-tools/imei/backups'}</span>
              ，附带 SHA-256 校验文件（自动保留最新 {backups?.max_keep ?? 5} 份）。
            </p>
            <Button
              size="sm"
              variant="outline"
              wrap
              loading={busyAction === 'backup'}
              disabled={isBusy}
              onClick={() => void handleBackup()}
            >
              一键备份三分区
            </Button>
          </div>

          {backups?.latest && (
            <div className="min-w-0 space-y-1.5 rounded-panel border border-line/10 bg-surface2/50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="label">最近一次备份记录</span>
                <Chip tone={backups.latest.sha256_ok ? 'ok' : 'danger'}>
                  {backups.latest.sha256_ok ? 'SHA-256 校验完整' : 'SHA-256 校验失败'}
                </Chip>
              </div>
              <Row label="备份批次 / 时间" value={`${backups.latest.id} · ${formatTimestamp(backups.latest.created_at)}`} mono wrap />
              <Row label="总大小" value={formatBytes(backups.latest.total_bytes)} mono />
              {backups.latest.files && backups.latest.files.length > 0 && (
                <div className="min-w-0 pt-1">
                  <p className="label mb-1">包含分区镜像</p>
                  <div className="flex min-w-0 flex-wrap gap-1.5">
                    {backups.latest.files.map((f) => (
                      <Chip key={f.name} tone={f.sha256 ? 'ok' : 'default'} wrap>
                        {f.name}
                        {f.size !== undefined ? ` (${formatBytes(f.size)})` : ''}
                      </Chip>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </Card>

      {/* Web IMEI Simulation & Direct Write Workbench */}
      <Card
        title="IMEI 仿真与基带写入工作台"
        action={
          <Chip tone={writeReady ? 'accent' : 'default'} wrap>
            {writeReady ? '支持服务端仿真与直接写入' : '仅本地计算 / 只读'}
          </Chip>
        }
      >
        <div className="min-w-0 max-w-full space-y-4" data-testid="imei-workbench">
          {actionError && (
            <InlineStatus kind="error">{actionError}</InlineStatus>
          )}

          {pendingOtherSlot && pendingWrite?.slot && (
            <div className="min-w-0" data-testid="cross-slot-warning">
              <InlineStatus
                kind="warn"
                action={{
                  label: '重启设备使配置生效',
                  onClick: () => void handleReboot(),
                  loading: busyAction === 'reboot',
                }}
              >
                <span className="break-words">
                  当前启动周期已写入卡槽 {pendingWrite.slot} 的 <span className="break-all font-mono">/nvefs/nvconfig.ini</span> 且尚未重启。EFS2 截断写入会覆盖之前的暂存配置，请先重启设备后再修改卡槽 {targetSlot}。
                </span>
              </InlineStatus>
            </div>
          )}

          {pendingSameSlot && (
            <InlineStatus kind="info" live={false}>
              当前启动周期已对卡槽 {targetSlot} 写入过暂存配置；若继续写入卡槽 {targetSlot}，将覆盖该卡槽的待生效配置。
            </InlineStatus>
          )}

          {/* Slot & IMEI Input */}
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-3 [&>*]:min-w-0">
            <div className="min-w-0">
              <Field label="目标卡槽">
                <Select
                  aria-label="目标卡槽"
                  value={String(targetSlot)}
                  disabled={isBusy}
                  onChange={(e) => {
                    const nextSlot: 1 | 2 = e.target.value === '2' ? 2 : 1
                    setTargetSlot(nextSlot)
                    setActionError('')
                  }}
                >
                  <option value="1">卡槽 1 → [NV_SYS1] /nvm/num/550</option>
                  <option value="2">卡槽 2 → [NV_EFS0] /nvm/context1/550</option>
                </Select>
              </Field>
            </div>
            <div className="min-w-0 sm:col-span-2">
              <Field
                label="目标 15 位 IMEI"
                hint={targetValidation.empty || targetValidation.ok ? targetValidation.text : undefined}
                error={!targetValidation.empty && !targetValidation.ok ? targetValidation.text : undefined}
              >
                <Input
                  aria-label="目标 15 位 IMEI"
                  inputMode="numeric"
                  value={targetImei}
                  disabled={isBusy}
                  onChange={(e) => {
                    setTargetImei(e.target.value)
                    setActionError('')
                  }}
                  maxLength={15}
                  placeholder="输入 15 位数字（或输入前 14 位一键补全校验位）"
                  className="font-mono tracking-wider"
                />
              </Field>
            </div>
          </div>

          {/* Current selected slot comparison */}
          <div className="min-w-0 rounded-panel border border-line/10 bg-surface2/50 p-3" data-testid="selected-slot-readout">
            <p className="label mb-1.5">当前选中卡槽实时读数（卡槽 {targetSlot}）</p>
            <div className="grid min-w-0 grid-cols-1 gap-x-6 gap-y-1 sm:grid-cols-3 [&>*]:min-w-0">
              <Row label="NV 目标路径" value={nvTargetPath(targetSlot)} mono wrap />
              <Row label={`ubus IMEI ${targetSlot}`} value={showId(currentSlotUbusImei, 4, 4)} mono wrap />
              <Row label="NV550 DCI" value={showId(currentSlotNv550Imei, 4, 4)} mono wrap />
            </div>
          </div>

          {/* Helper buttons */}
          <div className="flex min-w-0 max-w-full flex-wrap gap-2">
            <Button
              size="sm"
              variant="subtle"
              wrap
              disabled={!data?.imei1 || isBusy}
              onClick={() => {
                if (!data?.imei1) return
                setTargetSlot(1)
                setTargetImei(data.imei1)
                setActionError('')
              }}
            >
              填入当前卡槽 1
            </Button>
            <Button
              size="sm"
              variant="subtle"
              wrap
              disabled={!data?.imei2 || isBusy}
              onClick={() => {
                if (!data?.imei2) return
                setTargetSlot(2)
                setTargetImei(data.imei2)
                setActionError('')
              }}
            >
              填入当前卡槽 2
            </Button>
            <Button
              size="sm"
              variant="subtle"
              wrap
              disabled={isBusy}
              onClick={() => {
                setTargetImei(generateRandomTestImei())
                setActionError('')
              }}
            >
              随机生成合规测试 IMEI (Luhn)
            </Button>
            {completedImei && !targetValidation.ok && (
              <Button
                size="sm"
                variant="outline"
                wrap
                disabled={isBusy}
                onClick={() => {
                  setTargetImei(completedImei)
                  setActionError('')
                }}
              >
                补全末位校验位 ({targetValidation.expectedDigit})
              </Button>
            )}
            {targetImei && (
              <Button
                size="sm"
                variant="ghost"
                disabled={isBusy}
                onClick={() => {
                  setTargetImei('')
                  setActionError('')
                }}
              >
                清空
              </Button>
            )}
          </div>

          {/* Local real-time BCD & nvconfig.ini preview */}
          {localPreview && (
            <div className="min-w-0 space-y-2 rounded-panel border border-line/10 bg-surface2/60 p-3" data-testid="local-bcd-preview">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="label">本地实时 NV550 编码预览</span>
                <Chip tone="ok">Luhn &amp; BCD 回解一致</Chip>
              </div>
              <Row label="目标 NV 路径" value={localPreview.targetNvPath} mono wrap />
              <Row label="9 字节 Packed BCD" value={localPreview.bytes9Hex} mono wrap />
              <Row label="nvconfig par 参数" value={localPreview.parHex} mono wrap />
              <Row label="反解回显校验" value={localPreview.decodedImei} mono wrap />
              <div className="min-w-0">
                <p className="label mb-1">/nvefs/nvconfig.ini 预览（未写入）</p>
                <pre className="w-full min-w-0 max-w-full overflow-x-auto whitespace-pre-wrap break-all rounded-ctl border border-line/10 bg-surface p-2.5 font-mono text-caption text-ink">
                  {localPreview.iniPreview}
                </pre>
              </div>
            </div>
          )}

          {/* Auto-backup toggle & Action buttons */}
          <div className="min-w-0 space-y-3 rounded-panel border border-line/10 bg-surface2/40 p-3">
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 flex-1 basis-52">
                <p id="auto-backup-label" className="break-words text-body font-medium text-ink">
                  写入前自动检查/备份三分区（modemst1 / modemst2 / fsg）
                </p>
                <p className="break-words text-meta text-ink3">
                  {backups?.has_valid_backup
                    ? '当前已有有效备份；开启后仅在无有效备份时自动创建备份。'
                    : '当前尚无备份；建议保持开启，写入前自动备份后再写 NVEFS。'}
                </p>
              </div>
              <Toggle
                checked={autoBackupBeforeWrite}
                onChange={setAutoBackupBeforeWrite}
                disabled={isBusy}
                labelledBy="auto-backup-label"
              />
            </div>

            <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 border-t border-line/8 pt-3">
              <Button
                size="md"
                variant="outline"
                wrap
                loading={busyAction === 'simulate'}
                disabled={!targetValidation.ok || !simulateReady || isBusy}
                onClick={() => void handleSimulate()}
              >
                服务端仿真 (simulate)
              </Button>
              <Button
                size="md"
                variant="outline"
                wrap
                loading={busyAction === 'write'}
                disabled={!writeReady || !targetValidation.ok || pendingOtherSlot || isBusy}
                onClick={() => void handleWrite(false)}
              >
                写入基带 NVEFS
              </Button>
              <Button
                size="md"
                variant="danger"
                wrap
                loading={busyAction === 'write_reboot'}
                disabled={!writeReady || !targetValidation.ok || pendingOtherSlot || isBusy}
                onClick={() => void handleWrite(true)}
              >
                应用并重启
              </Button>
            </div>

            {writeDisabledReason && (
              <p className="break-words text-meta text-ink2" data-testid="write-disabled-reason">
                {writeDisabledReason}
              </p>
            )}
          </div>

          {/* Server dry-run simulation output */}
          {activeSimulation && (
            <div className="min-w-0 space-y-2 rounded-panel border border-ok/30 bg-ok/5 p-3" data-testid="server-simulation-result">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="label text-ok">服务端 DRY-RUN 仿真结果（未写入基带）</span>
                <Chip tone="ok">卡槽 {activeSimulation.slot} · 校验通过</Chip>
              </div>
              <Row label="目标 NV 路径" value={activeSimulation.target} mono wrap />
              <Row label="校验 IMEI" value={showId(activeSimulation.imei, 4, 4)} mono wrap />
              <Row label="par 字节向量" value={activeSimulation.par} mono wrap />
              {activeSimulation.ini_preview && (
                <pre className="w-full min-w-0 max-w-full overflow-x-auto whitespace-pre-wrap break-all rounded-ctl border border-line/10 bg-surface p-2.5 font-mono text-caption text-ink">
                  {activeSimulation.ini_preview}
                </pre>
              )}
            </div>
          )}

          {/* Collapsible offline SSH CLI reference for power users */}
          <details className="min-w-0 w-full max-w-full overflow-hidden rounded-panel border border-line/10 bg-surface2/30 p-3">
            <summary className="cursor-pointer select-none break-words font-mono text-caption font-semibold uppercase tracking-wider text-ink2 hover:text-ink">
              离线 SSH CLI 命令参考（免解锁码双卡版 · 应急 / 高级用户）
            </summary>
            <div className="mt-3 min-w-0 max-w-full space-y-2.5">
              <div className="min-w-0">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <p className="label min-w-0 break-words">1. 只读自检与双卡读取</p>
                  <button
                    type="button"
                    onClick={() => void copyText('cmd_verify', cliCommands.verify)}
                    className="rounded-ctl border border-line/15 bg-surface px-2 py-0.5 font-mono text-caption text-ink2 hover:border-accent hover:text-ink"
                  >
                    {copiedKey === 'cmd_verify' ? '已复制' : '复制'}
                  </button>
                </div>
                <pre className="w-full min-w-0 max-w-full overflow-x-auto whitespace-pre-wrap break-all rounded-ctl border border-line/10 bg-surface p-2.5 font-mono text-caption text-ink">
                  {cliCommands.verify}
                </pre>
              </div>
              <div className="min-w-0">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <p className="label min-w-0 break-words">2. 服务端仿真 (simulate)</p>
                  <button
                    type="button"
                    onClick={() => void copyText('cmd_simulate', cliCommands.simulate)}
                    className="rounded-ctl border border-line/15 bg-surface px-2 py-0.5 font-mono text-caption text-ink2 hover:border-accent hover:text-ink"
                  >
                    {copiedKey === 'cmd_simulate' ? '已复制' : '复制'}
                  </button>
                </div>
                <pre className="w-full min-w-0 max-w-full overflow-x-auto whitespace-pre-wrap break-all rounded-ctl border border-line/10 bg-surface p-2.5 font-mono text-caption text-ink">
                  {cliCommands.simulate}
                </pre>
              </div>
              <div className="min-w-0">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <p className="label min-w-0 break-words">3. 三分区手动备份 (modemst1 / modemst2 / fsg)</p>
                  <button
                    type="button"
                    onClick={() => void copyText('cmd_backup', cliCommands.backup)}
                    className="rounded-ctl border border-line/15 bg-surface px-2 py-0.5 font-mono text-caption text-ink2 hover:border-accent hover:text-ink"
                  >
                    {copiedKey === 'cmd_backup' ? '已复制' : '复制'}
                  </button>
                </div>
                <pre className="w-full min-w-0 max-w-full overflow-x-auto whitespace-pre-wrap break-all rounded-ctl border border-line/10 bg-surface p-2.5 font-mono text-caption text-ink">
                  {cliCommands.backup}
                </pre>
              </div>
              <div className="min-w-0">
                <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
                  <p className="label min-w-0 break-words">4. 手动写入命令（免解锁码 · 操作前请先备份）</p>
                  <button
                    type="button"
                    onClick={() => void copyText('cmd_write', cliCommands.write)}
                    className="rounded-ctl border border-line/15 bg-surface px-2 py-0.5 font-mono text-caption text-ink2 hover:border-accent hover:text-ink"
                  >
                    {copiedKey === 'cmd_write' ? '已复制' : '复制'}
                  </button>
                </div>
                <pre className="w-full min-w-0 max-w-full overflow-x-auto whitespace-pre-wrap break-all rounded-ctl border border-line/10 bg-surface p-2.5 font-mono text-caption text-ink">
                  {cliCommands.write}
                </pre>
              </div>
            </div>
          </details>
        </div>
      </Card>
    </div>
  )
}
