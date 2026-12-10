import { useCallback, useEffect, useMemo, useState } from 'react'
import { req } from '../../data/client'
import { Button, Field, Input, Select } from '../../ui/controls'
import { Card, Chip, InlineStatus, Row, Skeleton } from '../../ui/primitives'
import {
  buildNv550Preview,
  decodeUtf16BeHex,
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

interface SimIdentityPayload {
  read_only: boolean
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
}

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

export default function SimIdentityPage() {
  const [data, setData] = useState<SimIdentityPayload | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [masked, setMasked] = useState(false)
  const [copiedKey, setCopiedKey] = useState('')

  const [calcSlot, setCalcSlot] = useState<1 | 2>(1)
  const [calcImei, setCalcImei] = useState('')

  const fetchIdentity = useCallback(async (isManual = false) => {
    if (isManual) setRefreshing(true)
    setError('')
    try {
      const res = await req('GET', '/cgi-bin/sim-identity', undefined, undefined, 10_000, '')
      setData(res as unknown as SimIdentityPayload)
    } catch (e) {
      setError(e instanceof Error ? e.message : '读取双卡与设备标识失败')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [])

  useEffect(() => {
    void fetchIdentity(false)
  }, [fetchIdentity])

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

  const imei1Check = useMemo(() => validateImeiLocal(data?.imei1 ?? ''), [data?.imei1])
  const imei2Check = useMemo(() => validateImeiLocal(data?.imei2 ?? ''), [data?.imei2])
  const calcValidation = useMemo(() => validateImeiLocal(calcImei), [calcImei])
  const calcPreview = useMemo(() => buildNv550Preview(calcImei, calcSlot), [calcImei, calcSlot])

  if (loading && !data) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-8 w-56" />
        <Skeleton className="h-44" />
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <Skeleton className="h-56" />
          <Skeleton className="h-56" />
        </div>
      </div>
    )
  }

  const slot1 = data?.slots?.find((s) => s.slot === 1)
  const slot2 = data?.slots?.find((s) => s.slot === 2)

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="label">DUAL-SIM &amp; HARDWARE IDENTITY · READ-ONLY</p>
          <h1 className="font-display text-2xl font-semibold tracking-[-0.015em] text-ink">双卡与设备标识</h1>
          <p className="mt-0.5 text-body text-ink2">
            仅通过原厂只读接口读取双卡槽与硬件标识，不修改基带配置或飞行模式。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Chip tone="ok">纯只读 · 零写入</Chip>
          <Button size="sm" variant="subtle" onClick={() => setMasked((v) => !v)}>
            {masked ? '显示明文' : '截图脱敏'}
          </Button>
          <Button size="sm" variant="primary" loading={refreshing} onClick={() => void fetchIdentity(true)}>
            刷新读取
          </Button>
        </div>
      </header>

      {error && (
        <InlineStatus kind="error" action={{ label: '重试', onClick: () => void fetchIdentity(true) }}>
          {error}
        </InlineStatus>
      )}

      {/* Graphite Readout Band — Dual IMEI & Active Slot summary */}
      <section className="band overflow-hidden rounded-panel border border-line/10" aria-label="双卡 IMEI 总览">
        <div className="grid grid-cols-1 gap-px bg-line/10 lg:grid-cols-3">
          <div className="bg-band p-4">
            <div className="flex items-center justify-between gap-2">
              <p className="label">IMEI 1 · 卡槽 1</p>
              <Chip tone={imei1Check.ok ? 'ok' : 'warn'}>
                {data?.imei1 ? (imei1Check.ok ? 'Luhn 有效' : '校验异常') : '未读取'}
              </Chip>
            </div>
            <p className="tnum mt-2 break-all font-mono text-xl font-semibold tracking-wide text-ink">
              {showId(data?.imei1 ?? '', 4, 4)}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="font-mono text-caption text-ink3">原厂 NV 上下文 ctx=0</span>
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

          <div className="bg-band p-4">
            <div className="flex items-center justify-between gap-2">
              <p className="label">IMEI 2 · 卡槽 2</p>
              <Chip tone={imei2Check.ok ? 'ok' : 'warn'}>
                {data?.imei2 ? (imei2Check.ok ? 'Luhn 有效' : '校验异常') : '未读取'}
              </Chip>
            </div>
            <p className="tnum mt-2 break-all font-mono text-xl font-semibold tracking-wide text-ink">
              {showId(data?.imei2 ?? '', 4, 4)}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <span className="font-mono text-caption text-ink3">原厂 NV 上下文 ctx=1</span>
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

          <div className="bg-band p-4">
            <div className="flex items-center justify-between gap-2">
              <p className="label">当前活跃卡槽</p>
              <Chip tone={data?.support_dual_sim ? 'nr' : 'default'}>
                {data?.support_dual_sim ? '硬件支持双卡' : '单卡模式'}
              </Chip>
            </div>
            <p className="mt-2 font-display text-xl font-semibold text-ink">
              {data?.active_slot ? `卡槽 ${data.active_slot}` : '未知'}
            </p>
            <div className="mt-3 space-y-1 font-mono text-caption text-ink2">
              <p className="truncate">在用 IMEI：{showId(data?.active_imei ?? '', 4, 4)}</p>
              <p className="text-ink3">
                原始索引：{data?.active_slot_raw !== '' ? data?.active_slot_raw : '—'} · IMEISV：{data?.imei_sv || '—'}
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Dual SIM slot cards */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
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
                <div className="flex items-center gap-1.5">
                  {slot?.active && <Chip tone="accent">当前活跃</Chip>}
                  <Chip tone={simState.present ? 'ok' : 'default'}>
                    {simState.present ? '在位' : '未插卡'}
                  </Chip>
                </div>
              }
            >
              <div className="space-y-1.5">
                <Row label="SIM 状态" value={simState.label} mono />
                <Row label="配置激活状态" value={slot?.provisioned ? '已激活 (provision=1)' : '未激活 (provision=0)'} />
                <Row
                  label="运营商 / SPN"
                  value={
                    [slot?.operator, spnDecoded].filter(Boolean).join(' · ') ||
                    (slot?.active ? data?.network?.provider || '—' : '—')
                  }
                />
                <Row label="MCC / MNC" value={plmn} mono />
                <Row label="ICCID" value={showId(slot?.iccid ?? '', 6, 4)} mono wrap />
                <Row label="IMSI" value={showId(slot?.imsi ?? '', 5, 4)} mono wrap />
                {slot?.msisdn && <Row label="本机号码" value={showId(slot.msisdn, 4, 4)} mono />}
                <Row
                  label="PIN 状态与余次"
                  value={`${formatPinStatus(slot?.pin_status ?? '')}${
                    slot?.pin_retries ? ` · PIN ${slot.pin_retries} / PUK ${slot.puk_retries || '0'}` : ''
                  }`}
                />
              </div>
            </Card>
          )
        })}
      </div>

      {/* Hardware & Firmware Identity */}
      <Card title="硬件与基带固件信息">
        <div className="grid grid-cols-1 gap-x-8 gap-y-1.5 lg:grid-cols-2">
          <Row
            label="设备型号"
            value={[data?.device.manufacturer, data?.device.market_name, data?.device.model].filter(Boolean).join(' · ') || '—'}
          />
          <Row label="硬件版本" value={data?.device.hardware_version || '—'} mono />
          <Row label="内部固件版本" value={data?.device.inner_version || '—'} mono wrap />
          <Row label="集成版本" value={data?.device.integrate_version || '—'} mono wrap />
          <Row label="编译时间" value={data?.device.build_date || '—'} mono />
          <Row label="Modem MSN" value={showId(data?.device.modem_msn ?? '', 4, 4)} mono />
          <Row label="WLAN MAC" value={showId(data?.device.wlan_mac ?? '', 5, 5)} mono />
          <Row label="基带主状态" value={data?.modem_main_state || '—'} mono />
        </div>
      </Card>

      {/* Pure local offline Luhn + Qualcomm NV550 BCD research calculator */}
      <Card
        title="离线 Luhn 校验与 NV550 BCD 编码预览"
        action={<Chip tone="default">纯本地离线计算</Chip>}
      >
        <div className="space-y-3">
          <p className="text-meta text-ink2">
            仅在浏览器本地执行标准 Luhn 校验位与高通 9 字节 NV550 BCD 字节序换算（参考社区版格式，方便自行研究验证），
            <span className="font-semibold text-ink">不会向路由器或基带发送任何写指令</span>。
          </p>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <Field label="对照卡槽路径">
              <Select value={String(calcSlot)} onChange={(e) => setCalcSlot(e.target.value === '2' ? 2 : 1)}>
                <option value="1">卡槽 1 → /nvm/num/550 ([NV_SYS1])</option>
                <option value="2">卡槽 2 → /nvm/context1/550 ([NV_EFS0])</option>
              </Select>
            </Field>
            <div className="sm:col-span-2">
              <Field label="15 位测试 IMEI" hint={calcValidation.text}>
                <Input
                  value={calcImei}
                  onChange={(e) => setCalcImei(e.target.value)}
                  maxLength={15}
                  placeholder="输入任意 15 位数字进行离线换算"
                  className="font-mono tracking-wider"
                />
              </Field>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {data?.imei1 && (
              <Button size="sm" variant="subtle" onClick={() => { setCalcSlot(1); setCalcImei(data.imei1) }}>
                填入当前 IMEI 1
              </Button>
            )}
            {data?.imei2 && (
              <Button size="sm" variant="subtle" onClick={() => { setCalcSlot(2); setCalcImei(data.imei2) }}>
                填入当前 IMEI 2
              </Button>
            )}
            {calcValidation.suggested && !calcValidation.ok && (
              <Button size="sm" variant="outline" onClick={() => setCalcImei(calcValidation.suggested!)}>
                补全校验位 ({calcValidation.expectedDigit})
              </Button>
            )}
            {calcImei && (
              <Button size="sm" variant="ghost" onClick={() => setCalcImei('')}>
                清空
              </Button>
            )}
          </div>

          {calcPreview && (
            <div className="space-y-2 rounded-panel border border-line/10 bg-surface2/60 p-3">
              <Row label="目标 NV 路径" value={calcPreview.targetNvPath} mono />
              <Row label="9 字节 Packed BCD" value={calcPreview.bytes9Hex} mono wrap />
              <Row label="反解回显校验" value={`${calcPreview.decodedImei} (${calcPreview.decodedImei === calcImei.trim() ? '一致' : '不一致'})`} mono />
              <div>
                <p className="label mb-1">NVCONFIG.INI 编码对照预览（未写入）</p>
                <pre className="overflow-x-auto rounded-ctl border border-line/10 bg-surface p-2.5 font-mono text-caption text-ink">
                  {calcPreview.iniPreview}
                </pre>
              </div>
            </div>
          )}
        </div>
      </Card>
    </div>
  )
}
