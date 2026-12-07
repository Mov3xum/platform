/**
 * Mätning av chattens svar mot ett facit — ren och IO-fri (enhetstestad i
 * chat-eval.test.ts, körs av scripts/chat-eval.mjs).
 *
 * Varje fall är en eller flera turer i EN tråd med förväntningar per tur:
 * vilka verktyg som ska (eller inte får) användas, vad svaret ska innehålla,
 * vilket tal det ska ange, om källor eller en fil ska finnas och hur lång tid
 * turen får ta. Samma fall körs före och efter en ändring av prompt, modell
 * eller motor, och resultaten jämförs — i stället för att gissa om det blev
 * bättre.
 *
 * Medvetet fri från `server-only`, PocketBase och `@/`-importer.
 */

export interface ChatEvalExpect {
  /** Alla dessa verktyg ska ha körts i turen. */
  tools?: string[];
  /** Minst ett av dessa verktyg ska ha körts. */
  tools_any?: string[];
  /** Inget av dessa verktyg får ha körts. */
  forbid_tools?: string[];
  /** Svaret ska innehålla alla dessa (skiftlägesokänsligt). */
  include?: string[];
  /** Svaret ska innehålla minst ett av dessa. */
  include_any?: string[];
  /** Svaret får inte innehålla något av dessa. */
  exclude?: string[];
  /** Svaret ska ange det här talet (± tolerance). */
  number?: { value: number; tolerance?: number };
  /** Högst så här många verktygssteg. */
  max_steps?: number;
  /** Webbkällor ska (true) eller får inte (false) finnas under svaret. */
  sources?: boolean;
  /** Filer av dessa typer ska ha skapats (pptx, xlsx, docx, pdf). */
  files?: string[];
  /** Inga skrivningar får ha misslyckats (kvittona). Standard: true. */
  writes_ok?: boolean;
  /** Turen får ta högst så här många sekunder. */
  max_seconds?: number;
}

export interface ChatEvalTurn {
  prompt: string;
  /** Slå på webbsökning för turen. */
  web?: boolean;
  expect?: ChatEvalExpect;
  /** Kriterier i klartext som en granskarmodell bedömer (valfritt). */
  rubric?: string;
}

export interface ChatEvalCase {
  id: string;
  turns: ChatEvalTurn[];
  /** Fri etikett för gruppering i rapporten (t.ex. "data", "webb", "dokument"). */
  tag?: string;
}

/** Det körningen observerade för en tur (ur strömmens slutmeddelande). */
export interface ChatEvalObserved {
  text: string;
  tools: Array<{ tool: string; ok?: boolean }>;
  sources: number;
  files: string[];
  failedWrites: number;
  seconds: number;
  model?: string;
  tokensIn?: number;
  tokensOut?: number;
  /** Fel från servern — turen gav inget svar. */
  error?: string;
  /** Granskarmodellens utslag på `rubric` (saknas = inte bedömt). */
  rubric?: { pass: boolean; feedback: string };
}

export interface ChatEvalCheck {
  name: string;
  pass: boolean;
  detail?: string;
}

export interface ChatEvalTurnResult {
  checks: ChatEvalCheck[];
  pass: boolean;
  /** Andel godkända kontroller (0–1). */
  score: number;
}

/** Läser ett fall ur en JSONL-rad. Kastar med radens fel i klartext. */
export function parseChatEvalCase(raw: unknown): ChatEvalCase {
  if (!raw || typeof raw !== 'object') throw new Error('Raden är inte ett objekt.');
  const r = raw as Record<string, unknown>;
  const id = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : '';
  if (!id) throw new Error('Fallet saknar id.');
  const turnsRaw: unknown[] = Array.isArray(r.turns)
    ? r.turns
    : typeof r.prompt === 'string'
      ? [{ prompt: r.prompt, web: r.web, expect: r.expect, rubric: r.rubric }]
      : [];
  const turns: ChatEvalTurn[] = [];
  for (const t of turnsRaw) {
    if (!t || typeof t !== 'object') continue;
    const o = t as Record<string, unknown>;
    if (typeof o.prompt !== 'string' || !o.prompt.trim()) throw new Error(`${id}: en tur saknar prompt.`);
    turns.push({
      prompt: o.prompt,
      web: o.web === true,
      expect: o.expect && typeof o.expect === 'object' ? (o.expect as ChatEvalExpect) : undefined,
      rubric: typeof o.rubric === 'string' && o.rubric.trim() ? o.rubric : undefined
    });
  }
  if (turns.length === 0) throw new Error(`${id}: inga turer.`);
  return { id, turns, tag: typeof r.tag === 'string' ? r.tag : undefined };
}

