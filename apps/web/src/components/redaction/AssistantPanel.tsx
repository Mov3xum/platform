'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ASSISTANT_MAX_DOC_CHARS,
  ASSISTANT_MAX_MESSAGE_CHARS,
  type AssistantAnswer,
  type AssistantSource
} from '@platform/shared';
import { Icon } from '@/components/proto';
import { chatMarkdownToHtml } from '@/lib/safe-html';
import { Notice, btnGhost, btnPrimary, inputClass } from './ui';

/**
 * Maskningsassistenten (CLAUDE.md § 71.8): frågor om sekretess och utlämnande
 * medan man sitter i handlingen. Svaren bygger på lagtexten (OSL, OSF och
 * 2 kap. TF) som plattformen bär — lagrummen visas ordagrant under svaret, och
 * en hänvisning som inte finns i lagen flaggas. Assistenten maskar ingenting
 * och beslutar ingenting. Samtalet finns bara i fliken och sparas inte.
 */

interface Turn {
  role: 'user' | 'assistant';
  content: string;
  answer?: AssistantAnswer;
  /** Ett fel i stället för ett svar — skickas aldrig vidare till modellen. */
  failed?: boolean;
}

const STARTERS = [
  'Vad krävs för att en uppgift i ett anbud ska omfattas av sekretess?',
  'Vad gäller före tilldelningsbeslutet?',
  'Får timpriser och à-priser maskas?',
  'Binder anbudsgivarens sekretessbegäran oss?',
  'Vad ska ett beslut att inte lämna ut en uppgift innehålla?'
];

/** Lämnar plats för frågan, begäran och svaret i anropet. */
const DOC_CHARS_PER_QUESTION = ASSISTANT_MAX_DOC_CHARS - 50_000;

