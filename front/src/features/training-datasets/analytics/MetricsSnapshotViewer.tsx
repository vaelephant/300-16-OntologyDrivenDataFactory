import { useEffect, useMemo, useRef, useState } from "react"
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import {
  AnalyticsOverviewHeader,
  FeatureDistributionPanel,
  MetricStatGrid,
  MissingMatrix,
  QualityChecks,
  SampleFunnel,
  SplitStack,
  UnconfiguredState,
  type MetricsSnapshot,
} from "@/components/dataset-metrics"
import { TrainingDatasetViz, type TrainingViz } from "../TrainingDatasetViz"

export type AnalyticsOverviewMeta = {
  title?: string
  subtitle?: string
  version?: string
  badge?: string | null
}

const TABS = [
  { id: "overview", label: "总览" },
  { id: "viz", label: "可视化" },
  { id: "features", label: "特征分析" },
  { id: "quality", label: "数据质量" },
  { id: "text", label: "病历文本" },
  { id: "temporal", label: "时序分析" },
  { id: "labels", label: "标签分析" },
  { id: "multimodal", label: "多模态" },
  { id: "preview", label: "样本预览" },
] as const

const panel = "rounded-md border border-outline-variant/40 bg-surface-container-lowest p-3 space-y-3"
const control = "rounded-md border border-outline-variant/60 bg-surface-container-lowest px-3 py-2 text-sm"

function toViz(snap: MetricsSnapshot): TrainingViz | null {
  const corr = snap.correlation
  const pca = snap.pca
  const obs = snap.observation_completeness
  const roles = snap.role_counts
  const imp = snap.importance_proxy
  const missing_rates = (snap.missing_rank || []).map((r) => ({
    feature: r.feature,
    label: r.label,
    missing: r.missing,
    rate: r.rate,
  }))
  // Prefer full viz; still allow 数据密度 when corr/pca snapshots are incomplete.
  const hasDensity = Boolean(snap.field_density?.features?.length || missing_rates.length)
  if (!corr || !pca || !obs || !roles || !imp) {
    if (!hasDensity) return null
  }
  const split_counts = Object.entries(snap.overview.split_counts || {}).map(([split, count]) => ({
    split,
    count: Number(count) || 0,
  }))
  return {
    split_counts,
    missing_rates,
    role_counts: roles || [],
    label_distribution:
      snap.label.available && snap.label.metrics
        ? { overall: snap.label.metrics.class_counts, by_split: snap.label.metrics.by_split }
        : null,
    observation_completeness: obs || { mean: 0, bins: [] },
    field_density: snap.field_density,
    missing_matrix: snap.missing_matrix
      ? {
          grid: snap.missing_matrix.grid,
          features: snap.missing_matrix.features,
          entity_ids: snap.missing_matrix.entity_ids,
          sampled_rows: snap.missing_matrix.sampled_rows,
          sampled_cols: snap.missing_matrix.sampled_cols,
          note: snap.missing_matrix.note,
        }
      : null,
    correlation: corr || { features: [], matrix: [], top_pairs: [], note: "相关矩阵未保存" },
    pca: {
      points: pca?.points || [],
      explained_variance: pca?.explained_variance || [],
      features_used: pca?.features_used || [],
      note: pca?.note || "PCA 未保存",
    },
    importance_proxy: imp || { method: "none", items: [], note: "贡献近似未保存" },
  }
}

