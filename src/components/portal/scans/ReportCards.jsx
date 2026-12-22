"use client";

import { useId, useMemo, useState } from "react";
import { ChevronRight, Search } from "lucide-react";
import { Badge, Button, Card, EmptyState, ProgressBar, formatPct } from "../ui";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { MarkdownAnswer } from "@/components/app/markdown/MarkdownAnswer";
import {
  answerSources,
  cleanAnswerText,
  engineLabel,
  engineOptions,
  finiteNumber,
  groupQuestions,
  questionHasAnswer,
  questionNamesBrand,
  readCompetitors,
  readEngineScores,
  engineMetricReading,
} from "./reportData";
import { QuestionHistoryLink } from "@/components/portal/questions/history/QuestionHistoryLink";

/** One row per engine with its measured visibility. */
export function EngineScoresCard({ engineScores, engines, terminalOutcome }) {
  const rows = readEngineScores(engineScores, engines);
  if (!rows.length) return null;
  return (
    <Card title="By engine" description="How often collected answers named your brand. Model API answers can differ from consumer apps.">
      <ul className="space-y-4">
        {rows.map((row) => {
          const summary = Array.isArray(engines) ? engines.find((entry) => (entry.engine || entry.name) === row.name) : engines?.[row.name];
          const reading=engineMetricReading(summary,row.pct);
          const incomplete = reading.incomplete;
          const partial = incomplete || Number(summary?.errored_queries) > 0;
          const smallSample = reading.legacy && summary?.insufficient_sample === true;
          const score = reading.legacy && incomplete ? null : reading.pct;
          const disposition=terminalOutcome?.engines?.find(engine=>engine.name===row.name);
          const isAio=row.name==="aio" || row.name==="google_ai_overview";
          return (
          <li key={row.name} className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="min-w-0 truncate font-medium text-foreground">{engineLabel(row.name)}</span>
              <span className="shrink-0 font-medium tabular-nums text-foreground">{formatPct(score)}</span>
            </div>
            <ProgressBar value={score} size="sm" label={`${engineLabel(row.name)} score`} />
            <div className="space-y-1 text-xs leading-relaxed text-muted-foreground empty:hidden">
          {reading.note && !(isAio && disposition && !(disposition.answered > 0)) ? <p role="status">{reading.note}{reading.exploratory!=null ? ` Exploratory reading: ${reading.exploratory}% (${reading.numerator} of ${reading.denominator} eligible observations); headline withheld.` : ""}</p> : null}
          {isAio && disposition ? <p role="status">AI Overview shown on {disposition.answered ?? 0} of {disposition.valid ?? 0} valid Google searches{disposition.failed>0 ? ` · ${disposition.failed} searches could not be collected` : ""}. A search without an Overview is a measured result, not a collection gap.</p> : null}
          {!isAio && disposition?.valid_no_aio>0 ? <p>Searches where Google showed no AI Overview: {disposition.valid_no_aio}.</p> : null}
          {disposition?.not_attempted>0 ? <p>{disposition.not_attempted} planned observations were not attempted.</p> : null}
          {partial && !(isAio && disposition) ? <p role="status">{incomplete && score===null ? "Collection incomplete" : "Partial collection"} · {summary.non_branded_with_answer ?? "—"} of {summary.non_branded_queries ?? "—"} questions answered · {summary.errored_queries ?? "—"} collection errors.{incomplete && score===null ? " Visibility is not assessed for this engine." : ""}</p> : null}
          {smallSample ? <p role="status">Limited scoring sample · {summary.eliciting_queries ?? "—"} answers named a tracked brand. {score === null ? "Visibility is not assessed for this engine." : "Treat this score as low confidence."}</p> : null}
            </div>
          </li>
        ); })}
      </ul>
    </Card>
  );
}

