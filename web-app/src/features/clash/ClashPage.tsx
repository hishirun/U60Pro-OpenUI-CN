import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { req } from '../../data/client'
import { Button, Field, Input, Toggle } from '../../ui/controls'
import { Card, Chip, Empty, InlineStatus, Spinner } from '../../ui/primitives'
import './ClashPage.css'

interface ProfileSummary {
  nodes?: number
  groups?: number
  rules?: number
}

interface ClashProfile {
  id: string
  name: string
  url: string
  template: string
  auto_update: boolean
  update_interval_hours: number
  updated_at: number
  last_error?: string
  summary?: ProfileSummary
  active?: boolean
}

interface ClashTemplate {
  id: string
  name: string
  badge?: string
  description?: string
  tags?: string[]
  source_ref?: string
  yaml_file?: string
}

interface ProfilesResponse {
  active_id?: string
  transparent?: boolean
  profiles?: ClashProfile[]
  templates?: ClashTemplate[]
  profile?: ClashProfile | null
}

const INTERVAL_OPTIONS = [
  { hours: 6, label: '每 6 小时' },
  { hours: 12, label: '每 12 小时' },
  { hours: 24, label: '每天' },
  { hours: 72, label: '每 3 天' },
  { hours: 168, label: '每周' },
] as const

const FALLBACK_TEMPLATES: ClashTemplate[] = [
  {
    id: 'raw',
    name: '原样保留订阅',
    badge: '原样',
    description: '保留订阅自带的节点、策略组与分流规则，不进行模板转换。',
    tags: ['原样'],
    source_ref: '',
  },
]

function formatInterval(hours: number): string {
  const found = INTERVAL_OPTIONS.find((o) => o.hours === Number(hours))
  return found ? found.label : `每 ${hours} 小时`
}

function formatUpdatedAt(epochSec: number): { short: string; full: string } {
  const ts = Number(epochSec)
  if (!ts || !Number.isFinite(ts)) return { short: '尚未更新', full: '' }
  const date = new Date(ts * 1000)
  const pad = (n: number) => String(n).padStart(2, '0')
  const full = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
  const diffSec = Math.max(0, Math.floor((Date.now() - ts * 1000) / 1000))
  if (diffSec < 60) return { short: '刚刚更新', full }
  if (diffSec < 3600) return { short: `${Math.floor(diffSec / 60)} 分钟前`, full }
  if (diffSec < 86400) return { short: `${Math.floor(diffSec / 3600)} 小时前`, full }
  if (diffSec < 86400 * 7) return { short: `${Math.floor(diffSec / 86400)} 天前`, full }
  return {
    short: `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`,
    full,
  }
}

function extractHost(urlStr: string): string {
  if (!urlStr) return ''
  try {
    return new URL(urlStr).host
  } catch {
    return ''
  }
}

function IconRefresh({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <polyline points="21 3 21 9 15 9" />
    </svg>
  )
}

function IconPlus({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <line x1={12} y1={5} x2={12} y2={19} />
      <line x1={5} y1={12} x2={19} y2={12} />
    </svg>
  )
}

function IconCheck({ size = 11 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <polyline points="20 6 9 17 4 12" />
    </svg>
  )
}

function IconExternal({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
      <polyline points="15 3 21 3 21 9" />
      <line x1={10} y1={14} x2={21} y2={3} />
    </svg>
  )
}

function IconAlert({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0, marginTop: '1px' }}>
      <circle cx={12} cy={12} r={10} />
      <line x1={12} y1={8} x2={12} y2={12} />
      <line x1={12} y1={16} x2={12.01} y2={16} />
    </svg>
  )
}

