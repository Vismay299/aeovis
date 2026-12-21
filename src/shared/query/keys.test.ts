/**
 * F05-AC-04 — the key registry: builder shapes, workspace scoping and
 * `invalidateWorkspace`.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  WORKSPACE_DOMAINS,
  emailKeys,
  onboardingKeys,
  setupKeys,
  exploreKeys,
  invalidateWorkspace,
  isWorkspaceKey,
  keys,
  stableStringify,
} from "./keys.ts";

test("every builder returns its documented shape", () => {
  assert.deepEqual(keys.features("a"), ["features", "a"]);
  assert.deepEqual(keys.overview("a"), ["overview", "a"]);
  assert.deepEqual(keys.gsc("a"), ["gsc", "a"]);
  assert.deepEqual(keys.panel("a"), ["panel", "a", "default"]);
  assert.deepEqual(keys.panel("a", "geo"), ["panel", "a", "geo"]);
  assert.deepEqual(keys.scanStatus("a", "j1"), ["scanStatus", "a", "j1"]);
  assert.deepEqual(keys.jobStatus("a", "j1"), ["jobStatus", "a", "j1"]);
  assert.deepEqual(keys.scanReport("s1"), ["scanReport", "s1"]);
  assert.deepEqual(keys.scanHistory("a", "input"), ["scanHistory", "a", "input"]);
  assert.deepEqual(keys.usage("a", "30d", "UTC"), ["usage", "a", "30d", "UTC"]);
  assert.deepEqual(keys.price("a", "scan", "{}"), ["price", "a", "scan", "{}"]);
  assert.deepEqual(keys.projectContext("a"), ["projectContext", "a"]);
  assert.deepEqual(keys.localBusinesses("a"), ["localBusinesses", "a"]);
  assert.deepEqual(keys.localFetch("a", "f1"), ["localFetch", "a", "f1"]);
  assert.deepEqual(keys.localFetches("a", "b1", "reviews"), ["localFetches", "a", "b1", "reviews"]);
  assert.deepEqual(keys.localGrid("a", "g1"), ["localGrid", "a", "g1"]);
  assert.deepEqual(keys.localGrids("a"), ["localGrids", "a"]);
  assert.deepEqual(keys.localCategories("q"), ["localCategories", "q"]);
  assert.deepEqual(keys.localSerp("a", "input"), ["localSerp", "a", "input"]);
  assert.deepEqual(keys.keywordResearch("a", "input"), ["keywordResearch", "a", "input"]);
  assert.deepEqual(keys.keywordSerp("a", "input"), ["keywordSerp", "a", "input"]);
  assert.deepEqual(keys.savedKeywords("a", "input"), ["savedKeywords", "a", "input"]);
  assert.deepEqual(keys.keywordLocations("a", "US", "shoes"), ["keywordLocations", "a", "US", "shoes"]);
  assert.deepEqual(keys.questions("a"), ["questions", "a"]);
  assert.deepEqual(keys.questionResearchKeywords("a"), ["questionResearchKeywords", "a"]);
  assert.deepEqual(keys.schedule("a"), ["schedule", "a"]);
  assert.deepEqual(keys.reports("a"), ["reports", "a"]);
  assert.deepEqual(keys.report("r1"), ["report", "r1"]);
  assert.deepEqual(keys.reportTemplates("a"), ["reportTemplates", "a"]);
  assert.deepEqual(keys.billing("a"), ["billing", "a"]);
  assert.deepEqual(keys.billingUsage("a", "period"), ["billingUsage", "a", "period"]);
});

test("every workspace-scoped builder puts brandKey second and is a workspace domain", () => {
  const scoped = [
    keys.features("acme"),
    keys.overview("acme"),
    keys.gsc("acme"),
    keys.panel("acme"),
    keys.scanStatus("acme", "j"),
    keys.jobStatus("acme", "j"),
    keys.usage("acme", "30d", "UTC"),
    keys.price("acme", "scan", "{}"),
    keys.projectContext("acme"),
    keys.localBusinesses("acme"),
    keys.localFetch("acme", "f1"),
    keys.localFetches("acme", "b1", "reviews"),
    keys.localGrid("acme", "g1"),
    keys.localGrids("acme"),
    keys.localSerp("acme", "serp-input"),
    keys.keywordResearch("acme", "research-input"),
    keys.keywordSerp("acme", "serp-input"),
    keys.savedKeywords("acme", "saved-input"),
    keys.keywordLocations("acme", "US", "shoes"),
    keys.questions("acme"),
    keys.questionResearchKeywords("acme"),
    keys.schedule("acme"),
    keys.backlinksOverview("acme", "overview-input"),
    keys.backlinksTab("acme", "backlinks", "tab-input"),
    keys.backlinksDomainLinks("acme", "domain-links-input"),
    keys.ahrefsRatings("acme", "ratings-input"),
    keys.backlinkSnapshotTargets("acme"),
    keys.backlinkSnapshots("acme", "example.com", "subdomains"),
    keys.domainOverview("acme", "overview-input"),
    keys.domainKeywords("acme", "keywords-input"),
    keys.domainPages("acme", "pages-input"),
    keys.domainCompetitors("acme", "competitors-input"),
    keys.declaredCompetitors("acme"),
    keys.ga4Connection("acme"),
    keys.ga4Properties("acme"),
    keys.ga4Accounts("acme"),
    keys.ga4Overview("acme", "last_28_days"),
    keys.ga4Report("acme", "landing_pages", "hash"),
    keys.ga4Health("acme"),
    keys.ga4Opportunities("acme", "last_28_days"),
    keys.siteAudits("acme"),
    keys.siteAuditCapabilities("acme"),
    keys.scanHistory("acme", "scan-history-input"),
    keys.rankTrackers("acme"),
    keys.rankTracker("acme", "c1"),
    keys.rankResults("acme", "c1", "compare-hash"),
    keys.rankLatestRun("acme", "c1"),
    keys.rankTrend("acme", "c1", "mobile", 30),
    keys.rankMatrix("acme", "c1", "mobile"),
    keys.rankKeywordHistory("acme", "c1", "k1", 30),
    keys.rankSuggestions("acme", "example.com", 2356),
    keys.setup("acme"),
    keys.explore("acme"),
    keys.reports("acme"),
    keys.reportTemplates("acme"),
    keys.billing("acme"),
    keys.billingUsage("acme", "period"),
  ];
  assert.equal(scoped.length, WORKSPACE_DOMAINS.size);
  for (const key of scoped) {
    assert.equal(key[1], "acme");
    assert.ok(WORKSPACE_DOMAINS.has(key[0]), key[0]);
    assert.equal(isWorkspaceKey(key, "acme"), true, key[0]);
    assert.equal(isWorkspaceKey(key, "other"), false, key[0]);
  }
  assert.equal(WORKSPACE_DOMAINS.has("scanReport"), false);
  assert.equal(WORKSPACE_DOMAINS.has("report"), false);
});

test("F16 workspace key builders are invalidated only for their workspace", async () => {
  const f16KeysFor = (brandKey: string) => [
    keys.backlinksOverview(brandKey, "overview-input"),
    keys.backlinksTab(brandKey, "backlinks", "tab-input"),
    keys.backlinksDomainLinks(brandKey, "domain-links-input"),
    keys.ahrefsRatings(brandKey, "ratings-input"),
    keys.backlinkSnapshotTargets(brandKey),
    keys.backlinkSnapshots(brandKey, "example.com", "subdomains"),
  ];

  const f16Keys = f16KeysFor("acme");
  assert.deepEqual(f16Keys, [
    ["backlinksOverview", "acme", "overview-input"],
    ["backlinksTab", "acme", "backlinks", "tab-input"],
    ["backlinksDomainLinks", "acme", "domain-links-input"],
    ["ahrefsRatings", "acme", "ratings-input"],
    ["backlinkSnapshotTargets", "acme"],
    ["backlinkSnapshots", "acme", "example.com", "subdomains"],
  ]);

  const filters: Array<{
    predicate(q: { queryKey: readonly unknown[] }): boolean;
  }> = [];
  const client = {
    invalidateQueries: async (f: (typeof filters)[number]) => {
      filters.push(f);
    },
  };
  await invalidateWorkspace(client, "acme");
  const matches = (queryKey: readonly unknown[]) =>
    filters[0].predicate({ queryKey });

  for (const key of f16Keys) {
    assert.ok(WORKSPACE_DOMAINS.has(key[0]), key[0]);
    assert.equal(matches(key), true, key[0]);
  }
  for (const key of f16KeysFor("other")) {
    assert.equal(matches(key), false, key[0]);
  }
});

test("isWorkspaceKey matches only the right workspace and never an id-addressed record", () => {
  assert.equal(isWorkspaceKey(["overview", "a"], "a"), true);
  assert.equal(isWorkspaceKey(["overview", "b"], "a"), false);
  assert.equal(isWorkspaceKey(["scanReport", "x"], "x"), false);
  assert.equal(isWorkspaceKey([], "a"), false);
  assert.equal(isWorkspaceKey(["unknownDomain", "a"], "a"), false);
  assert.equal(isWorkspaceKey([42, "a"], "a"), false);
});

test("invalidateWorkspace passes a predicate matching only that workspace's keys", async () => {
  const filters: Array<{
    predicate(q: { queryKey: readonly unknown[] }): boolean;
  }> = [];
  const client = {
    invalidateQueries: async (f: (typeof filters)[number]) => {
      filters.push(f);
    },
  };
  await invalidateWorkspace(client, "a");
  assert.equal(filters.length, 1);
  const matches = (queryKey: readonly unknown[]) =>
    filters[0].predicate({ queryKey });
  assert.equal(matches(keys.overview("a")), true);
  assert.equal(matches(keys.panel("a", "geo")), true);
  assert.equal(matches(keys.scanStatus("a", "j")), true);
  assert.equal(matches(keys.keywordResearch("a", "input")), true);
  assert.equal(matches(keys.keywordSerp("a", "input")), true);
  assert.equal(matches(keys.savedKeywords("a", "input")), true);
  assert.equal(matches(keys.keywordLocations("a", "US", "shoes")), true);
  assert.equal(matches(keys.questions("a")), true);
  assert.equal(matches(keys.questionResearchKeywords("a")), true);
  assert.equal(matches(keys.overview("b")), false);
  assert.equal(matches(keys.gsc("b")), false);
  assert.equal(matches(keys.keywordResearch("b", "input")), false);
  assert.equal(matches(keys.keywordSerp("b", "input")), false);
  assert.equal(matches(keys.savedKeywords("b", "input")), false);
  assert.equal(matches(keys.keywordLocations("b", "US", "shoes")), false);
  assert.equal(matches(keys.questions("b")), false);
  assert.equal(matches(keys.questionResearchKeywords("b")), false);
  assert.equal(matches(keys.scanReport("a")), false);
});

test("stableStringify sorts object keys at every depth", () => {
  assert.equal(
    stableStringify({ b: 1, a: { d: 1, c: 2 } }),
    '{"a":{"c":2,"d":1},"b":1}',
  );
  assert.equal(
    stableStringify({ z: [{ y: 1, x: 2 }], a: null }),
    '{"a":null,"z":[{"x":2,"y":1}]}',
  );
  assert.equal(stableStringify([3, 1, 2]), "[3,1,2]");
  assert.equal(stableStringify("s"), '"s"');
  assert.equal(stableStringify(null), "null");
});

test("stableStringify serialises toJSON values (a Date) instead of emptying them", () => {
  assert.equal(
    stableStringify({ since: new Date("2026-01-01T00:00:00.000Z") }),
    '{"since":"2026-01-01T00:00:00.000Z"}',
  );
  assert.notEqual(
    stableStringify({ since: new Date("2026-01-01T00:00:00.000Z") }),
    stableStringify({ since: new Date("2026-06-01T00:00:00.000Z") }),
  );
  assert.equal(
    stableStringify({ v: { toJSON: () => ({ b: 1, a: 2 }) } }),
    '{"v":{"a":2,"b":1}}',
  );
});

test("stableStringify gives the same string whatever the key insertion order", () => {
  assert.equal(
    stableStringify({ a: 1, b: { c: 1, d: 2 } }),
    stableStringify({ b: { d: 2, c: 1 }, a: 1 }),
  );
});

test("F18 site-audit keys: workspace list is scoped, audit reads are id-addressed", () => {
  assert.deepEqual(keys.siteAudits("a"), ["siteAudits", "a"]);
  assert.deepEqual(keys.siteAuditCapabilities("a"), [
    "siteAuditCapabilities",
    "a",
  ]);
  assert.deepEqual(keys.siteAudit("u1"), ["siteAudit", "u1"]);
  assert.deepEqual(keys.siteAuditFeed("u1"), ["siteAuditFeed", "u1"]);
  assert.deepEqual(keys.siteAuditSummary("u1"), ["siteAuditSummary", "u1"]);
  assert.deepEqual(keys.siteAuditIssues("u1", "missing-h1", 100), [
    "siteAuditIssues",
    "u1",
    "missing-h1",
    100,
  ]);
  assert.deepEqual(keys.siteAuditPages("u1", '{"q":""}'), [
    "siteAuditPages",
    "u1",
    '{"q":""}',
  ]);
  assert.deepEqual(keys.siteAuditPerformance("u1"), [
    "siteAuditPerformance",
    "u1",
  ]);
  assert.deepEqual(keys.siteAuditLighthouse("r1"), [
    "siteAuditLighthouse",
    "r1",
  ]);
  assert.deepEqual(keys.siteAuditCompare("a", "b"), [
    "siteAuditCompare",
    "a",
    "b",
  ]);
  assert.equal(isWorkspaceKey(keys.siteAudit("u1"), "u1"), false);
  assert.equal(isWorkspaceKey(keys.siteAuditIssues("u1", "t", 0), "u1"), false);
});

test("F25 email preferences key is user-level, never workspace-scoped", () => {
  assert.deepEqual(emailKeys.preferences(), ["emailPreferences"]);
  assert.equal(WORKSPACE_DOMAINS.has("emailPreferences"), false);
  assert.equal(isWorkspaceKey(emailKeys.preferences(), "acme"), false);
});

test("F27 onboarding and setup keys: onboarding is user-level, setup is workspace-scoped", () => {
  assert.deepEqual(onboardingKeys.state("s1", "example.com"), ["onboarding", "s1", "example.com"]);
  assert.deepEqual(onboardingKeys.state(), ["onboarding", "", ""]);
  assert.equal(WORKSPACE_DOMAINS.has("onboarding"), false);
  assert.equal(isWorkspaceKey(onboardingKeys.state(), "acme"), false);

  assert.deepEqual(setupKeys.activation("acme"), ["setup", "acme"]);
  assert.equal(WORKSPACE_DOMAINS.has("setup"), true);
  assert.equal(isWorkspaceKey(setupKeys.activation("acme"), "acme"), true);
  assert.equal(isWorkspaceKey(setupKeys.activation("acme"), "other"), false);
});

test("F11 exploreKeys: builder shapes and workspace scoping", () => {
  assert.deepEqual(exploreKeys.runs("acme"), ["explore", "acme", "runs"]);
  assert.deepEqual(exploreKeys.run("acme", "r1"), ["explore", "acme", "run", "r1"]);
  assert.equal(WORKSPACE_DOMAINS.has("explore"), true);
  assert.equal(isWorkspaceKey(exploreKeys.runs("acme"), "acme"), true);
  assert.equal(isWorkspaceKey(exploreKeys.run("acme", "r1"), "acme"), true);
  assert.equal(isWorkspaceKey(exploreKeys.run("acme", "r1"), "other"), false);
});

test("F18 phase 9 crawler-access key is scoped to its workspace", () => {
  assert.deepEqual(keys.siteAuditCrawlerAccess("acme"), [
    "siteAuditCrawlerAccess",
    "acme",
  ]);
  assert.notDeepEqual(
    keys.siteAuditCrawlerAccess("acme"),
    keys.siteAuditCrawlerAccess("other"),
  );
});
