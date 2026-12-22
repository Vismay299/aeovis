"use client";
import { useState } from "react";
import { Plus, Pencil } from "lucide-react";
import { PageFrame } from "@/components/design-system/PageFrame";
import { Button, Card } from "@/components/portal/ui";
import MockScanPanel from "@/components/portal/scans/MockScanPanel";
import { agentSummary } from "@/components/studio/agentLabels";
import { AgentCanvas } from "@/components/studio/AgentCanvas";
import { AgentBuilder } from "@/components/studio/AgentBuilder";
import { FORMATS } from "@/shared/content/agents/formats";
import { BLOCKS, DEFAULT_PIPELINES } from "@/shared/content/agents/blocks";
import { builtinAgents } from "@/shared/content/agents/model";
import "./demo.css";

export default function DemoPage() {
  const [agents, setAgents] = useState(() => builtinAgents().map((agent, index) => ({ ...agent, id: `demo-${index}` })));
  const [editing, setEditing] = useState(null);

  async function saveAgent(form) {
    const saved = { ...form, id: editing.id || crypto.randomUUID() };
    setAgents((previous) => [...previous.filter((agent) => agent.id !== saved.id), saved]);
    return saved;
  }

  return <PageFrame>
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0 flex-1 basis-72 space-y-3">
          <p className="tag tag--brand">Product demo</p>
          <h1 className="text-[clamp(38px,7vw,64px)] leading-[1.05] font-light tracking-[-0.045em]">Test the scan &amp; content workflow</h1>
          <p className="max-w-[72ch] text-[15px] leading-relaxed text-muted-foreground">Explore the scans and reports used in your workspace, and preview Content Studio, which is coming soon. Everything here is simulated.</p>
        </div>
        <Button href="/login?next=%2Fportal%2Fscans" variant="secondary">Sign in to your workspace</Button>
      </header>
      <MockScanPanel />
      <Card title="Content workflow (coming soon)" description="Research, draft and review, with a human approval gate.">
        <AgentCanvas title="Workflow canvas" />
      </Card>
      <Card title="Agents (coming soon)" description="Configure output formats, instructions and the specialists in each workflow. Demo agents stay in this browser session and are never saved."
        actions={!editing ? <Button icon={Plus} onClick={() => setEditing({})}>New agent</Button> : null}>
        {editing ? <AgentBuilder brand="demo" formats={Object.values(FORMATS)} blocks={Object.values(BLOCKS)}
          defaultPipelines={DEFAULT_PIPELINES} agent={editing.id ? editing : null}
          onCancel={() => setEditing(null)} onSaved={() => setEditing(null)} onDeleted={() => setEditing(null)}
          onPersist={saveAgent} onRemove={async (id) => setAgents((previous) => previous.filter((agent) => agent.id !== id))} />
          : <div className="grid gap-4 md:grid-cols-2">
              {agents.map((agent) => <Card key={agent.id} className="pb-(--card-spacing)!" title={`${agent.emoji} ${agent.name}`} description={agent.description}
                footer={<Button size="sm" variant="secondary" icon={Pencil} onClick={() => setEditing(agent)}>Configure {agent.name}</Button>}>
                <p>{agentSummary(agent)}</p>
              </Card>)}
            </div>}
      </Card>
    </div>
  </PageFrame>;
}