/**
 * Tal i en svensk text: "1 240,5", "23", "3,5 %", "1.240". Mellanslag och
 * hårt mellanslag är tusentalsavgränsare, komma är decimaltecken; en punkt
 * följd av exakt tre siffror läses som tusentalsavgränsare.
 */
export function numbersInText(text: string): number[] {
  const out: number[] = [];
  const re = /-?\d{1,3}(?:[   .]\d{3})+(?:,\d+)?|-?\d+(?:[.,]\d+)?/g;
  for (const m of text.matchAll(re)) {
    let raw = m[0].replace(/[   ]/g, '');
    if (/^-?\d{1,3}(?:\.\d{3})+(?:,\d+)?$/.test(raw)) raw = raw.replace(/\./g, '');
    const n = Number(raw.replace(',', '.'));
    if (Number.isFinite(n)) out.push(n);
  }
  return out;
}

const has = (text: string, needle: string) => text.toLowerCase().includes(needle.toLowerCase());

/** Bedömer en tur mot dess förväntningar. Utan förväntningar: bara "gav ett svar". */
export function gradeChatTurn(turn: ChatEvalTurn, seen: ChatEvalObserved): ChatEvalTurnResult {
  const checks: ChatEvalCheck[] = [];
  const add = (name: string, pass: boolean, detail?: string) => checks.push({ name, pass, detail });

  add('gav ett svar', !seen.error && seen.text.trim().length > 0, seen.error);
  const e = turn.expect ?? {};
  const used = new Set(seen.tools.map((t) => t.tool));

  for (const t of e.tools ?? []) add(`verktyg: ${t}`, used.has(t), used.has(t) ? undefined : `körde ${[...used].join(', ') || 'inga verktyg'}`);
  if (e.tools_any && e.tools_any.length > 0) {
    add(`något av: ${e.tools_any.join(', ')}`, e.tools_any.some((t) => used.has(t)));
  }
  for (const t of e.forbid_tools ?? []) add(`inte verktyg: ${t}`, !used.has(t));
  for (const s of e.include ?? []) add(`innehåller "${s}"`, has(seen.text, s));
  if (e.include_any && e.include_any.length > 0) {
    add(`innehåller något av: ${e.include_any.join(' | ')}`, e.include_any.some((s) => has(seen.text, s)));
  }
  for (const s of e.exclude ?? []) add(`innehåller inte "${s}"`, !has(seen.text, s));
  if (e.number) {
    const tol = e.number.tolerance ?? 0;
    const found = numbersInText(seen.text);
    const hit = found.some((n) => Math.abs(n - e.number!.value) <= tol);
    add(`anger talet ${e.number.value}${tol ? ` ± ${tol}` : ''}`, hit, hit ? undefined : `tal i svaret: ${found.slice(0, 8).join(', ') || 'inga'}`);
  }
  if (typeof e.max_steps === 'number') {
    add(`högst ${e.max_steps} steg`, seen.tools.length <= e.max_steps, `${seen.tools.length} steg`);
  }
  if (typeof e.sources === 'boolean') {
    add(e.sources ? 'har källor' : 'har inga källor', e.sources ? seen.sources > 0 : seen.sources === 0, `${seen.sources} källor`);
  }
  for (const f of e.files ?? []) add(`skapade ${f}`, seen.files.includes(f), `filer: ${seen.files.join(', ') || 'inga'}`);
  if (e.writes_ok !== false && seen.failedWrites > 0) {
    add('inga misslyckade skrivningar', false, `${seen.failedWrites} misslyckades`);
  }
  if (typeof e.max_seconds === 'number') {
    add(`högst ${e.max_seconds} s`, seen.seconds <= e.max_seconds, `${seen.seconds.toFixed(1)} s`);
  }
  if (turn.rubric && seen.rubric) add('uppfyller kriterierna', seen.rubric.pass, seen.rubric.feedback);

  const passed = checks.filter((c) => c.pass).length;
  return { checks, pass: passed === checks.length, score: checks.length ? passed / checks.length : 0 };
}