export function MetricsSnapshotViewer({
  snap,
  defaultTab = "overview",
  overviewMeta,
  onFocusFeature,
}: {
  snap: MetricsSnapshot
  defaultTab?: (typeof TABS)[number]["id"]
  /** 总览页头：数据集名 / 版本 / 演示标记等 */
  overviewMeta?: AnalyticsOverviewMeta
  /**
   * Recompute metrics focused on a feature. Prefer returning the new snapshot
   * so the chart updates immediately after switching.
   */
  onFocusFeature?: (fieldId: string) => void | MetricsSnapshot | Promise<void | MetricsSnapshot>
}) {
  const [tab, setTab] = useState<(typeof TABS)[number]["id"]>(defaultTab)
  const [liveSnap, setLiveSnap] = useState(snap)
  const [focus, setFocus] = useState(snap.feature_distribution?.field_id || "")
  const [focusBusy, setFocusBusy] = useState(false)
  const [focusError, setFocusError] = useState<string | null>(null)
  const focusBusyRef = useRef(false)

  useEffect(() => {
    // Avoid clobbering an in-flight feature switch with a stale parent snap.
    if (focusBusyRef.current) return
    setLiveSnap(snap)
    setFocus(snap.feature_distribution?.field_id || "")
  }, [snap])

  const viz = useMemo(() => toViz(liveSnap), [liveSnap])
  const activeFocusId = focusBusy
    ? focus || liveSnap.feature_distribution?.field_id || ""
    : liveSnap.feature_distribution?.field_id || focus

  async function handleFocusFeature(fieldId: string) {
    setFocus(fieldId)
    setFocusError(null)
    if (!onFocusFeature) {
      setFocusError("当前视图无法切换特征分布，请在「数据集分析」中重新计算。")
      return
    }
    focusBusyRef.current = true
    setFocusBusy(true)
    try {
      const next = await onFocusFeature(fieldId)
      const dist =
        next && typeof next === "object" && "feature_distribution" in next
          ? (next as MetricsSnapshot).feature_distribution
          : null
      if (next && dist) {
        setLiveSnap(next as MetricsSnapshot)
        const resolved = dist.field_id || fieldId
        setFocus(resolved)
        if (fieldId && resolved !== fieldId) {
          setFocusError(
            `未能切换到所选特征（已回退到「${dist.label || resolved}」）。请确认该字段在训练特征列表中。`,
          )
        }
      } else {
        setFocusError("特征分布未更新：分析接口未返回新快照。请重新点击「刷新分布」。")
        setFocus(liveSnap.feature_distribution?.field_id || "")
      }
    } catch (err) {
      setFocusError(err instanceof Error ? err.message : "切换特征失败")
      setFocus(liveSnap.feature_distribution?.field_id || "")
    } finally {
      focusBusyRef.current = false
      setFocusBusy(false)
    }
  }

  return (
    <div className="w-full space-y-4">
      <div className="flex flex-wrap gap-1 border-b border-outline-variant/40 pb-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`rounded-md px-3 py-1.5 text-sm ${tab === t.id ? "bg-primary/10 text-primary" : "text-on-surface-variant hover:bg-surface-container-low/50"}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === "overview" && (
        <div className="space-y-5">
          <AnalyticsOverviewHeader
            title={overviewMeta?.title || "训练数据集分析总览"}
            subtitle={overviewMeta?.subtitle}
            version={overviewMeta?.version || liveSnap.version}
            badge={overviewMeta?.badge}
          />

          <MetricStatGrid
            variant="hero"
            items={[
              { label: "原始记录", en: "Source Records", value: liveSnap.overview.source_records },
              { label: "有效训练样本", en: "Valid Samples", value: liveSnap.overview.valid_samples },
              { label: "独立患者", en: "Unique Entities", value: liveSnap.overview.unique_entities },
              { label: "训练特征", en: "Features", value: liveSnap.overview.feature_count },
              { label: "病历文档", en: "Clinical Documents", value: liveSnap.overview.clinical_documents },
              { label: "数据完整率", en: "Completeness", value: liveSnap.overview.completeness, kind: "pct" },
            ]}
          />

          <section className={panel}>
            <h3 className="text-sm font-medium text-on-surface">训练集划分</h3>
            <SplitStack counts={liveSnap.overview.split_counts} trainPercent={liveSnap.overview.train_percent} />
          </section>

          <section className={panel}>
            <h3 className="text-sm font-medium text-on-surface">训练数据质量检查</h3>
            <QualityChecks checks={liveSnap.quality.checks} />
          </section>

          <div className="grid gap-3 lg:grid-cols-2">
            <section className={panel}>
              <h3 className="text-sm font-medium text-on-surface">样本构建漏斗</h3>
              <SampleFunnel stages={liveSnap.funnel} />
              <p className="text-xs text-outline">
                转化率 {(liveSnap.overview.conversion_rate * 100).toFixed(1)}%（生产效率参考，非质量总分）
              </p>
            </section>
            <section className={panel}>
              <h3 className="text-sm font-medium text-on-surface">安全启发式</h3>
              <p className="text-sm text-on-surface">疑似身份字段 {liveSnap.safety.identity_risk_count}</p>
              <p className="text-xs text-outline">{liveSnap.safety.note}</p>
              <div className="mt-2 space-y-1 text-xs text-on-surface-variant">
                {liveSnap.safety.identity_like_fields.slice(0, 8).map((f) => (
                  <div key={f.field_id}>{f.label}</div>
                ))}
                {!liveSnap.safety.identity_like_fields.length && <div>未检出明显身份字段名</div>}
              </div>
            </section>
          </div>
        </div>
      )}

      {tab === "viz" && (
        <div className="space-y-6">
          {liveSnap.feature_distribution && liveSnap.feature_catalog.length > 0 && (
            <FeatureDistributionPanel
              distribution={liveSnap.feature_distribution}
              catalog={liveSnap.feature_catalog}
              selectedId={activeFocusId}
              onSelect={(fieldId) => {
                void handleFocusFeature(fieldId)
              }}
              canRefresh={Boolean(onFocusFeature)}
              busy={focusBusy}
              onRefresh={() => {
                void handleFocusFeature(activeFocusId)
              }}
            />
          )}
          {focusError && <p role="alert" className="text-sm text-error">{focusError}</p>}
          {focusBusy && <p className="text-xs text-outline">正在按所选特征重算分布…</p>}
          {viz ? (
            <TrainingDatasetViz viz={viz} />
          ) : (
            <UnconfiguredState title="训练集可视化" reason="该构建未保存完整可视化快照（相关矩阵 / PCA / 观测完整度）" />
          )}
        </div>
      )}

      {tab === "features" && liveSnap.feature_distribution && (
        <div className="space-y-4">
          <FeatureDistributionPanel
            distribution={liveSnap.feature_distribution}
            catalog={liveSnap.feature_catalog}
            selectedId={activeFocusId}
            onSelect={(fieldId) => {
              void handleFocusFeature(fieldId)
            }}
            canRefresh={Boolean(onFocusFeature)}
            busy={focusBusy}
            onRefresh={() => {
              void handleFocusFeature(activeFocusId)
            }}
          />
          {focusError && <p role="alert" className="text-sm text-error">{focusError}</p>}
          {focusBusy && <p className="text-xs text-outline">正在按所选特征重算分布…</p>}
          {liveSnap.correlation && (
            <section className={panel}>
              <h3 className="text-sm font-medium text-on-surface">Top 相关对</h3>
              <p className="text-xs text-outline">{liveSnap.correlation.note} · 相关性≠因果</p>
              <div className="flex flex-wrap gap-2 text-xs">
                {liveSnap.correlation.top_pairs.slice(0, 10).map((p) => (
                  <span key={`${p.a}-${p.b}`} className="rounded border border-outline-variant/40 px-2 py-1 text-on-surface-variant">
                    {p.a} × {p.b} · {p.corr}
                  </span>
                ))}
              </div>
            </section>
          )}
        </div>
      )}

      {tab === "features" && !liveSnap.feature_distribution && (
        <UnconfiguredState title="特征分布分析" reason="当前快照未包含特征分布，请重新计算分析指标。" />
      )}

      {tab === "quality" && (
        <div className="grid gap-3 lg:grid-cols-2">
          <section className={panel}>
            <h3 className="text-sm font-medium text-on-surface">缺失值矩阵</h3>
            <MissingMatrix
              grid={liveSnap.missing_matrix.grid}
              features={liveSnap.missing_matrix.features}
              note={liveSnap.missing_matrix.note}
              entityIds={liveSnap.missing_matrix.entity_ids}
              sampledRows={liveSnap.missing_matrix.sampled_rows}
              sampledCols={liveSnap.missing_matrix.sampled_cols}
            />
          </section>
          <section className={panel}>
            <h3 className="text-sm font-medium text-on-surface">缺失率最高的特征</h3>
            <div className="space-y-2">
              {liveSnap.missing_rank.slice(0, 10).map((r) => (
                <div key={r.feature} className="flex items-center gap-2 text-sm">
                  <div className="w-28 truncate text-on-surface-variant">{r.label}</div>
                  <div className="h-2 flex-1 rounded bg-surface-container-high/40">
                    <div className="h-full rounded bg-zinc-400" style={{ width: `${Math.min(100, r.rate * 100)}%` }} />
                  </div>
                  <div className="w-14 text-right tabular-nums">{(r.rate * 100).toFixed(1)}%</div>
                </div>
              ))}
            </div>
          </section>
          <section className={`${panel} lg:col-span-2`}>
            <h3 className="text-sm font-medium text-on-surface">质量检查</h3>
            <QualityChecks checks={liveSnap.quality.checks} />
          </section>
        </div>
      )}

      {tab === "text" && <UnconfiguredState title="病历文本分析" reason={liveSnap.clinical_text.reason} />}
      {tab === "temporal" && <UnconfiguredState title="时间序列分析" reason={liveSnap.temporal.reason} />}
      {tab === "labels" &&
        (liveSnap.label.available && liveSnap.label.metrics ? (
          <div className="space-y-4">
            <MetricStatGrid
              items={[
                { label: "有效标签覆盖率", value: liveSnap.label.metrics.coverage, kind: "pct" },
                { label: "已知标签样本", value: liveSnap.label.metrics.known_samples },
                { label: "结局未知", value: liveSnap.label.metrics.unknown_samples },
              ]}
            />
            <p className="text-xs text-outline">{liveSnap.label.metrics.note}</p>
            <section className={panel}>
              <h3 className="text-sm font-medium text-on-surface">标签分布</h3>
              <div className="h-56">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={liveSnap.label.metrics.class_counts.slice(0, 12)}>
                    <CartesianGrid vertical={false} stroke="currentColor" className="text-outline-variant/40" />
                    <XAxis dataKey="value" tick={{ fontSize: 10 }} />
                    <YAxis allowDecimals={false} width={40} />
                    <Tooltip />
                    <Bar dataKey="count" fill="#d4d4d8" radius={[2, 2, 0, 0]} isAnimationActive={false} maxBarSize={36} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </section>
          </div>
        ) : (
          <UnconfiguredState title="标签与样本均衡分析" reason={liveSnap.label.reason} />
        ))}
      {tab === "multimodal" && <UnconfiguredState title="多模态数据覆盖分析" reason={liveSnap.multimodal.reason} />}
      {tab === "preview" && (
        <section className={panel}>
          <h3 className="text-sm font-medium text-on-surface">特征目录预览</h3>
          <div className="max-h-96 overflow-auto">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 bg-surface-container-low text-xs text-outline">
                <tr>
                  <th className="px-2 py-1">字段</th>
                  <th className="px-2 py-1">类型</th>
                  <th className="px-2 py-1">角色</th>
                </tr>
              </thead>
              <tbody>
                {liveSnap.feature_catalog.map((f) => (
                  <tr key={f.field_id} className="border-t border-outline-variant/30">
                    <td className="px-2 py-1">
                      {f.label}
                      <div className="font-mono text-[10px] text-outline">{f.name}</div>
                    </td>
                    <td className="px-2 py-1 text-on-surface-variant">{f.kind}</td>
                    <td className="px-2 py-1 text-on-surface-variant">{f.training_role}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {liveSnap.notes?.length ? (
            <ul className="list-disc space-y-1 pl-5 text-xs text-outline">
              {liveSnap.notes.map((n) => (
                <li key={n}>{n}</li>
              ))}
            </ul>
          ) : null}
        </section>
      )}
    </div>
  )
}