export function AssistantPanel({
  apiBase,
  pageCount,
  currentPage,
  claimsCount,
  hasInstructions,
  onEditInstructions,
  beforeAsk,
  lawVersion,
  enabled,
  hasSelection,
  getPageText,
  getSelectionText,
  onGoToPage
}: {
  apiBase: string;
  pageCount: number;
  currentPage: number;
  claimsCount: number;
  /** Ärendet har instruktioner till AI:n (§ 71.11) — de följer med varje fråga. */
  hasInstructions: boolean;
  onEditInstructions: () => void;
  /** Sparar osparade instruktioner innan frågan skickas. */
  beforeAsk?: () => Promise<boolean>;
  lawVersion: string;
  /** AI är påslagen i miljön. */
  enabled: boolean;
  /** En ruta eller ett förslag är valt i handlingen. */
  hasSelection: boolean;
  /** Sidans text (tom för skannade sidor). */
  getPageText: (page: number) => Promise<string>;
  /** Texten under det som är valt i handlingen. */
  getSelectionText: () => Promise<string>;
  onGoToPage: (page: number) => void;
}) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState('');
  const [readDoc, setReadDoc] = useState(false);
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState('');
  const [seconds, setSeconds] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!busy) return;
    setSeconds(0);
    const timer = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [busy]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
  }, [turns, busy, step]);

  useEffect(() => () => abortRef.current?.abort(), []);

  function toggleReadDoc(next: boolean) {
    if (
      next &&
      !window.confirm(
        'Låta assistenten läsa handlingen?\n\n' +
          'Handlingens text skickas då till Mistral AI (Frankrike, EU) med varje fråga du ställer. ' +
          'Personnummer skrivs över innan något skickas. Bilder och skannade sidor läses inte.\n\n' +
          'Med läsningen avstängd svarar assistenten bara på frågor om lagen.'
      )
    ) {
      return;
    }
    setReadDoc(next);
  }

  /** Handlingens text, sidorna närmast den aktuella först, tills taket nås. */
  async function collectPages(signal: AbortSignal): Promise<Array<{ page: number; text: string }>> {
    const order = Array.from({ length: pageCount }, (_, i) => i + 1).sort(
      (a, b) => Math.abs(a - currentPage) - Math.abs(b - currentPage)
    );
    const out: Array<{ page: number; text: string }> = [];
    let total = 0;
    for (let i = 0; i < order.length; i++) {
      if (signal.aborted) break;
      if (i % 10 === 0) setStep(`Läser handlingen (${i + 1} av ${pageCount} sidor)`);
      const text = await getPageText(order[i]);
      if (!text.trim()) continue;
      if (total + text.length > DOC_CHARS_PER_QUESTION) break;
      total += text.length;
      out.push({ page: order[i], text });
    }
    return out;
  }

  async function ask(question: string, withSelection = false) {
    const text = question.trim().slice(0, ASSISTANT_MAX_MESSAGE_CHARS);
    if (!text || busy) return;
    const history = [...turns.filter((t) => !t.failed).map((t) => ({ role: t.role, content: t.content })), { role: 'user' as const, content: text }];
    setTurns((prev) => [...prev, { role: 'user', content: text }]);
    setInput('');
    setBusy(true);
    setStep('Tänker');
    const controller = new AbortController();
    abortRef.current = controller;
    const failWith = (message: string) => setTurns((prev) => [...prev, { role: 'assistant', content: message, failed: true }]);
    try {
      if (beforeAsk && !(await beforeAsk())) {
        failWith('Instruktionerna för ärendet kunde inte sparas. Spara dem under fliken Maskning och fråga igen.');
        return;
      }
      const pages = readDoc ? await collectPages(controller.signal) : [];
      const selection = withSelection ? await getSelectionText() : '';
      if (controller.signal.aborted) return;
      setStep('Tänker');
      const res = await fetch(`${apiBase}/assistant`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: history, pages, currentPage, selection }),
        signal: controller.signal
      });
      if (!res.ok || !res.body) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        failWith(data.error ?? `Assistenten kunde inte svara (${res.status}).`);
        return;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let done = false;
      const handle = (line: string) => {
        if (!line.trim()) return;
        let event: Record<string, unknown>;
        try {
          event = JSON.parse(line) as Record<string, unknown>;
        } catch {
          return;
        }
        if (event.type === 'step' && typeof event.label === 'string') setStep(event.label);
        else if (event.type === 'error') {
          done = true;
          failWith(typeof event.error === 'string' ? event.error : 'Assistenten kunde inte svara.');
        } else if (event.type === 'final') {
          done = true;
          const answer = event as unknown as AssistantAnswer;
          setTurns((prev) => [...prev, { role: 'assistant', content: answer.answer, answer }]);
        }
      };
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        let nl = buffer.indexOf('\n');
        while (nl >= 0) {
          handle(buffer.slice(0, nl));
          buffer = buffer.slice(nl + 1);
          nl = buffer.indexOf('\n');
        }
      }
      handle(buffer);
      if (!done) failWith('Svaret bröts innan det var klart. Försök igen.');
    } catch {
      if (!controller.signal.aborted) failWith('Servern gick inte att nå. Kontrollera anslutningen och försök igen.');
    } finally {
      abortRef.current = null;
      setBusy(false);
      setStep('');
    }
  }

  if (!enabled) {
    return (
      <div className="rounded-2xl border border-default bg-surface p-4 text-sm text-foreground-muted">
        Assistenten är inte påslagen i den här miljön.
      </div>
    );
  }

  return (
    <div className="flex min-h-[420px] flex-col rounded-2xl border border-default bg-surface lg:min-h-0 lg:flex-1">
      <div className="border-b border-default p-3">
        <p className="text-xs text-foreground-muted">
          Fråga om sekretess och utlämnande. Svaren bygger på lagtexten och visar lagrummen ordagrant.
        </p>
        <label className="mt-2 flex items-start gap-2 text-xs text-foreground">
          <input type="checkbox" className="mt-0.5" checked={readDoc} disabled={busy} onChange={(e) => toggleReadDoc(e.target.checked)} />
          <span>
            Låt assistenten läsa handlingen
            <span className="block text-foreground-subtle">
              {readDoc
                ? 'Handlingens text skickas till Mistral (EU) med varje fråga.'
                : 'Avstängt: bara din fråga skickas' + (claimsCount > 0 ? ' — och sekretessbegäran som är upplagd.' : '.')}
            </span>
          </span>
        </label>
        <p className="mt-2 text-xs text-foreground-subtle">
          {hasInstructions ? 'Assistenten följer ärendets instruktioner. ' : 'Ärendet har inga instruktioner till AI:n. '}
          <button type="button" className="font-semibold text-link hover:underline" onClick={onEditInstructions}>
            {hasInstructions ? 'Ändra' : 'Lägg till'}
          </button>
        </p>
      </div>

      <div ref={listRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {turns.length === 0 && (
          <div>
            <p className="text-xs font-semibold text-foreground-muted">Exempel på frågor</p>
            <ul className="mt-2 space-y-1">
              {STARTERS.map((q) => (
                <li key={q}>
                  <button
                    type="button"
                    className="w-full rounded-xl border border-default px-3 py-2 text-left text-xs text-foreground hover:bg-canvas-muted"
                    onClick={() => void ask(q)}
                  >
                    {q}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {turns.map((t, i) =>
          t.role === 'user' ? (
            <div key={i} className="ml-6 rounded-2xl bg-canvas-muted px-3 py-2 text-sm text-foreground">
              {t.content}
            </div>
          ) : t.failed ? (
            <Notice key={i} kind="error">
              {t.content}
            </Notice>
          ) : (
            <AnswerView key={i} turn={t} pageCount={pageCount} onGoToPage={onGoToPage} />
          )
        )}
        {busy && (
          <div className="flex items-center gap-2 text-xs text-foreground-muted" aria-live="polite">
            <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-brand" />
            <span className="min-w-0 flex-1 truncate">
              {step || 'Tänker'} · <span className="mx-tnum">{seconds} s</span>
            </span>
            <button type="button" className={btnGhost} onClick={() => abortRef.current?.abort()}>
              Stoppa
            </button>
          </div>
        )}
      </div>

      <form
        className="border-t border-default p-3"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(input);
        }}
      >
        {hasSelection && readDoc && (
          <button
            type="button"
            className={`${btnGhost} mb-2`}
            disabled={busy}
            onClick={() => void ask('Kan den markerade uppgiften omfattas av sekretess, och i så fall enligt vilket lagrum?', true)}
          >
            <Icon name="shield" size={12} /> Fråga om det som är markerat
          </button>
        )}
        <textarea
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void ask(input);
            }
          }}
          rows={2}
          maxLength={ASSISTANT_MAX_MESSAGE_CHARS}
          placeholder="Ställ en fråga om sekretess"
          className={inputClass}
          aria-label="Fråga till assistenten"
        />
        <div className="mt-2 flex items-center gap-2">
          <button type="submit" className={btnPrimary} disabled={busy || input.trim().length < 2}>
            <Icon name="send" size={12} /> Fråga
          </button>
          {turns.length > 0 && !busy && (
            <button type="button" className={btnGhost} onClick={() => setTurns([])}>
              Rensa samtalet
            </button>
          )}
        </div>
        <p className="mt-2 text-[11px] leading-snug text-foreground-subtle">
          Genererat av AI (Mistral, EU) – kontrollera mot lagtexten. Assistenten beslutar ingenting och ersätter inte en jurist.
          Samtalet sparas inte. Lagtext: {lawVersion}.
        </p>
      </form>
    </div>
  );
}