export interface ChatEvalCaseResult {
  id: string;
  tag?: string;
  pass: boolean;
  score: number;
  seconds: number;
  tokens: number;
  turns: Array<ChatEvalTurnResult & { model?: string }>;
}

export function gradeChatCase(testCase: ChatEvalCase, observed: ChatEvalObserved[]): ChatEvalCaseResult {
  const turns = testCase.turns.map((turn, i) => {
    const seen: ChatEvalObserved =
      observed[i] ??
      ({ text: '', tools: [], sources: 0, files: [], failedWrites: 0, seconds: 0, error: 'Turen kördes inte.' } as ChatEvalObserved);
    return { ...gradeChatTurn(turn, seen), model: seen.model };
  });
  const sum = (f: (o: ChatEvalObserved) => number) => observed.reduce((a, o) => a + f(o), 0);
  return {
    id: testCase.id,
    tag: testCase.tag,
    pass: turns.every((t) => t.pass),
    score: turns.reduce((a, t) => a + t.score, 0) / turns.length,
    seconds: sum((o) => o.seconds),
    tokens: sum((o) => (o.tokensIn ?? 0) + (o.tokensOut ?? 0)),
    turns
  };
}

export interface ChatEvalSummary {
  cases: number;
  passed: number;
  passRate: number;
  meanScore: number;
  meanSeconds: number;
  meanTokens: number;
  /** Kontroller som föll, flest först. */
  failures: Array<{ name: string; count: number }>;
}

export function summarizeChatEval(results: ChatEvalCaseResult[]): ChatEvalSummary {
  const n = results.length || 1;
  const fails = new Map<string, number>();
  for (const r of results) {
    for (const t of r.turns) {
      for (const c of t.checks) if (!c.pass) fails.set(c.name, (fails.get(c.name) ?? 0) + 1);
    }
  }
  const passed = results.filter((r) => r.pass).length;
  return {
    cases: results.length,
    passed,
    passRate: passed / n,
    meanScore: results.reduce((a, r) => a + r.score, 0) / n,
    meanSeconds: results.reduce((a, r) => a + r.seconds, 0) / n,
    meanTokens: results.reduce((a, r) => a + r.tokens, 0) / n,
    failures: [...fails.entries()].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count)
  };
}

/** Fall som bytt utfall mellan två körningar (före → efter). */
export function compareChatEval(
  before: ChatEvalCaseResult[],
  after: ChatEvalCaseResult[]
): { fixed: string[]; broken: string[] } {
  const prev = new Map(before.map((r) => [r.id, r.pass]));
  const fixed: string[] = [];
  const broken: string[] = [];
  for (const r of after) {
    const was = prev.get(r.id);
    if (was === undefined || was === r.pass) continue;
    (r.pass ? fixed : broken).push(r.id);
  }
  return { fixed, broken };
}

/** Plockar det som ska bedömas ur trådens sista assistentmeddelande. */
export function observeFromMessage(
  message: Record<string, unknown> | undefined,
  seconds: number,
  error?: string
): ChatEvalObserved {
  const m = message ?? {};
  const arr = (v: unknown): Array<Record<string, unknown>> =>
    Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Array<Record<string, unknown>>) : [];
  return {
    text: typeof m.content === 'string' ? m.content : '',
    tools: arr(m.steps).map((s) => ({ tool: String(s.tool ?? ''), ok: typeof s.ok === 'boolean' ? s.ok : undefined })),
    sources: arr(m.sources).length,
    files: arr(m.generated_files).map((f) => String(f.doc_kind ?? '')),
    failedWrites: arr(m.actions).filter((a) => a.ok === false).length,
    seconds,
    model: typeof m.model === 'string' ? m.model : undefined,
    tokensIn: typeof m.tokens_in === 'number' ? m.tokens_in : undefined,
    tokensOut: typeof m.tokens_out === 'number' ? m.tokens_out : undefined,
    error
  };
}