export default function ClashPage() {
  const [loaded, setLoaded] = useState(false)
  const [transparent, setTransparent] = useState(false)
  const [activeId, setActiveId] = useState('')
  const [profiles, setProfiles] = useState<ClashProfile[]>([])
  const [templates, setTemplates] = useState<ClashTemplate[]>(FALLBACK_TEMPLATES)

  const [panelUrl, setPanelUrl] = useState('')
  const [panelKey, setPanelKey] = useState(0)

  const [busyKey, setBusyKey] = useState('')
  const [notice, setNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState('')

  const [editorMode, setEditorMode] = useState<'create' | 'edit' | null>(null)
  const [editingId, setEditingId] = useState('')
  const [formName, setFormName] = useState('')
  const [formUrl, setFormUrl] = useState('')
  const [formTemplate, setFormTemplate] = useState('raw')
  const [formAutoUpdate, setFormAutoUpdate] = useState(true)
  const [formInterval, setFormInterval] = useState(24)
  const [formActivate, setFormActivate] = useState(true)

  const editorRef = useRef<HTMLDivElement>(null)

  const templateMap = useMemo(() => {
    const map = new Map<string, ClashTemplate>()
    for (const tpl of templates) {
      if (tpl?.id) map.set(tpl.id, tpl)
    }
    return map
  }, [templates])

  const activeProfile = useMemo(() => {
    if (!profiles.length) return null
    return profiles.find((p) => p.id === activeId || p.active) ?? profiles[0] ?? null
  }, [profiles, activeId])

  const applyServerState = useCallback((raw: Record<string, unknown>) => {
    const data = raw as ProfilesResponse
    if (typeof data.transparent === 'boolean') setTransparent(data.transparent)
    if (typeof data.active_id === 'string') setActiveId(data.active_id)
    if (Array.isArray(data.profiles)) setProfiles(data.profiles)
    if (Array.isArray(data.templates) && data.templates.length > 0) {
      setTemplates(data.templates)
    }
  }, [])

  const loadPanel = useCallback(async () => {
    const res = await req('GET', '/cgi-bin/mihomo-connect', undefined, undefined, 8000, '')
    if (typeof res.url !== 'string') throw new Error('无法读取面板连接信息')
    const parsed = new URL(res.url)
    if (parsed.hostname !== window.location.hostname || parsed.port !== '9091' || parsed.pathname !== '/ui/') {
      throw new Error('面板地址不匹配')
    }
    setPanelUrl(parsed.toString())
  }, [])

  const loadProfiles = useCallback(async () => {
    const data = await req('GET', '/cgi-bin/mihomo-profiles', undefined, undefined, 15000, '')
    applyServerState(data)
    setLoaded(true)
  }, [applyServerState])

  useEffect(() => {
    let alive = true
    void Promise.all([
      loadPanel().catch((err: unknown) => {
        if (alive) {
          setNotice({ kind: 'error', text: err instanceof Error ? err.message : '面板连接失败' })
        }
      }),
      loadProfiles().catch((err: unknown) => {
        if (alive) {
          setLoaded(true)
          setNotice({ kind: 'error', text: err instanceof Error ? err.message : '读取配置列表失败' })
        }
      }),
    ])
    return () => {
      alive = false
    }
  }, [loadPanel, loadProfiles])

  const isBusy = busyKey !== ''

  function openCreateEditor(preferredTemplate?: string) {
    setConfirmDeleteId('')
    setNotice(null)
    setEditorMode('create')
    setEditingId('')
    setFormName('')
    setFormUrl('')
    const defaultTpl =
      preferredTemplate ||
      templates.find((t) => t.id === 'general-balanced')?.id ||
      templates.find((t) => t.id !== 'raw')?.id ||
      'raw'
    setFormTemplate(defaultTpl)
    setFormAutoUpdate(true)
    setFormInterval(24)
    setFormActivate(profiles.length === 0)
    window.setTimeout(() => {
      editorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }, 30)
  }

  function openEditEditor(profile: ClashProfile, overrideTemplate?: string) {
    setConfirmDeleteId('')
    setNotice(null)
    setEditorMode('edit')
    setEditingId(profile.id)
    setFormName(profile.name || '')
    setFormUrl(profile.url || '')
    setFormTemplate(overrideTemplate || profile.template || 'raw')
    setFormAutoUpdate(Boolean(profile.auto_update))
    setFormInterval(Number(profile.update_interval_hours) || 24)
    setFormActivate(false)
    window.setTimeout(() => {
      editorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
    }, 30)
  }

  function closeEditor() {
    setEditorMode(null)
    setEditingId('')
  }

  async function handleToggleTransparent(nextEnabled: boolean) {
    setBusyKey('transparent')
    setNotice(null)
    try {
      const res = await req('POST', '/cgi-bin/mihomo-transparent', { enabled: nextEnabled }, undefined, 30000, '')
      setTransparent(res.transparent === true)
      setNotice({
        kind: 'ok',
        text: nextEnabled ? '透明代理已开启，流量按当前配置规则分流。' : '透明代理已关闭，设备已恢复直连。',
      })
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : '切换透明代理失败' })
    } finally {
      setBusyKey('')
    }
  }

  async function handleEditorSubmit(evt: FormEvent) {
    evt.preventDefault()
    const trimmedName = formName.trim()
    const trimmedUrl = formUrl.trim()
    if (!trimmedName) {
      setNotice({ kind: 'error', text: '请填写配置名称。' })
      return
    }
    if (!trimmedUrl) {
      setNotice({ kind: 'error', text: '请填写订阅链接。' })
      return
    }

    const isCreate = editorMode === 'create'
    setBusyKey(isCreate ? 'create' : `edit:${editingId}`)
    setNotice(null)

    try {
      const payload = isCreate
        ? {
            action: 'create',
            name: trimmedName,
            url: trimmedUrl,
            template: formTemplate,
            auto_update: formAutoUpdate,
            update_interval_hours: formInterval,
            activate: formActivate,
          }
        : {
            action: 'update',
            id: editingId,
            name: trimmedName,
            url: trimmedUrl,
            template: formTemplate,
            auto_update: formAutoUpdate,
            update_interval_hours: formInterval,
          }

      const raw = await req('POST', '/cgi-bin/mihomo-profiles', payload, undefined, 90000, '')
      const data = raw as ProfilesResponse
      applyServerState(raw)
      const affectedActive = isCreate
        ? formActivate || data.active_id === data.profile?.id
        : editingId === activeId
      if (affectedActive) setPanelKey((k) => k + 1)
      closeEditor()
      setNotice({
        kind: 'ok',
        text: isCreate
          ? affectedActive
            ? `已添加并启用「${trimmedName}」。`
            : `已添加配置「${trimmedName}」。`
          : affectedActive
            ? `已保存「${trimmedName}」并热重载生效。`
            : `已保存配置「${trimmedName}」。`,
      })
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : '保存配置失败' })
    } finally {
      setBusyKey('')
    }
  }

  async function handleActivate(profile: ClashProfile) {
    setConfirmDeleteId('')
    setBusyKey(`activate:${profile.id}`)
    setNotice(null)
    try {
      const data = await req('POST', '/cgi-bin/mihomo-profiles', { action: 'activate', id: profile.id }, undefined, 90000, '')
      applyServerState(data)
      setPanelKey((k) => k + 1)
      setNotice({ kind: 'ok', text: `已切换到「${profile.name}」，Mihomo 已热重载。` })
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : '切换配置失败' })
    } finally {
      setBusyKey('')
    }
  }

  async function handleRefresh(profile: ClashProfile) {
    setConfirmDeleteId('')
    setBusyKey(`refresh:${profile.id}`)
    setNotice(null)
    try {
      const data = await req('POST', '/cgi-bin/mihomo-profiles', { action: 'refresh', id: profile.id }, undefined, 90000, '')
      applyServerState(data)
      if (profile.id === activeId || profile.active) setPanelKey((k) => k + 1)
      setNotice({ kind: 'ok', text: `「${profile.name}」已更新节点与规则，代理开关保持原状态。` })
    } catch (err) {
      void loadProfiles().catch(() => {})
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : '更新订阅失败' })
    } finally {
      setBusyKey('')
    }
  }

  async function handleDelete(profile: ClashProfile) {
    setBusyKey(`delete:${profile.id}`)
    setNotice(null)
    try {
      const data = await req('POST', '/cgi-bin/mihomo-profiles', { action: 'delete', id: profile.id }, undefined, 15000, '')
      applyServerState(data)
      setConfirmDeleteId('')
      if (editingId === profile.id) closeEditor()
      setNotice({ kind: 'ok', text: `已删除配置「${profile.name}」。` })
    } catch (err) {
      setNotice({ kind: 'error', text: err instanceof Error ? err.message : '删除配置失败' })
    } finally {
      setBusyKey('')
    }
  }

  const activeTpl = activeProfile ? templateMap.get(activeProfile.template) : undefined
  const activeUpdated = activeProfile ? formatUpdatedAt(activeProfile.updated_at) : { short: '', full: '' }

  return (
    <div className="cp-root">
      <h1 className="font-display text-2xl font-semibold">Clash 代理</h1>

      <section className="cp-hero" aria-label="代理运行状态">
        <div className="cp-hero-top">
          <div className="cp-hero-status">
            <div className="cp-status-pill">
              <span className={`cp-dot ${loaded && transparent ? 'is-on' : ''}`} aria-hidden="true" />
              <span>{!loaded ? '正在读取代理状态…' : transparent ? 'ON · 按规则分流' : 'OFF · 直连'}</span>
            </div>
            <p className="cp-hero-sub">关闭后保留 Clash 面板与节点；开关状态在重启和订阅更新后自动保持。</p>
          </div>
          <div className="cp-hero-toggle">
            <Toggle
              label="透明代理总开关"
              checked={transparent}
              disabled={!loaded || isBusy}
              onChange={(next) => void handleToggleTransparent(next)}
            />
          </div>
        </div>

        <div className="cp-hero-divider" />

        <div className="cp-hero-active">
          {activeProfile ? (
            <div className="cp-hero-profile">
              <div className="cp-hero-name-row">
                <span className="cp-hero-name font-display">{activeProfile.name || '默认配置'}</span>
                <span className="cp-hero-chip font-mono">
                  {activeTpl?.name || activeTpl?.badge || activeProfile.template || '原样保留订阅'}
                </span>
                <span className="cp-hero-chip-muted font-mono">
                  {activeProfile.auto_update
                    ? `自动更新 · ${formatInterval(activeProfile.update_interval_hours)}`
                    : '手动更新'}
                </span>
              </div>
              <div className="cp-hero-metrics font-mono">
                <span className="cp-metric">
                  <strong>{activeProfile.summary?.nodes ?? 0}</strong> 节点
                </span>
                <span className="cp-metric">
                  <strong>{activeProfile.summary?.groups ?? 0}</strong> 分组
                </span>
                <span className="cp-metric">
                  <strong>{activeProfile.summary?.rules ?? 0}</strong> 规则
                </span>
                <span className="cp-metric" title={activeUpdated.full || undefined}>
                  {activeUpdated.short}
                </span>
              </div>
            </div>
          ) : (
            <div className="cp-hero-profile">
              <span className="cp-hero-sub">{loaded ? '尚未添加订阅配置，请在下方添加。' : '正在加载当前配置…'}</span>
            </div>
          )}

          {activeProfile && (
            <button
              type="button"
              className="cp-hero-refresh"
              disabled={isBusy}
              onClick={() => void handleRefresh(activeProfile)}
            >
              {busyKey === `refresh:${activeProfile.id}` ? <Spinner size={13} /> : <IconRefresh size={13} />}
              立即更新
            </button>
          )}
        </div>
      </section>

      {notice && (
        <InlineStatus kind={notice.kind} action={{ label: '关闭', onClick: () => setNotice(null) }}>
          {notice.text}
        </InlineStatus>
      )}

      <Card
        title={`配置管理${profiles.length ? ` (${profiles.length})` : ''}`}
        pad={false}
        action={
          editorMode === null ? (
            <Button type="button" variant="primary" size="sm" disabled={isBusy} onClick={() => openCreateEditor()}>
              <IconPlus size={14} />
              添加配置
            </Button>
          ) : (
            <Button type="button" variant="subtle" size="sm" disabled={isBusy} onClick={closeEditor}>
              收起表单
            </Button>
          )
        }
      >
        {editorMode !== null && (
          <div className="cp-editor" ref={editorRef}>
            <div className="cp-editor-head">
              <h3 className="cp-editor-title font-display">
                {editorMode === 'create' ? '新增订阅配置' : '编辑订阅配置'}
              </h3>
            </div>
            <form className="cp-editor-grid" onSubmit={(e) => void handleEditorSubmit(e)}>
              <div className="cp-editor-grid two-col">
                <Field label="配置名称">
                  <Input
                    type="text"
                    value={formName}
                    onChange={(e) => setFormName(e.target.value)}
                    placeholder="例如：主力机场 · 通用分流"
                    maxLength={60}
                    required
                  />
                </Field>
                <Field label="订阅链接">
                  <Input
                    type="url"
                    value={formUrl}
                    onChange={(e) => setFormUrl(e.target.value)}
                    placeholder="https://..."
                    autoComplete="off"
                    spellCheck={false}
                    className="font-mono"
                    required
                  />
                </Field>
              </div>

              <div>
                <div className="cp-tpl-label">
                  <span className="cp-tpl-label-text">配置转换模板</span>
                  <span className="cp-tpl-label-hint">自动匹配订阅节点并生成分流规则</span>
                </div>
                <div className="cp-tpl-grid" role="radiogroup" aria-label="配置转换模板">
                  {templates.map((tpl) => {
                    const selected = formTemplate === tpl.id
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        className={`cp-tpl-card ${selected ? 'is-selected' : ''}`}
                        onClick={() => setFormTemplate(tpl.id)}
                      >
                        <div className="cp-tpl-head">
                          <div className="cp-tpl-name-wrap">
                            <span className="cp-tpl-name">{tpl.name}</span>
                            {tpl.badge && <Chip tone={selected ? 'accent' : 'default'}>{tpl.badge}</Chip>}
                          </div>
                          <span className="cp-tpl-check" aria-hidden="true">
                            {selected && <IconCheck size={11} />}
                          </span>
                        </div>
                        {tpl.description && <p className="cp-tpl-desc">{tpl.description}</p>}
                        {Array.isArray(tpl.tags) && tpl.tags.length > 0 && (
                          <div className="cp-tpl-tags">
                            {tpl.tags.map((tag) => (
                              <span key={tag} className="cp-tpl-tag font-mono">
                                {tag}
                              </span>
                            ))}
                          </div>
                        )}
                      </button>
                    )
                  })}
                </div>
              </div>

              <div className="cp-schedule-box">
                <div className="cp-schedule-top">
                  <div>
                    <div className="cp-schedule-title">定时自动更新</div>
                    <div className="cp-schedule-sub">
                      {formAutoUpdate
                        ? `路由器后台将${formatInterval(formInterval)}拉取最新订阅并校验配置`
                        : '关闭后仅在手动点击更新时拉取订阅'}
                    </div>
                  </div>
                  <Toggle label="定时自动更新" checked={formAutoUpdate} disabled={isBusy} onChange={setFormAutoUpdate} />
                </div>
                {formAutoUpdate && (
                  <div className="cp-intervals" role="radiogroup" aria-label="自动更新周期">
                    {INTERVAL_OPTIONS.map((opt) => (
                      <button
                        key={opt.hours}
                        type="button"
                        role="radio"
                        aria-checked={formInterval === opt.hours}
                        className={`cp-interval-btn font-mono ${formInterval === opt.hours ? 'is-active' : ''}`}
                        onClick={() => setFormInterval(opt.hours)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="cp-editor-foot">
                {editorMode === 'create' && (
                  <label className="cp-checkbox-row">
                    <input
                      type="checkbox"
                      checked={formActivate}
                      onChange={(e) => setFormActivate(e.target.checked)}
                    />
                    <span>添加后立即启用此配置</span>
                  </label>
                )}
                <div className="cp-editor-actions">
                  <Button type="button" variant="subtle" disabled={isBusy} onClick={closeEditor}>
                    取消
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    disabled={!formName.trim() || !formUrl.trim() || isBusy}
                    loading={busyKey === 'create' || busyKey === `edit:${editingId}`}
                  >
                    {editorMode === 'create' ? (formActivate ? '添加并启用' : '添加配置') : '保存修改'}
                  </Button>
                </div>
              </div>
            </form>
          </div>
        )}

        {profiles.length === 0 ? (
          <Empty
            title={loaded ? '还没有保存任何配置' : '正在读取配置列表…'}
            body={loaded ? '点击右上角「添加配置」，粘贴 Clash / Mihomo 订阅链接并选择转换模板。' : undefined}
          />
        ) : (
          <div className="cp-list">
            {profiles.map((profile) => {
              const isActive = profile.id === activeId || profile.active === true
              const tpl = templateMap.get(profile.template)
              const updated = formatUpdatedAt(profile.updated_at)
              const host = extractHost(profile.url)
              const isConfirmingDelete = confirmDeleteId === profile.id

              return (
                <div key={profile.id} className={`cp-row ${isActive ? 'is-active' : ''}`}>
                  <div className="cp-row-main">
                    <div className="cp-row-info">
                      <div className="cp-row-title-line">
                        <span className="cp-row-name">{profile.name}</span>
                        {isActive && <Chip tone="ok">当前启用</Chip>}
                        <Chip tone={profile.template && profile.template !== 'raw' ? 'accent' : 'default'}>
                          {tpl?.name || tpl?.badge || profile.template || '原样'}
                        </Chip>
                        <Chip tone="default">
                          {profile.auto_update
                            ? `自动更新 · ${formatInterval(profile.update_interval_hours)}`
                            : '手动更新'}
                        </Chip>
                      </div>
                      <div className="cp-row-meta font-mono">
                        <span>
                          {`${profile.summary?.nodes ?? 0} 节点 / ${profile.summary?.groups ?? 0} 分组 / ${profile.summary?.rules ?? 0} 规则`}
                        </span>
                        <span title={updated.full || undefined}>{updated.short}</span>
                        {host && (
                          <span className="cp-row-meta-host" title={host}>
                            {host}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="cp-row-actions">
                      {!isActive && !isConfirmingDelete && (
                        <Button
                          type="button"
                          variant="primary"
                          size="sm"
                          disabled={isBusy}
                          loading={busyKey === `activate:${profile.id}`}
                          onClick={() => void handleActivate(profile)}
                        >
                          启用
                        </Button>
                      )}
                      {!isConfirmingDelete && (
                        <Button
                          type="button"
                          variant="subtle"
                          size="sm"
                          disabled={isBusy}
                          loading={busyKey === `refresh:${profile.id}`}
                          onClick={() => void handleRefresh(profile)}
                        >
                          立即更新
                        </Button>
                      )}
                      {!isConfirmingDelete && (
                        <Button
                          type="button"
                          variant="subtle"
                          size="sm"
                          disabled={isBusy}
                          onClick={() => openEditEditor(profile)}
                        >
                          编辑
                        </Button>
                      )}
                      {isConfirmingDelete ? (
                        <>
                          <Button
                            type="button"
                            variant="danger"
                            size="sm"
                            disabled={isBusy}
                            loading={busyKey === `delete:${profile.id}`}
                            onClick={() => void handleDelete(profile)}
                          >
                            确认删除
                          </Button>
                          <Button
                            type="button"
                            variant="subtle"
                            size="sm"
                            disabled={isBusy}
                            onClick={() => setConfirmDeleteId('')}
                          >
                            取消
                          </Button>
                        </>
                      ) : (
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={isBusy || isActive}
                          title={isActive ? '当前启用中，请先切换到其他配置再删除' : '删除此配置'}
                          onClick={() => setConfirmDeleteId(profile.id)}
                        >
                          删除
                        </Button>
                      )}
                    </div>
                  </div>

                  {profile.last_error && (
                    <div className="cp-row-error" role="alert">
                      <IconAlert size={14} />
                      <span>{`上次更新失败：${profile.last_error}`}</span>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </Card>

      <Card
        title={`内置转换模板 · HenryChiao (${templates.length})`}
        action={<span className="font-mono text-caption text-ink3">自动合并订阅节点</span>}
      >
        <div className="cp-preset-grid">
          {templates.map((tpl) => {
            const isCurrent = Boolean(activeProfile && activeProfile.template === tpl.id)
            return (
              <div key={tpl.id} className={`cp-preset-item ${isCurrent ? 'is-current' : ''}`}>
                <div className="cp-preset-body">
                  <div className="cp-tpl-head">
                    <div className="cp-tpl-name-wrap">
                      <span className="cp-tpl-name">{tpl.name}</span>
                      {tpl.badge && (
                        <Chip tone={isCurrent ? 'ok' : tpl.id !== 'raw' ? 'accent' : 'default'}>{tpl.badge}</Chip>
                      )}
                    </div>
                    {isCurrent && <Chip tone="ok">使用中</Chip>}
                  </div>
                  {tpl.description && <p className="cp-tpl-desc">{tpl.description}</p>}
                  {Array.isArray(tpl.tags) && tpl.tags.length > 0 && (
                    <div className="cp-tpl-tags">
                      {tpl.tags.map((tag) => (
                        <span key={tag} className="cp-tpl-tag font-mono">
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="cp-preset-foot">
                  {activeProfile ? (
                    <button
                      type="button"
                      className="cp-preset-action"
                      disabled={isBusy}
                      onClick={() => openEditEditor(activeProfile, tpl.id)}
                    >
                      {isCurrent ? '编辑当前配置' : '应用到当前配置'}
                    </button>
                  ) : (
                    <span className="text-caption text-ink3">先添加订阅后可转换</span>
                  )}
                  <button
                    type="button"
                    className="cp-preset-action"
                    disabled={isBusy}
                    onClick={() => openCreateEditor(tpl.id)}
                  >
                    新建配置
                  </button>
                </div>
              </div>
            )
          })}
        </div>
      </Card>

      <div className="cp-panel-head">
        <h2 className="font-display text-xl font-semibold">Clash 面板</h2>
        <div className="cp-panel-actions">
          <Button
            type="button"
            variant="subtle"
            onClick={() => {
              void loadPanel()
                .then(() => setPanelKey((k) => k + 1))
                .catch((err: unknown) =>
                  setNotice({ kind: 'error', text: err instanceof Error ? err.message : String(err) }),
                )
            }}
          >
            <IconRefresh size={14} />
            刷新面板
          </Button>
          {panelUrl && (
            <a href={panelUrl} target="_blank" rel="noopener noreferrer" className="cp-ext-link">
              <IconExternal size={14} />
              新窗口打开
            </a>
          )}
        </div>
      </div>

      {panelUrl ? (
        <iframe
          key={panelKey}
          title="Clash 内嵌管理面板"
          src={panelUrl}
          referrerPolicy="no-referrer"
          className="cp-iframe"
        />
      ) : (
        <p className="text-body text-ink3">正在连接面板…</p>
      )}
    </div>
  )
}