/** Ranked "who the engines named instead of you". Renders nothing when there is no roster. */
export function CompetitorsCard({ competitors, engines, brand }) {
  const { rows, hasCounts } = useMemo(
    () => readCompetitors({ competitors, engines, brand }),
    [competitors, engines, brand],
  );
  if (!rows.length) return null;

  const max = hasCounts ? Math.max(1, ...rows.map((row) => row.count ?? 0)) : 1;
  return (
    <Card title="Competitors" description="Brands the engines named instead of you.">
      <ul className="space-y-4">
        {rows.map((row) => {
          const count = finiteNumber(row.count);
          const width = count === null ? 0 : Math.round((count / max) * 100);
          return (
            <li key={row.name} className="space-y-1.5">
              <div className="flex items-baseline justify-between gap-3 text-sm">
                <span className={`flex min-w-0 items-center gap-1.5 ${row.isBrand ? "font-semibold" : "font-medium"} text-foreground`}>
                  <span className="truncate">{row.name}</span>
                  {row.isBrand ? <Badge tone="brand">You</Badge> : null}
                </span>
                <span className={`shrink-0 tabular-nums ${count === null ? "text-muted-foreground" : "text-foreground"}`}>
                  {count === null ? "—" : `${count} ${count === 1 ? "mention" : "mentions"}`}
                </span>
              </div>
              {hasCounts ? (
                <div
                  className="relative h-1.5 overflow-hidden rounded-full bg-muted"
                  role="img"
                  aria-label={count === null ? `${row.name}: no count recorded` : `${row.name}: ${count} ${count === 1 ? "mention" : "mentions"}`}
                >
                  <span
                    className={`absolute inset-0 origin-left rounded-full transition-transform duration-500 ease-out motion-reduce:transition-none ${row.isBrand ? "bg-(--chart-you)" : "bg-(--chart-rival-1)"}`}
                    style={{ transform: `scaleX(${width / 100})` }}
                  />
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
      {!hasCounts ? <p className="mt-4 text-xs text-muted-foreground">Mention counts were not recorded for this scan.</p> : null}
    </Card>
  );
}

const SOURCES_SHOWN = 5;

/** Stored raw captures this answer can open, as evidence-route links. */
function captureLinks(row, brandKey) {
  const raw = row.raw || {};
  const captures = Array.isArray(raw.evidence_captures) ? raw.evidence_captures : [];
  if (!brandKey || typeof raw.observation_id !== "string" || typeof raw.attempt_id !== "string") return [];
  return captures.flatMap((capture, index) =>
    capture && capture.state === "stored"
      ? [{
        index,
        href: `/api/customer/measurement/evidence?brand_key=${encodeURIComponent(brandKey)}&observation=${encodeURIComponent(raw.observation_id)}&attempt=${encodeURIComponent(raw.attempt_id)}&index=${index}`,
      }]
      : [],
  );
}

/** A compact, linked list of the pages an answer cited, plus its stored raw capture. */
function AnswerSources({ row, brandKey }) {
  const [showAll, setShowAll] = useState(false);
  const sources = answerSources(row.raw);
  const captures = captureLinks(row, brandKey);
  if (!sources.length && !captures.length) return null;
  const shown = showAll ? sources : sources.slice(0, SOURCES_SHOWN);
  const hidden = sources.length - shown.length;
  return (
    <div className="space-y-1.5 border-t border-border pt-2">
      {sources.length ? (
        <>
          <p className="text-xs font-medium text-muted-foreground">Sources ({sources.length})</p>
          <ol className="space-y-1">
            {shown.map((source, index) => (
              <li key={source.url} className="flex min-w-0 items-baseline gap-2 text-xs">
                <span className="w-4 shrink-0 text-right tabular-nums text-muted-foreground">{index + 1}.</span>
                <a
                  href={source.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={source.title || source.url}
                  className="min-w-0 truncate font-medium text-foreground underline-offset-2 hover:text-primary hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  {source.title || source.domain}
                  <span className="sr-only"> (opens in a new tab)</span>
                </a>
                {source.title && source.domain ? <span className="shrink-0 text-muted-foreground">{source.domain}</span> : null}
              </li>
            ))}
          </ol>
          {hidden > 0 || showAll ? (
            <button
              type="button"
              className="text-xs font-medium text-primary hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              aria-expanded={showAll}
              onClick={() => setShowAll((value) => !value)}
            >
              {showAll ? "Show fewer sources" : `Show ${hidden} more ${hidden === 1 ? "source" : "sources"}`}
            </button>
          ) : null}
        </>
      ) : null}
      {captures.length ? (
        <p className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {captures.map((capture) => (
            <a
              key={capture.index}
              href={capture.href}
              target="_blank"
              rel="noopener noreferrer"
              className="font-medium text-primary hover:underline focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {captures.length > 1 ? `Raw capture ${capture.index + 1}` : "Raw capture"}
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          ))}
        </p>
      ) : null}
    </div>
  );
}

function AnswerBlock({ row, brandKey }) {
  const failed = Boolean(row.raw?.error);
  const markdown = typeof row.raw?.answer_markdown === "string" && row.raw.answer_markdown.trim() ? row.raw.answer_markdown : "";
  const text = typeof row.answer_text === "string" && row.answer_text.trim() ? cleanAnswerText(row.answer_text) : "";
  const position = finiteNumber(row.position);
  return (
    <div className="space-y-2 rounded-md bg-muted/50 p-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-foreground">{engineLabel(row.engine)}</span>
        {row.raw?.measurement_method === "consumer_capture" ? (
          <Badge title="Captured from the consumer app through DataForSEO.">Consumer app</Badge>
        ) : null}
        {row.raw?.measurement_method === "model_api" ? <Badge>Model API</Badge> : null}
        {!failed && row.answered === true && position !== null ? <Badge>#{position}</Badge> : null}
        {!failed && row.answered === true && row.brand_cited ? <Badge tone="brand">Cited</Badge> : null}
      </div>
      {failed ? (
        <p className="leading-relaxed text-muted-foreground">Collection failed. This answer was not measured.</p>
      ) : markdown ? (
        <div className="break-words text-foreground">
          <MarkdownAnswer text={markdown} collapse />
        </div>
      ) : text ? (
        <p className="whitespace-pre-line break-words leading-relaxed text-foreground">{text}</p>
      ) : (
        <p className="leading-relaxed text-muted-foreground">
          {row.answered === false ? "The engine did not return an answer." : "No answer text was recorded."}
        </p>
      )}
      {failed ? null : <AnswerSources row={row} brandKey={brandKey} />}
    </div>
  );
}

/** One badge per engine, plus Cited and #position for the rows that carry them. */
function EngineBadges({ rows }) {
  return rows.flatMap((row, index) => {
    const label = engineLabel(row.engine);
    const key = `${row.engine || "engine"}-${index}`;
    if (row.raw?.error) return [<Badge key={`${key}-status`} tone="warn">{label}: Collection failed</Badge>];
    const position = finiteNumber(row.position);
    const badges = [
      row.answered === false
        ? <Badge key={`${key}-status`}>{label}: No answer</Badge>
        : (
          <Badge key={`${key}-status`} tone={row.mentioned === true ? "good" : "neutral"}>
            {label}: {row.mentioned === true ? "Mentioned" : "Not mentioned"}
          </Badge>
        ),
    ];
    if (row.brand_cited === true) badges.push(<Badge key={`${key}-cited`} tone="brand">Cited</Badge>);
    if (position !== null) badges.push(<Badge key={`${key}-pos`}>#{position}</Badge>);
    return badges;
  });
}

function QuestionRow({ question, engine, questionIdByQuery, scanId, brandKey, canDraft = true }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const rows = engine === "all" ? question.rows : question.rows.filter((row) => row.engine === engine);
  const missing = (question.missing || []).filter((name) => engine === "all" || name === engine);
  const normalizedKey = (question.query || "").trim().toLowerCase();
  const linkedQuestionId = questionIdByQuery ? questionIdByQuery[normalizedKey] : undefined;

  return (
    <li className="overflow-hidden rounded-lg border border-border bg-card">
      <button
        type="button"
        className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-2 p-4 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-3 focus-visible:ring-inset focus-visible:ring-ring/50 sm:grid-cols-[minmax(0,1fr)_auto_auto]"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="col-start-1 row-start-1 min-w-0 break-words font-medium text-foreground">{question.query}</span>
        <span className="col-span-2 col-start-1 row-start-2 flex flex-wrap items-center gap-1.5 sm:col-span-1 sm:col-start-2 sm:row-start-1 sm:max-w-sm sm:justify-end">
          <EngineBadges rows={rows} />
          {missing.length ? <span className="text-xs text-muted-foreground">{missing.length === 1 ? "1 engine not collected" : `${missing.length} engines not collected`}</span> : null}
        </span>
        <span className={`col-start-2 row-start-1 pt-0.5 text-muted-foreground transition-transform duration-200 motion-reduce:transition-none sm:col-start-3${open ? " rotate-90" : ""}`} aria-hidden="true"><ChevronRight className="size-4 shrink-0" /></span>
      </button>
      {open ? (
        <div id={id} className="space-y-3 border-t border-border bg-card p-4">
          {linkedQuestionId ? (
            <div>
              <QuestionHistoryLink questionId={linkedQuestionId} fromScan={scanId} />
            </div>
          ) : null}
          {canDraft && rows.some((row) => row.answered === true && !row.raw?.error && row.mentioned === false && row.brand_cited !== true) ? <a href={`/portal/content?new=1&topic=${encodeURIComponent(question.query)}`} className="inline-flex text-xs font-medium text-primary hover:underline">Create content for this gap &rarr;</a> : null}
          {rows.map((row, index) => (
            <AnswerBlock key={`${row.id || row.engine || "row"}-${index}`} row={row} brandKey={brandKey} />
          ))}
          {missing.length ? <p role="status" className="text-xs text-muted-foreground">Not collected: {missing.map(engineLabel).join(", ")}. This question was planned for these engines, but no provider answer was recorded (not attempted, or blocked before a request). It is not a measured absence.</p> : null}
        </div>
      ) : null}
    </li>
  );
}

/** Questions grouped by text, with tabs, search and an engine filter. */
export function QuestionsCard({ results, planned, filters: externalFilters, onFiltersChange, questionIdByQuery, scanId, brandKey, canDraft = true }) {
  const [internalView, setInternalView] = useState("all");
  const [internalSearch, setInternalSearch] = useState("");
  const [internalEngine, setInternalEngine] = useState("all");
  const searchId = useId();
  const engineId = useId();

  const view = externalFilters ? externalFilters.view : internalView;
  const search = externalFilters ? externalFilters.search : internalSearch;
  const engine = externalFilters ? externalFilters.engine : internalEngine;

  const setView = (v) => {
    if (onFiltersChange) onFiltersChange({ view: v });
    else setInternalView(v);
  };
  const setSearch = (s) => {
    if (onFiltersChange) onFiltersChange({ search: s });
    else setInternalSearch(s);
  };
  const setEngine = (e) => {
    if (onFiltersChange) onFiltersChange({ engine: e });
    else setInternalEngine(e);
  };

  const questions = useMemo(() => groupQuestions(results, planned), [results, planned]);
  const engines = useMemo(() => engineOptions(results, planned), [results, planned]);
  const engineItems = useMemo(() => [{ value: "all", label: "All engines" }, ...engines], [engines]);

  const scoped = useMemo(
    () => (engine === "all" ? questions : questions.filter((q) => q.rows.some((row) => row.engine === engine) || q.missing.includes(engine))),
    [questions, engine],
  );
  const naming = scoped.filter((q) => questionNamesBrand(q, engine));
  const notNaming = scoped.filter((q) => questionHasAnswer(q, engine) && !questionNamesBrand(q, engine));
  const noAnswers = scoped.filter((q) => !questionHasAnswer(q, engine));

  const needle = (search || "").trim().toLowerCase();
  const visible = (view === "naming" ? naming : view === "missing" ? notNaming : view === "unanswered" ? noAnswers : scoped)
    .filter((q) => !needle || q.query.toLowerCase().includes(needle));

  const tabs = [
    { value: "all", label: "All", count: scoped.length },
    { value: "naming", label: "Naming you", count: naming.length },
    { value: "missing", label: "Not naming you", count: notNaming.length },
    { value: "unanswered", label: "No answers", count: noAnswers.length },
  ];

  const clear = () => {
    if (onFiltersChange) {
      onFiltersChange({ view: "all", engine: "all" });
      onFiltersChange({ search: "" });
    } else {
      setInternalSearch("");
      setInternalView("all");
      setInternalEngine("all");
    }
  };

  return (
    <Card title="Questions" description="Each buyer question, and what every engine answered." flush>
      {questions.length === 0 ? (
        <div className="px-4">
          <EmptyState title="No questions were recorded">
            This scan did not store any answers to show.
          </EmptyState>
        </div>
      ) : (
        <>
          <div className="flex flex-col gap-3 border-b border-border px-4 pb-4 lg:flex-row lg:items-center lg:justify-between">
            {/* At narrow widths the tab strip scrolls rather than clipping a tab. */}
            <div className="-mx-1 min-w-0 overflow-x-auto px-1 pb-0.5">
              <Tabs value={view} onValueChange={(value) => setView(value)}>
                <TabsList aria-label="Filter questions">
                  {tabs.map((tab) => (
                    <TabsTrigger key={tab.value} value={tab.value} className="flex-none px-2.5">
                      {tab.label}
                      <span className="text-xs tabular-nums text-muted-foreground">{tab.count}</span>
                    </TabsTrigger>
                  ))}
                </TabsList>
              </Tabs>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="relative w-full sm:w-64">
                <label htmlFor={searchId} className="sr-only">Search questions</label>
                <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                <Input
                  id={searchId}
                  type="search"
                  className="pl-9"
                  placeholder="Search questions"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </div>
              {engines.length ? (
                <Select value={engine} items={engineItems} onValueChange={(value) => setEngine(value ?? "all")}>
                  <SelectTrigger id={engineId} aria-label="Engine" className="w-full sm:w-52">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {engineItems.map((option) => (
                      <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : null}
            </div>
          </div>

          {visible.length === 0 ? (
            <div className="px-4">
              <EmptyState
                title="No questions match these filters"
                action={<Button variant="secondary" size="sm" onClick={clear}>Clear filters</Button>}
              />
            </div>
          ) : (
            <ul className="space-y-2 px-4">
              {visible.map((question) => (
                <QuestionRow
                  key={question.query}
                  question={question}
                  engine={engine}
                  canDraft={canDraft}
                  questionIdByQuery={questionIdByQuery}
                  scanId={scanId}
                  brandKey={brandKey}
                />
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}
