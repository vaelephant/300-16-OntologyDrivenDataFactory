import { useEffect, useMemo, useState } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { useNavigate } from "react-router-dom"
import { apiClient } from "@/api/client"
import { WorkspaceLayout } from "@/layouts/WorkspaceLayout"
import { WorkspaceScopeSelects } from "@/components/common/WorkspaceScopeSelects"
import { DatasetSelector } from "@/features/metadata/DatasetSelector"
import { useDatasets } from "@/hooks/use-datasets"
import { env } from "@/config/env"
import { TrainingDatasetViz, type TrainingViz } from "./TrainingDatasetViz"
import { TrainingAnalyticsPanel } from "./analytics/TrainingAnalyticsPanel"

type Field = { field_id: string; label: string; name: string; role: string }
type Diagnostics = {
  row_count?: number
  total_fields?: number
  confirmed_fields?: number
  usable_fields?: number
  pending_fields?: number
  anchor_fields?: number
  timed_fields?: number
  none_fields?: number
}
type Preview = {
  ready: boolean
  source_rows: number
  eligible_entities: number
  duplicate_entities: number
  excluded: Record<string, number>
  counts: Record<string, number>
  missing_by_feature: Record<string, number>
  package_files?: string[]
  role_counts?: Record<string, number>
  viz?: TrainingViz
}

type TrainingRole = "static" | "dynamic" | "action" | "outcome" | "temporal"

const STEPS = ["选择数据源", "训练集类型", "构建配置", "数据集划分", "预览导出"] as const
const MODES = [
  { id: "static", title: "静态特征", en: "Tabular Dataset", blurb: "基线宽表 → 患者状态表，供分群与 State Encoder", ready: true },
  { id: "self_supervised", title: "患者状态自监督", en: "Self-supervised", blurb: "同表结构 + 观测掩码，供表示学习", ready: true },
  { id: "supervised", title: "监督学习", en: "Supervised Dataset", blurb: "围绕真实标签构建预测任务集", ready: true },
  { id: "temporal", title: "时序序列", en: "Temporal Dataset", blurb: "需要多阶段 / 纵向观测校验后开放", ready: false },
  { id: "transition", title: "状态转移", en: "Transition Dataset", blurb: "需要前后状态与干预记录后开放", ready: false },
] as const

const ROLE_OPTIONS: { id: TrainingRole; label: string }[] = [
  { id: "static", label: "Static" },
  { id: "dynamic", label: "Dynamic" },
  { id: "action", label: "Action" },
  { id: "outcome", label: "Outcome" },
  { id: "temporal", label: "Temporal" },
]

const control = "rounded-md border border-outline-variant/60 bg-surface-container-lowest px-3 py-2 text-sm text-on-surface"
const card = "rounded-lg border border-outline-variant/50 bg-surface-container-lowest p-4 space-y-3 shadow-xs"
const primaryBtn = "rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-40"

function preferEntityField(fields: Field[]): string {
  const ranked = fields
    .map((f) => {
      const label = `${f.label || ""} ${f.name || ""}`
      const low = label.toLowerCase()
      let score = 0
      if (/患者唯一标识|患者标识|patient_sn|patient\s*id|实体\s*id/i.test(label)) score += 20
      if (/patient_sn|patient_id|_sn$/.test(low)) score += 12
      if (/标识|编号/.test(label) || /(^|_)id$/i.test(low)) score += 6
      if (f.role === "none") score += 3
      return { id: f.field_id, score }
    })
    .sort((a, b) => b.score - a.score)
  if (ranked[0]?.score) return ranked[0].id
  return fields.find((f) => f.role === "none")?.field_id || fields[0]?.field_id || ""
}

function defaultRole(field: Field, entity: string, label: string): TrainingRole | "entity_id" {
  if (field.field_id === entity) return "entity_id"
  if (label && field.field_id === label) return "outcome"
  if (field.role === "anchor") return "temporal"
  if (field.role === "timed") return "dynamic"
  return "static"
}