function AnswerView({ turn, pageCount, onGoToPage }: { turn: Turn; pageCount: number; onGoToPage: (page: number) => void }) {
  const html = useMemo(() => chatMarkdownToHtml(turn.content), [turn.content]);
  const pages = useMemo(() => {
    const found = new Set<number>();
    for (const m of turn.content.matchAll(/\b(?:sidan|sida|s\.)\s*(\d{1,4})\b/gi)) {
      const n = Number(m[1]);
      if (n >= 1 && n <= pageCount) found.add(n);
    }
    return [...found].sort((a, b) => a - b).slice(0, 8);
  }, [turn.content, pageCount]);
  const a = turn.answer;
  return (
    <div className="text-sm text-foreground">
      {/* Markdown renderas av lib/safe-html (allt escapas först). */}
      <div className="space-y-2 leading-relaxed" dangerouslySetInnerHTML={{ __html: html }} />
      {pages.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1">
          {pages.map((n) => (
            <button
              key={n}
              type="button"
              className="rounded-full border border-default px-2 py-0.5 text-[11px] text-link hover:bg-canvas-muted"
              onClick={() => onGoToPage(n)}
            >
              Gå till sidan {n}
            </button>
          ))}
        </div>
      )}
      {a && a.missing.length > 0 && (
        <div className="mt-2">
          <Notice kind="error">
            Svaret hänvisar till {a.missing.join(', ')}, som inte finns i lagtexten. Lita inte på den delen av svaret.
          </Notice>
        </div>
      )}
      {a && a.sources.length > 0 && (
        <div className="mt-2 rounded-xl border border-default">
          <p className="border-b border-default px-3 py-1.5 text-[11px] font-semibold uppercase tracking-wide text-foreground-subtle">
            Lagrum ur lagtexten · {a.sources.length}
          </p>
          <ul>
            {a.sources.map((s) => (
              <SourceRow key={`${s.label}|${s.note}`} source={s} />
            ))}
          </ul>
        </div>
      )}
      {a && a.outside.length > 0 && (
        <p className="mt-2 text-[11px] text-foreground-subtle">
          Svaret nämner också {a.outside.join(', ')} i en annan författning. Den finns inte i assistentens underlag och är inte kontrollerad.
        </p>
      )}
    </div>
  );
}

function SourceRow({ source }: { source: AssistantSource }) {
  return (
    <li className="border-b border-default last:border-b-0">
      <details className="group px-3 py-1.5">
        <summary className="cursor-pointer list-none text-xs">
          <span className="font-semibold text-link group-open:text-foreground">{source.label}</span>
          {source.heading && <span className="text-foreground-subtle"> — {source.heading}</span>}
        </summary>
        {source.note && <p className="mt-1 text-[11px] font-semibold text-movexum-morkorange dark:text-movexum-orange">{source.note}</p>}
        <p className="mt-1 whitespace-pre-wrap text-xs leading-relaxed text-foreground-muted">{source.text}</p>
      </details>
    </li>
  );
}
