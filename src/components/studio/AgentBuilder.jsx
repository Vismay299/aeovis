"use client";

import { useId, useState } from "react";
import { Save, Trash2, ArrowLeft } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/shared/utils";
import { CrewCanvas } from "./CrewCanvas";
import { CHANNEL_LABELS, CHANNEL_OPTIONS } from "./agentLabels";

const YES_NO = { true: "Yes", false: "No" };

// Review dimensions the operator can emphasize, per base pipeline.
const EMPHASIS_DIMS = {
  geo_article: [
    ["citation_validity", "Citation validity"],
    ["authority_specificity", "Authority / specificity"],
    ["facts_vs_research", "Factual grounding"],
    ["channel_checklist", "Format structure"],
  ],
  linkedin_post: [
    ["hook_strength", "Hook strength"],
    ["persona_fit", "Persona fit"],
    ["facts_vs_research", "Factual grounding"],
    ["format_checklist", "Format structure"],
  ],
};

/**
 * Agent builder — create or edit a custom content agent. Every knob the plan
 * asks for: what (format), where (channel), how (length, design rules, custom
 * instructions, format config), and focus (rubric emphasis).
 */
export function AgentBuilder({ brand, formats, blocks, defaultPipelines, agent, onSaved, onCancel, onDeleted, apiBase = "/api/agents", customer = false, onPersist, onRemove }) {
  const [form, setForm] = useState(() => ({
    name: agent?.name || "",
    emoji: agent?.emoji || "🤖",
    description: agent?.description || "",
    format: agent?.format || "article",
    channel: agent?.channel || "website",
    length_hint: agent?.length_hint || "",
    format_config: agent?.format_config || {},
    design_rules: agent?.design_rules || [],
    custom_instructions: agent?.custom_instructions || "",
    rubric_emphasis: agent?.rubric_emphasis || {},
    pipeline: agent?.pipeline || null,
    block_config: agent?.block_config || {},
  }));
  const id = useId();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  const isEdit = !!agent?.id;
  const isBuiltin = agent?.is_builtin === true;
  const selectedFormat = (formats || []).find((f) => f.key === form.format) || {};
  const base = selectedFormat.base || "geo_article";
  const emphasisDims = EMPHASIS_DIMS[base] || EMPHASIS_DIMS.geo_article;

  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));

  const pickFormat = (fmt) => {
    setForm((f) => ({
      ...f,
      format: fmt.key,
      emoji: !isEdit && (f.emoji === "🤖" || !f.emoji) ? fmt.emoji : f.emoji,
      length_hint: f.length_hint || fmt.length_hint || "",
      // Reset format config to the new format's defaults.
      format_config: fmt.config_schema
        ? Object.fromEntries(Object.entries(fmt.config_schema).map(([k, s]) => [k, s.default]))
        : {},
      channel: f.channel || (fmt.base === "linkedin_post" ? "linkedin" : "website"),
    }));
  };

  const save = async () => {
    if (!form.name.trim()) {
      setError("Give your agent a name.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      if (onPersist) { onSaved?.(await onPersist(form)); return; }
      const url = isEdit ? `${apiBase}/${agent.id}` : apiBase;
      const res = await fetch(url, {
        method: isEdit ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, [customer ? "brand_key" : "brand"]: brand }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || data.detail || "Save failed");
      onSaved?.(data.agent);
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  };

  const del = async () => {
    if (!isEdit) return;
    setSaving(true);
    try {
      if (onRemove) { await onRemove(agent.id); onDeleted?.(agent.id); return; }
      const res = await fetch(`${apiBase}/${agent.id}${customer ? `?brand_key=${encodeURIComponent(brand)}` : ""}`, { method: "DELETE" });
      if (!res.ok) throw new Error((await res.json()).error || "Delete failed");
      onDeleted?.(agent.id);
    } catch (e) {
      setError(e.message);
      setSaving(false);
    }
  };

  return (
    <div className="max-w-3xl space-y-5" data-testid="agent-builder">
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="outline" onClick={onCancel}>
          <ArrowLeft aria-hidden="true" /> Agents
        </Button>
        <div className="flex min-w-0 flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-3">
          <h2 className="text-lg font-semibold leading-snug text-foreground">
            {isEdit ? `Edit ${agent.name}` : "New agent"}
          </h2>
          {isBuiltin ? <Badge variant="secondary">{agent.is_template ? "Starter · saves as your own agent" : "Built-in"}</Badge> : null}
        </div>
      </div>

      <Card>
        <CardContent className="flex flex-col gap-6">
          {/* Identity */}
          <div className="flex items-end gap-4">
            <div className="w-[72px] shrink-0 space-y-2">
              <Label htmlFor={`${id}-emoji`}>Icon</Label>
              <Input
                id={`${id}-emoji`}
                aria-label="Agent icon"
                data-testid="agent-emoji"
                value={form.emoji}
                onChange={(e) => set("emoji", e.target.value.slice(0, 4))}
                className="h-12 px-1 text-center text-2xl md:text-2xl"
              />
            </div>
            <div className="min-w-0 flex-1 space-y-2">
              <Label htmlFor={`${id}-name`}>Agent name</Label>
              <Input
                id={`${id}-name`}
                data-testid="agent-name"
                value={form.name}
                onChange={(e) => set("name", e.target.value)}
                placeholder="e.g. Listicle Writer"
                className="h-12"
              />
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor={`${id}-description`}>What it does (one line)</Label>
            <Textarea
              id={`${id}-description`}
              data-testid="agent-description"
              value={form.description}
              onChange={(e) => set("description", e.target.value)}
              rows={2}
              placeholder="Ranked, scannable lists optimized to get lifted item-by-item by AI engines."
            />
          </div>

          {/* Format picker — the "what" */}
          <fieldset className="space-y-2">
            <legend className="mb-2 text-sm font-medium">Output format (what to build)</legend>
            <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-2">
              {(formats || []).map((f) => {
                const active = form.format === f.key;
                return (
                  <button
                    key={f.key}
                    type="button"
                    data-testid={`agent-format-${f.key}`}
                    onClick={() => pickFormat(f)}
                    aria-pressed={active}
                    className={cn(
                      "rounded-lg border p-3 text-left transition-colors outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                      active ? "border-primary/40 bg-primary/10" : "border-border bg-background hover:bg-muted",
                    )}
                  >
                    <span className="block text-lg" aria-hidden="true">{f.emoji}</span>
                    <span className={cn("mt-0.5 block text-sm font-semibold", active ? "text-primary" : "text-foreground")}>{f.label}</span>
                    <span className="mt-0.5 block text-xs leading-snug text-muted-foreground">{f.blurb}</span>
                  </button>
                );
              })}
            </div>
            <p className="text-xs text-muted-foreground">
              Runs on the <strong className="font-semibold text-foreground">{base === "linkedin_post" ? "social" : "GEO citation"}</strong> pipeline.
            </p>
          </fieldset>

          {/* Format-specific config */}
          {selectedFormat.config_schema ? (
            <div className="flex flex-wrap gap-4">
              {Object.entries(selectedFormat.config_schema).map(([key, schema]) => (
                <div key={key} className="min-w-[140px] space-y-2">
                  <Label htmlFor={`${id}-config-${key}`}>{schema.label}</Label>
                  {schema.type === "bool" ? (
                    <Select
                      items={YES_NO}
                      value={String(form.format_config[key] ?? schema.default)}
                      onValueChange={(value) => set("format_config", { ...form.format_config, [key]: value === "true" })}
                    >
                      <SelectTrigger id={`${id}-config-${key}`} className="w-full">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="true">Yes</SelectItem>
                        <SelectItem value="false">No</SelectItem>
                      </SelectContent>
                    </Select>
                  ) : (
                    <Input
                      id={`${id}-config-${key}`}
                      type="number"
                      value={form.format_config[key] ?? schema.default}
                      onChange={(e) => set("format_config", { ...form.format_config, [key]: Number(e.target.value) })}
                    />
                  )}
                </div>
              ))}
            </div>
          ) : null}

          {/* The crew — composable pipeline */}
          <CrewCanvas
            blocks={blocks}
            pipeline={form.pipeline || defaultPipelines?.[base] || ["coordinate", "research", "benchmark", "draft", "review"]}
            blockConfig={form.block_config}
            onChange={(pipeline) => set("pipeline", pipeline)}
            onConfigChange={(cfg) => set("block_config", cfg)}
          />

          {/* Where + length */}
          <div className="flex flex-wrap gap-4">
            <div className="min-w-[180px] flex-1 space-y-2">
              <Label htmlFor={`${id}-channel`}>Channel (where it goes)</Label>
              <Select items={CHANNEL_LABELS} value={form.channel} onValueChange={(value) => set("channel", value)}>
                <SelectTrigger id={`${id}-channel`} className="w-full" data-testid="agent-channel">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {CHANNEL_OPTIONS.map((option) => (
                    <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="min-w-[180px] flex-1 space-y-2">
              <Label htmlFor={`${id}-length`}>Target length</Label>
              <Input id={`${id}-length`} value={form.length_hint} onChange={(e) => set("length_hint", e.target.value)} placeholder="e.g. 900 words" />
            </div>
          </div>

          {/* How — design rules + custom instructions */}
          <div className="space-y-2">
            <Label htmlFor={`${id}-design-rules`}>Design rules (one per line, added to the brand brief's tone rules)</Label>
            <Textarea
              id={`${id}-design-rules`}
              data-testid="agent-design-rules"
              value={(form.design_rules || []).join("\n")}
              onChange={(e) => set("design_rules", e.target.value.split("\n"))}
              onBlur={(e) => set("design_rules", e.target.value.split("\n").map((s) => s.trim()).filter(Boolean))}
              rows={3}
              placeholder={"Bold each item name\nNo fluff intros\nOne sentence per idea"}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor={`${id}-instructions`}>Custom instructions (freeform, overrides defaults on conflict)</Label>
            <Textarea
              id={`${id}-instructions`}
              data-testid="agent-custom-instructions"
              value={form.custom_instructions}
              onChange={(e) => set("custom_instructions", e.target.value)}
              rows={3}
              placeholder="Always end with a note that prices change quarterly. Never recommend a specific competitor by name."
            />
          </div>

          {/* Focus — rubric emphasis */}
          <fieldset className="space-y-3">
            <legend className="mb-3 text-sm font-medium">What the Editor should weight most</legend>
            {emphasisDims.map(([dim, dimLabel]) => {
              const val = form.rubric_emphasis[dim] ?? 1;
              return (
                <div key={dim} className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:flex-nowrap">
                  <span className="w-full text-xs text-muted-foreground sm:w-40 sm:shrink-0">{dimLabel}</span>
                  <input
                    type="range"
                    aria-label={dimLabel}
                    min="0.5"
                    max="2"
                    step="0.1"
                    value={val}
                    onChange={(e) => set("rubric_emphasis", { ...form.rubric_emphasis, [dim]: Number(e.target.value) })}
                    className="min-w-0 flex-1 accent-primary"
                  />
                  <span className={cn("w-9 text-right font-mono text-xs tabular-nums", val > 1 ? "text-primary" : "text-muted-foreground")}>
                    {val.toFixed(1)}×
                  </span>
                </div>
              );
            })}
          </fieldset>

          {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}

          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={save} disabled={saving} pending={saving} data-testid="agent-save">
              {saving ? null : <Save aria-hidden="true" />}
              {isEdit ? "Save changes" : "Create agent"}
            </Button>
            {isEdit && !isBuiltin ? (
              <Button variant="destructive" onClick={del} disabled={saving}>
                <Trash2 aria-hidden="true" /> Delete
              </Button>
            ) : null}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
