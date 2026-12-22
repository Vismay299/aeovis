"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Plus, Pencil, Play } from "lucide-react";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { AgentBuilder } from "./AgentBuilder";
import { channelLabel, formatLabel } from "./agentLabels";

function AgentCard({ agent, onEdit, onRun }) {
  return (
    <Card size="sm" className="h-full" data-testid="agent-card">
      <CardContent className="flex h-full flex-col gap-4">
        <div className="flex items-start gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-xl" aria-hidden="true">
            {agent.emoji || "🤖"}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-sm font-semibold text-foreground">{agent.name}</span>
              {agent.is_builtin ? <Badge variant="secondary">{agent.is_template ? "Starter" : "Built-in"}</Badge> : null}
            </div>
            <div className="mt-1.5 flex flex-wrap gap-1.5">
              <Badge variant="outline">{formatLabel(agent.format)}</Badge>
              {agent.channel ? <Badge variant="outline">For {channelLabel(agent.channel)}</Badge> : null}
              {agent.pipeline ? <Badge variant="soft">Custom crew · {agent.pipeline.length} steps</Badge> : null}
            </div>
            {agent.description ? <p className="mt-2 text-xs leading-relaxed text-muted-foreground">{agent.description}</p> : null}
          </div>
        </div>
        <div className="mt-auto flex flex-wrap gap-2">
          <Button onClick={() => onRun(agent)} data-testid="agent-run">
            <Play aria-hidden="true" /> Run
          </Button>
          <Button variant="outline" onClick={() => onEdit(agent)} data-testid="agent-edit">
            <Pencil aria-hidden="true" /> Configure
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

const AGENT_GRID = "grid gap-4 md:grid-cols-2";

function AgentsSkeleton() {
  return (
    <div className={AGENT_GRID} aria-busy="true" aria-label="Loading agents">
      {[0, 1].map((key) => (
        <Card key={key} size="sm">
          <CardContent className="flex flex-col gap-4">
            <div className="flex items-start gap-3">
              <Skeleton className="size-10 shrink-0 rounded-lg" />
              <div className="flex-1 space-y-2">
                <Skeleton className="h-4 w-1/2" />
                <Skeleton className="h-4 w-1/3" />
                <Skeleton className="h-3 w-5/6" />
              </div>
            </div>
            <div className="flex gap-2">
              <Skeleton className="h-10 w-20" />
              <Skeleton className="h-10 w-28" />
            </div>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

/**
 * The roster of content agents: starter agents and the workspace's own. List,
 * create, edit, and launch a run.
 */
export function AgentsPanel({ brand, onRun, apiBase = "/api/agents", customer = false }) {
  const [agents, setAgents] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [formats, setFormats] = useState([]);
  const [blocks, setBlocks] = useState([]);
  const [defaultPipelines, setDefaultPipelines] = useState(null);
  const [editing, setEditing] = useState(null); // agent object, or {} for new
  const [error, setError] = useState(null);
  const requestGeneration = useRef(0);
  const headingId = useId();

  const refresh = useCallback(async () => {
    const generation = ++requestGeneration.current;
    try {
      const res = await fetch(`${apiBase}?${customer ? "brand_key" : "brand"}=${encodeURIComponent(brand || "")}`, { cache: "no-store" });
      if (!res.ok) throw new Error(((await res.json()).error || "Failed to load agents") || "Failed to load agents");
      const data = await res.json();
      if (generation !== requestGeneration.current) return;
      setError(null);
      setAgents(data.agents || []);
      setTemplates(data.templates || []);
      setFormats(data.formats || []);
      setBlocks(data.blocks || []);
      setDefaultPipelines(data.default_pipelines || null);
    } catch (e) {
      if (generation !== requestGeneration.current) return;
      setError(e.message);
      setAgents([]);
    }
  }, [brand, apiBase, customer]);

  useEffect(() => {
    const generation = requestGeneration;
    setEditing(null);
    setAgents(null);
    setTemplates([]);
    refresh();
    return () => { generation.current++; };
  }, [refresh]);

  if (editing) {
    return (
      <AgentBuilder
        brand={brand}
        apiBase={apiBase}
        customer={customer}
        formats={formats}
        blocks={blocks}
        defaultPipelines={defaultPipelines}
        agent={editing}
        onCancel={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          refresh();
        }}
        onDeleted={() => {
          setEditing(null);
          refresh();
        }}
      />
    );
  }

  const loading = agents === null;

  return (
    <Card data-testid="agents-panel">
      <CardHeader>
        <CardTitle role="heading" aria-level={2}>Agents</CardTitle>
        <CardDescription>
          Set up an agent for each kind of content you need. Each one runs a crew of specialists that research, draft and review, and every draft waits for your approval.
        </CardDescription>
        <CardAction>
          <Button onClick={() => setEditing({})} disabled={loading} data-testid="agent-new">
            <Plus aria-hidden="true" /> New agent
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}

        {loading ? <AgentsSkeleton /> : null}

        {!loading && templates.length ? (
          <section aria-labelledby={`${headingId}-starter`} className="space-y-3">
            <div className="space-y-1">
              <h3 id={`${headingId}-starter`} className="text-sm font-semibold text-foreground">Starter agents</h3>
              <p className="text-sm text-muted-foreground">Run a starter, or configure its format and crew to save your own agent for this workspace.</p>
            </div>
            <div className={AGENT_GRID}>
              {templates.map((agent) => <AgentCard key={agent.slug} agent={agent} onEdit={setEditing} onRun={onRun} />)}
            </div>
          </section>
        ) : null}

        {!loading && agents.length > 0 ? (
          <section aria-labelledby={`${headingId}-saved`} className="space-y-3">
            <h3 id={`${headingId}-saved`} className="text-sm font-semibold text-foreground">Saved agents</h3>
            <div className={AGENT_GRID}>
              {agents.map((a) => <AgentCard key={a.id} agent={a} onEdit={setEditing} onRun={onRun} />)}
            </div>
          </section>
        ) : null}

        {!loading && !error && !templates.length && !agents.length ? (
          <p className="text-sm text-muted-foreground">No agents yet. Create one with New agent.</p>
        ) : null}
      </CardContent>
    </Card>
  );
}