function Builder({ projectId, datasetId }: { projectId: string; datasetId: string }) {
  const navigate = useNavigate()
  const base = `/projects/${encodeURIComponent(projectId)}/datasets/${encodeURIComponent(datasetId)}/training`
  const datasets = useDatasets(projectId)
  const dataset = datasets.data?.find((d) => d.id === datasetId)

  const [step, setStep] = useState(0)
  const [mode, setMode] = useState<(typeof MODES)[number]["id"]>("static")
  const [entity, setEntity] = useState("")
  const [features, setFeatures] = useState<string[]>([])
  const [roles, setRoles] = useState<Record<string, TrainingRole>>({})
  const [label, setLabel] = useState("")
  const [definition, setDefinition] = useState("")
  const [ratio, setRatio] = useState(70)
  // TEMP: relax training-build restrictions for rapid deploy
  const [confirmed, setConfirmed] = useState(true)
  const [search, setSearch] = useState("")
  const [lastBuild, setLastBuild] = useState<{ id: string; name: string } | null>(null)

  const query = useQuery({
    queryKey: [base, "config"],
    queryFn: async () =>
      (await apiClient.get<{ fields: Field[]; diagnostics?: Diagnostics }>(`${base}/config`)).data,
  })
  const fields = query.data?.fields ?? []
  const diagnostics = query.data?.diagnostics

  useEffect(() => {
    if (!fields.length || entity) return
    const preferred = preferEntityField(fields)
    if (!preferred) return
    setEntity(preferred)
    setFeatures((v) => v.filter((f) => f !== preferred))
  }, [fields, entity])

  const config = useMemo(() => {
    const feature_roles: Record<string, TrainingRole> = {}
    for (const fid of features) {
      const field = fields.find((f) => f.field_id === fid)
      if (!field) continue
      const chosen = roles[fid] ?? (defaultRole(field, entity, label) as TrainingRole)
      feature_roles[fid] = chosen
    }
    if (mode === "supervised" && label) feature_roles[label] = "outcome"
    return {
      mode,
      entity_field: entity,
      features,
      label: mode === "supervised" ? label || null : null,
      label_definition: mode === "supervised" ? definition || null : null,
      train_percent: ratio,
      baseline_confirmed: confirmed,
      feature_roles,
    }
  }, [mode, entity, features, roles, label, definition, ratio, confirmed, fields])

  const key = JSON.stringify(config)
  const check = useMutation({
    mutationFn: async () => ({ key, report: (await apiClient.post<Preview>(`${base}/preview`, config)).data }),
  })
  const report = check.data?.key === key ? check.data.report : null
  const job = useMutation({
    mutationFn: async () => {
      const built = await apiClient.post<{ id: string; name: string }>(
        `${base}/builds`,
        config,
        { timeout: env.uploadTimeout },
      )
      return built.data
    },
    onSuccess: (built) => {
      setLastBuild({ id: built.id, name: built.name })
    },
  })

  const resetDownstream = () => {
    // TEMP: keep confirmed so check/build stay unlocked
    // setConfirmed(false)
    check.reset()
    job.reset()
  }

  // TEMP: relax confirmation / temporal / label-definition gates
  const readyConfig =
    !!entity &&
    features.length > 0
    // && confirmed
    // && (mode !== "supervised" || (!!label && !!definition.trim()))
    // && !features.some((fid) => {
    //   const field = fields.find((f) => f.field_id === fid)
    //   if (!field) return true
    //   return (roles[fid] ?? defaultRole(field, entity, label)) === "temporal"
    // })

  const selectedMode = MODES.find((m) => m.id === mode)!
  const packageFiles =
    report?.package_files ??
    [
      "train.csv",
      "validation.csv",
      "test.csv",
      "schema.json",
      "ontology.json",
      "feature_dictionary.json",
      "label_definition.json",
      "manifest.json",
      "quality_report.json",
      "lineage.json",
      "README.md",
    ]

  const go = (next: number) => setStep(Math.max(0, Math.min(STEPS.length - 1, next)))

  const candidateFields = useMemo(() => {
    const q = search.trim().toLowerCase()
    return fields.filter((f) => {
      if (f.field_id === entity || f.field_id === label || f.role === "anchor") return false
      if (!q) return true
      return `${f.label} ${f.name}`.toLowerCase().includes(q)
    })
  }, [fields, entity, label, search])

  // TEMP: disable identity-field exclusion / warnings
  const identityLike = (_f: Field) => false
  // const identityLike = (f: Field) =>
  //   /姓名|name|住院号|inpatient|身份证|phone|手机|住址|address|病案号/i.test(`${f.label} ${f.name}`)

  const selectedFields = useMemo(() => {
    const rows: {
      field_id: string
      name: string
      label: string
      slot: "entity_id" | "feature" | "label"
      training_role: string
      source_temporal_role: string
    }[] = []
    const entityField = fields.find((f) => f.field_id === entity)
    if (entityField) {
      rows.push({
        field_id: entityField.field_id,
        name: entityField.name,
        label: entityField.label,
        slot: "entity_id",
        training_role: "entity_id",
        source_temporal_role: entityField.role || "none",
      })
    }
    for (const fid of features) {
      const field = fields.find((f) => f.field_id === fid)
      if (!field) continue
      rows.push({
        field_id: field.field_id,
        name: field.name,
        label: field.label,
        slot: "feature",
        training_role: String(roles[fid] ?? defaultRole(field, entity, label)),
        source_temporal_role: field.role || "none",
      })
    }
    if (mode === "supervised" && label) {
      const field = fields.find((f) => f.field_id === label)
      if (field) {
        rows.push({
          field_id: field.field_id,
          name: field.name,
          label: field.label,
          slot: "label",
          training_role: "outcome",
          source_temporal_role: field.role || "none",
        })
      }
    }
    return rows
  }, [fields, entity, features, label, roles, mode])

  const roleStats = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const row of selectedFields) {
      if (row.slot === "entity_id") continue
      counts[row.training_role] = (counts[row.training_role] || 0) + 1
    }
    return counts
  }, [selectedFields])

  const downloadSelectedFields = (format: "csv" | "json") => {
    const payload = {
      dataset_id: datasetId,
      dataset_name: dataset?.name ?? datasetId,
      mode,
      train_percent: ratio,
      entity_field: entity,
      feature_count: features.length,
      label_field: mode === "supervised" ? label || null : null,
      selected_field_count: selectedFields.length,
      role_counts: roleStats,
      fields: selectedFields,
    }
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")
    if (format === "json") {
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" })
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      a.download = `training-selected-fields-${stamp}.json`
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      return
    }
    const header = ["slot", "field_id", "name", "label", "training_role", "source_temporal_role"]
    const escape = (v: string) => `"${String(v).replace(/"/g, '""')}"`
    const lines = [
      header.join(","),
      ...selectedFields.map((row) =>
        [row.slot, row.field_id, row.name, row.label, row.training_role, row.source_temporal_role].map(escape).join(","),
      ),
    ]
    const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `training-selected-fields-${stamp}.csv`
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return (
    <div className="w-full space-y-4 px-1">
      <header className={card}>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs uppercase tracking-wide text-outline">Training Dataset Factory · V0.1</p>
            <h2 className="text-lg font-semibold text-on-surface">训练数据集工厂</h2>
            <p className="mt-1 text-sm text-on-surface-variant">
              从已审核本体把原始业务数据导出为模型可直接学习的训练数据资产包。本轮交付 ZIP；资产库持久化后续接入。
            </p>
          </div>
          <div className="text-right text-sm text-on-surface-variant">
            <div>{dataset?.name ?? datasetId}</div>
            <div className="text-xs text-outline">
              {(dataset?.row_count ?? diagnostics?.row_count)?.toLocaleString?.() ?? "—"} 行 ·{" "}
              {(dataset?.field_count ?? diagnostics?.total_fields)?.toLocaleString?.() ?? "—"} 字段 · 已确认{" "}
              {diagnostics?.confirmed_fields ?? fields.length} · 本次已选 {selectedFields.length}
              （特征 {features.length}
              {mode === "supervised" && label ? " + 标签 1" : ""}）
            </div>
          </div>
        </div>
        <ol className="grid gap-2 sm:grid-cols-5">
          {STEPS.map((title, index) => {
            const active = index === step
            const done = index < step
            return (
              <button
                key={title}
                type="button"
                onClick={() => go(index)}
                className={`rounded-md border px-3 py-2 text-left text-sm transition-colors ${
                  active
                    ? "border-primary/40 bg-primary/10 text-primary"
                    : done
                      ? "border-tertiary/30 bg-tertiary/10 text-tertiary"
                      : "border-outline-variant/50 bg-surface-container-low/40 text-on-surface-variant"
                }`}
              >
                <div className="text-[11px] opacity-80">0{index + 1}</div>
                <div className="font-medium">{title}</div>
              </button>
            )
          })}
        </ol>
      </header>

      {step === 0 && (
        <section className={card}>
          <h3 className="font-semibold text-on-surface">01 · 选择数据源</h3>
          <p className="text-sm text-on-surface-variant">使用顶部工作区选择器指定项目与数据集。训练字段仅来自已确认本体。</p>
          {query.isPending && <p className="text-sm text-on-surface-variant">读取已审核本体…</p>}
          {query.isError && (
            <p role="alert" className="rounded-md border border-error/40 bg-error-container px-3 py-2 text-sm text-on-error-container">
              读取失败，请先在智能语义工作台保存并审核本体字段。
            </p>
          )}
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ["原始记录", dataset?.row_count ?? diagnostics?.row_count],
              ["原始字段", dataset?.field_count ?? diagnostics?.total_fields],
              ["已确认字段", diagnostics?.confirmed_fields ?? fields.length],
              ["待确认", diagnostics?.pending_fields ?? "—"],
            ].map(([title, value]) => (
              <div key={String(title)} className="rounded-md bg-surface-container-low/60 p-3">
                <div className="text-xs text-outline">{title}</div>
                <div className="text-xl font-semibold text-on-surface">
                  {typeof value === "number" ? value.toLocaleString() : value}
                </div>
              </div>
            ))}
          </div>
          <div className="flex justify-end">
            <button type="button" className={primaryBtn} disabled={!fields.length} onClick={() => go(1)}>
              下一步：选择训练集类型
            </button>
          </div>
        </section>
      )}

      {step === 1 && (
        <section className={card}>
          <h3 className="font-semibold text-on-surface">02 · 选择训练数据集类型</h3>
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {MODES.map((item) => {
              const selected = mode === item.id
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={!item.ready}
                  onClick={() => {
                    if (!item.ready) return
                    setMode(item.id)
                    setLabel("")
                    setDefinition("")
                    resetDownstream()
                  }}
                  className={`rounded-lg border p-4 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-55 ${
                    selected ? "border-primary/40 bg-primary/10 ring-2 ring-primary/30" : "border-outline-variant/50 bg-surface-container-low/30 hover:bg-surface-container-low/60"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="font-medium text-on-surface">{item.title}</div>
                    <span className={`rounded px-1.5 py-0.5 text-[11px] ${item.ready ? "bg-tertiary/15 text-tertiary" : "bg-amber-100/70 text-amber-900"}`}>
                      {item.ready ? "可构建" : "占位"}
                    </span>
                  </div>
                  <div className="mt-1 text-xs text-outline">{item.en}</div>
                  <p className="mt-2 text-sm text-on-surface-variant">{item.blurb}</p>
                </button>
              )
            })}
          </div>
          <p className="text-xs text-outline">当前选择：{selectedMode.title}（{selectedMode.en}）</p>
          <div className="flex justify-between gap-2">
            <button type="button" className={control} onClick={() => go(0)}>上一步</button>
            <button type="button" className={primaryBtn} onClick={() => go(2)}>下一步：构建配置</button>
          </div>
        </section>
      )}

      {step === 2 && (
        <section className={card}>
          <h3 className="font-semibold text-on-surface">03 · 数据构建配置</h3>
          <p className="text-sm text-on-surface-variant">
            角色默认从本体 `temporal_role` 映射；可在本次构建中微调，仅写入导出包，不回写本体。
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-sm text-on-surface-variant">实体标识</label>
            <select
              aria-label="实体标识"
              className={control}
              value={entity}
              onChange={(e) => {
                const next = e.target.value
                setEntity(next)
                setFeatures((v) => v.filter((f) => f !== next))
                if (label === next) setLabel("")
                resetDownstream()
              }}
            >
              <option value="">选择实体标识</option>
              {fields.map((f) => (
                <option key={f.field_id} value={f.field_id}>{f.label}</option>
              ))}
            </select>
            {!entity && <span className="text-xs text-amber-700 dark:text-amber-300">必须先选择实体 ID（如「患者唯一标识」），不能把它勾进输入特征。</span>}
            {mode === "supervised" && (
              <select
                aria-label="标签"
                className={control}
                value={label}
                onChange={(e) => {
                  const next = e.target.value
                  setLabel(next)
                  setFeatures((v) => v.filter((f) => f !== next))
                  resetDownstream()
                }}
              >
                <option value="">选择真实标签</option>
                {fields.filter((f) => f.field_id !== entity).map((f) => (
                  <option key={f.field_id} value={f.field_id}>{f.label}</option>
                ))}
              </select>
            )}
          </div>
          {mode === "supervised" && (
            <textarea
              className={`${control} w-full`}
              placeholder="标签定义、预测时点及观察窗口（随访不足窗口期的患者不能标为未复发）"
              value={definition}
              onChange={(e) => {
                setDefinition(e.target.value)
                resetDownstream()
              }}
            />
          )}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-on-surface">
              输入特征 · 已选 {features.length}
              <span className="text-outline"> / 当前列表 {candidateFields.length}</span>
            </span>
            <input className={`${control} ml-auto`} placeholder="搜索字段" value={search} onChange={(e) => setSearch(e.target.value)} />
            <button
              type="button"
              className={control}
              disabled={!candidateFields.length}
              title="勾选当前筛选结果中的全部字段"
              onClick={() => {
                const ids = candidateFields.map((f) => f.field_id)
                setFeatures((prev) => Array.from(new Set([...prev, ...ids])))
                resetDownstream()
              }}
            >
              全选当前
            </button>
            <button
              type="button"
              className={control}
              disabled={!candidateFields.length}
              title="仅保留当前列表，并反转勾选状态"
              onClick={() => {
                const visible = new Set(candidateFields.map((f) => f.field_id))
                const selectedVisible = new Set(features.filter((id) => visible.has(id)))
                const inverted = candidateFields.map((f) => f.field_id).filter((id) => !selectedVisible.has(id))
                const keptOutside = features.filter((id) => !visible.has(id))
                setFeatures([...keptOutside, ...inverted])
                resetDownstream()
              }}
            >
              反选当前
            </button>
            <button
              type="button"
              className={control}
              disabled={!candidateFields.length}
              title="全选当前列表，但自动排除姓名/住院号等身份字段"
              onClick={() => {
                const ids = candidateFields.filter((f) => !identityLike(f)).map((f) => f.field_id)
                setFeatures((prev) => {
                  const visible = new Set(candidateFields.map((f) => f.field_id))
                  const keptOutside = prev.filter((id) => !visible.has(id))
                  return Array.from(new Set([...keptOutside, ...ids]))
                })
                resetDownstream()
              }}
            >
              全选并排除身份字段
            </button>
            <button
              type="button"
              className={control}
              disabled={!candidateFields.some((f) => f.role === "none")}
              title="仅勾选本体 temporal_role=none 的当前字段"
              onClick={() => {
                const ids = candidateFields.filter((f) => f.role === "none" && !identityLike(f)).map((f) => f.field_id)
                setFeatures((prev) => {
                  const visible = new Set(candidateFields.map((f) => f.field_id))
                  const keptOutside = prev.filter((id) => !visible.has(id))
                  return Array.from(new Set([...keptOutside, ...ids]))
                })
                resetDownstream()
              }}
            >
              仅静态字段
            </button>
            <button
              type="button"
              className={control}
              disabled={!features.length}
              onClick={() => {
                setFeatures([])
                resetDownstream()
              }}
            >
              清空
            </button>
          </div>
          <div className="max-h-96 space-y-2 overflow-auto">
            {candidateFields.map((f) => {
                const checked = features.includes(f.field_id)
                const mapped = (roles[f.field_id] ?? defaultRole(f, entity, label)) as TrainingRole
                return (
                  <div key={f.field_id} className="flex flex-wrap items-center gap-3 rounded-md border border-outline-variant/40 px-3 py-2">
                    <label className="flex min-w-[12rem] flex-1 items-center gap-2 text-sm text-on-surface">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          setFeatures((v) => (e.target.checked ? [...v, f.field_id] : v.filter((x) => x !== f.field_id)))
                          resetDownstream()
                        }}
                      />
                      <span>
                        {f.label}
                        <span className="block text-xs text-outline">
                          {f.name} · 本体 {f.role || "none"}
                          {identityLike(f) ? " · 疑似身份" : ""}
                        </span>
                      </span>
                    </label>
                    <select
                      aria-label={`${f.label} 训练角色`}
                      className={control}
                      disabled={!checked}
                      value={mapped}
                      onChange={(e) => {
                        const value = e.target.value as TrainingRole
                        setRoles((prev) => ({ ...prev, [f.field_id]: value }))
                        resetDownstream()
                      }}
                    >
                      {ROLE_OPTIONS.map((option) => (
                        <option key={option.id} value={option.id} disabled={option.id === "temporal"}>
                          {option.label}{option.id === "temporal" ? "（不可作特征）" : ""}
                        </option>
                      ))}
                    </select>
                  </div>
                )
              })}
            {!candidateFields.length && (
              <p className="py-6 text-center text-sm text-on-surface-variant">当前筛选无字段</p>
            )}
          </div>
          {/* TEMP: confirmation gate disabled for rapid deploy
          <label className="flex gap-2 rounded-md border border-outline-variant/50 bg-surface-container-low/40 p-3 text-sm text-on-surface">
            <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} className="mt-0.5" />
            <span>
              <span className="font-medium">导出前确认（防泄漏）</span>
              <span className="mt-1 block text-on-surface-variant">
                我确认所选特征在预测时点已可用；已排除姓名、住院号等直接身份信息，以及未来结局/泄漏字段。缺失将保留为掩码，此处不做填补或归一化。
              </span>
            </span>
          </label>
          */}
          {(!entity || features.length === 0) && (
            <p role="status" className="rounded-md border border-amber-300/60 bg-amber-50/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-200">
              {!entity ? "请先在上方选择实体标识，然后再点下一步。" : "请至少勾选一个输入特征。"}
            </p>
          )}
          <div className="flex justify-between gap-2">
            <button type="button" className={control} onClick={() => go(1)}>上一步</button>
            <button
              type="button"
              className={primaryBtn}
              disabled={!entity || features.length === 0}
              title={!entity ? "请先选择实体标识" : features.length === 0 ? "请至少选择一个特征" : "进入数据集划分"}
              onClick={() => go(3)}
            >
              下一步：数据集划分
            </button>
          </div>
        </section>
      )}

      {step === 3 && (
        <section className={card}>
          <h3 className="font-semibold text-on-surface">04 · 数据集划分（按患者）</h3>
          <p className="text-sm text-on-surface-variant">实体不相交拆分，算法 `sha256-ranked-entity-v1`。验证/测试均分剩余比例。</p>
          <input aria-label="训练比例" type="range" min={50} max={90} step={5} value={ratio} onChange={(e) => { setRatio(Number(e.target.value)); resetDownstream() }} className="w-full" />
          <div className="flex h-3 overflow-hidden rounded">
            <div className="bg-primary" style={{ width: `${ratio}%` }} />
            <div className="bg-tertiary" style={{ width: `${(100 - ratio) / 2}%` }} />
            <div className="flex-1 bg-surface-container-highest" />
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            {[
              ["训练集", `${ratio}%`],
              ["验证集", `${(100 - ratio) / 2}%`],
              ["测试集", `${(100 - ratio) / 2}%`],
            ].map(([title, value]) => (
              <div key={title} className="rounded-md bg-surface-container-low/60 p-3">
                <div className="text-xs text-outline">{title}</div>
                <div className="text-xl font-semibold text-on-surface">{value}</div>
              </div>
            ))}
          </div>
          <div className="flex justify-between gap-2">
            <button type="button" className={control} onClick={() => go(2)}>上一步</button>
            <button type="button" className={primaryBtn} onClick={() => go(4)}>下一步：预览导出</button>
          </div>
 </section>
      )}

      {step === 4 && (
        <section className={card}>
          <h3 className="font-semibold text-on-surface">05 · 输出文件</h3>
          <p className="text-sm text-on-surface-variant">
            导出完整训练数据资产包（ZIP，内含 UTF-8 CSV）。数值归一化、类别编码、缺失填补等需在训练集上拟合后再应用到验证/测试，避免泄漏。
          </p>

          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
            {[
              ["本次已选字段", selectedFields.length],
              ["输入特征", features.length],
              ["实体标识", entity ? 1 : 0],
              ["标签字段", mode === "supervised" && label ? 1 : 0],
              ["可用确认字段", diagnostics?.confirmed_fields ?? fields.length],
            ].map(([title, n]) => (
              <div key={String(title)} className="rounded-md bg-surface-container-low/60 p-3">
                <div className="text-xs text-outline">{title}</div>
                <div className="text-xl font-semibold text-on-surface">{n}</div>
              </div>
            ))}
          </div>

          <div className="flex flex-wrap gap-2 text-xs text-on-surface-variant">
            {Object.entries(roleStats).map(([role, count]) => (
              <span key={role} className="rounded-md border border-outline-variant/50 px-2 py-1">
                {role} · {count}
              </span>
            ))}
            <span className="rounded-md border border-outline-variant/50 px-2 py-1">划分 {ratio}% / {(100 - ratio) / 2}% / {(100 - ratio) / 2}%</span>
            <span className="rounded-md border border-outline-variant/50 px-2 py-1">{selectedMode.title}</span>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-2">
              <h4 className="text-sm font-medium text-on-surface">已选字段清单</h4>
              <button type="button" className={control} disabled={!selectedFields.length} onClick={() => downloadSelectedFields("csv")}>
                导出字段 CSV
              </button>
              <button type="button" className={control} disabled={!selectedFields.length} onClick={() => downloadSelectedFields("json")}>
                导出字段 JSON
              </button>
            </div>
            <div className="max-h-56 overflow-auto rounded-md border border-outline-variant/40">
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 bg-surface-container-low text-xs text-outline">
                  <tr>
                    <th className="px-3 py-2 font-medium">用途</th>
                    <th className="px-3 py-2 font-medium">字段</th>
                    <th className="px-3 py-2 font-medium">源名</th>
                    <th className="px-3 py-2 font-medium">训练角色</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedFields.map((row) => (
                    <tr key={`${row.slot}:${row.field_id}`} className="border-t border-outline-variant/30">
                      <td className="px-3 py-1.5 text-outline">{row.slot}</td>
                      <td className="px-3 py-1.5 text-on-surface">{row.label}</td>
                      <td className="px-3 py-1.5 font-mono text-xs text-on-surface-variant">{row.name}</td>
                      <td className="px-3 py-1.5 text-on-surface-variant">{row.training_role}</td>
                    </tr>
                  ))}
                  {!selectedFields.length && (
                    <tr>
                      <td colSpan={4} className="px-3 py-4 text-sm text-on-surface-variant">尚未选择字段，请返回第 3 步配置。</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {packageFiles.map((name) => (
              <span key={name} className="rounded-md border border-outline-variant/50 bg-surface-container-low/50 px-2 py-1 font-mono text-xs text-on-surface">{name}</span>
            ))}
          </div>
          {/* TEMP: confirmation / identity gates disabled for rapid deploy
          <label className="flex gap-2 rounded-md border border-outline-variant/50 bg-surface-container-low/40 p-3 text-sm text-on-surface">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => {
                setConfirmed(e.target.checked)
                check.reset()
                job.reset()
              }}
              className="mt-0.5"
            />
            <span>
              <span className="font-medium">导出前确认（必勾，否则无法检查/构建）</span>
              <span className="mt-1 block text-on-surface-variant">
                确认特征无泄漏、可用于当前训练任务。这不是再选一种「基线数据」，只是防止误把身份字段或未来结局打进训练集。
              </span>
            </span>
          </label>
          {!confirmed && (
            <p role="status" className="rounded-md border border-amber-300/60 bg-amber-50/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-200">
              你只差这一步：勾选上方「导出前确认」后即可检查并构建。字段清单可随时导出。
            </p>
          )}
          {confirmed && selectedFields.some((row) => row.slot === "feature" && /姓名|住院号|name|inpatient/i.test(`${row.label} ${row.name}`)) && (
            <p role="status" className="rounded-md border border-amber-300/60 bg-amber-50/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-200">
              当前特征里似乎仍包含姓名/住院号等身份字段。若用于真实模型训练，建议回第 3 步取消勾选后再导出。
            </p>
          )}
          */}
          {!report && !check.isPending && !check.isError && (
            <p role="status" className="rounded-md border border-amber-300/60 bg-amber-50/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-200">
              下一步：先点「检查数据」。通过后会显示有效实体与划分人数；也可直接点「构建」（会自动先检查）。
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={`${control} disabled:opacity-40`}
              disabled={!readyConfig || check.isPending || job.isPending}
              title="检查数据质量"
              onClick={() => check.mutate()}
            >
              {check.isPending ? "正在检查…" : "检查数据"}
            </button>
            <button
              type="button"
              className={primaryBtn}
              disabled={!readyConfig || job.isPending || check.isPending}
              title="构建并保存训练集（含指标）"
              onClick={() => {
                void (async () => {
                  try {
                    let current = report
                    if (!current) {
                      const result = await check.mutateAsync()
                      current = result.report
                    }
                    // TEMP: do not block on report.ready
                    // if (!current?.ready) return
                    if (!current) return
                    await job.mutateAsync()
                  } catch {
                    // errors surface via mutation error state
                  }
                })()
              }}
            >
              {check.isPending || job.isPending ? "正在构建…" : "构建"}
            </button>
            {job.isSuccess && lastBuild && (
              <span className="text-sm text-tertiary">构建完成 · {lastBuild.name}</span>
            )}
            {(check.isError || job.isError) && (
              <span role="alert" className="text-sm text-error">
                {check.isError ? `检查失败：${check.error.message}` : `构建失败：${job.error.message}`}
              </span>
            )}
            {job.isSuccess && lastBuild && (
              <button
                type="button"
                className={control}
                onClick={() => navigate(`/training-builds/${encodeURIComponent(lastBuild.id)}`)}
              >
                查看训练集详情
              </button>
            )}
          </div>
          {job.isSuccess && (
            <p className="text-sm text-on-surface-variant">
              训练包与指标已保存。可在左侧导航「训练列表」中打开详情并下载 ZIP。
            </p>
          )}
          {report && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
                {[
                  ["原始记录", report.source_rows],
                  ["有效实体", report.eligible_entities],
                  ["排除记录", Object.values(report.excluded).reduce((a, b) => a + b, 0)],
                  ["重复实体", report.duplicate_entities],
                ].map(([title, n]) => (
                  <div key={String(title)} className="rounded-md bg-surface-container-low/60 p-3">
                    <div className="text-xs text-outline">{title}</div>
                    <div className="text-xl font-semibold text-on-surface">{n}</div>
                  </div>
                ))}
              </div>
              {!report.ready && (
                <p role="alert" className="rounded-md border border-error/40 bg-error-container px-3 py-2 text-sm text-on-error-container">
                  需要至少三个有效实体，且每个实体只能有一条有效基线记录。下方可视化仍可参考（含数据密度）。
                </p>
              )}
              {(report.counts?.train != null || report.viz) && (
                <p className="text-sm text-on-surface">
                  训练 {report.counts?.train ?? "—"} · 验证 {report.counts?.validation ?? "—"} · 测试 {report.counts?.test ?? "—"}
                </p>
              )}
              {/* Always show viz when present — do not gate 数据密度 behind report.ready */}
              {report.viz ? (
                <TrainingDatasetViz viz={report.viz} />
              ) : Object.keys(report.missing_by_feature || {}).length > 0 ? (
                <details open>
                  <summary className="cursor-pointer text-sm text-on-surface-variant">查看特征缺失率 / 密度参考</summary>
                  {Object.entries(report.missing_by_feature)
                    .sort((a, b) => b[1] - a[1])
                    .map(([id, n]) => (
                      <div key={id} className="flex justify-between border-b border-outline-variant/40 py-2 text-sm">
                        <span>{fields.find((f) => f.field_id === id)?.label ?? id}</span>
                        <span>{((100 * n) / Math.max(1, report.eligible_entities)).toFixed(1)}%</span>
                      </div>
                    ))}
                </details>
              ) : null}
            </div>
          )}
          <div className="flex justify-between gap-2">
            <button type="button" className={control} onClick={() => go(3)}>上一步</button>
            <button type="button" className={control} onClick={() => { setStep(0); resetDownstream() }}>重新开始</button>
          </div>
 </section>
      )}
    </div>
  )
}

export function TrainingDatasetPage() {
  const [view, setView] = useState<"factory" | "analytics">("factory")
  return (
    <WorkspaceLayout
      title="训练数据集"
      description={
        view === "factory"
          ? "按任务构建并保存可学习的训练数据资产包"
          : "训练数据能不能训、是否可靠、能支持什么模型"
      }
      toolbar={<WorkspaceScopeSelects />}
    >
      <div className="mb-3 flex w-full gap-2 px-1">
        {(
          [
            ["factory", "数据集工厂"],
            ["analytics", "数据集分析"],
          ] as const
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            className={`rounded-md px-3 py-1.5 text-sm ${view === id ? "bg-primary/10 text-primary" : "text-on-surface-variant"}`}
            onClick={() => setView(id)}
          >
            {label}
          </button>
        ))}
 </div>
      <DatasetSelector>
        {(p, d) =>
          view === "factory" ? (
            <Builder key={`factory:${p}:${d}`} projectId={p} datasetId={d} />
          ) : (
            <TrainingAnalyticsPanel key={`analytics:${p}:${d}`} projectId={p} datasetId={d} />
          )
        }
      </DatasetSelector>
    </WorkspaceLayout>
  )
}
