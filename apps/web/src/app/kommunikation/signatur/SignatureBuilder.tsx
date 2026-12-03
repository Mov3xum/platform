'use client';

import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildSignatureHtml,
  buildSignatureText,
  cleanSignatureInput,
  signatureDocument,
  type SignatureInput,
  type SignatureLang,
  type SignatureVariant
} from '@/lib/communication/email-signature';
import { LOGO_RATIO } from '@/lib/documents/brand';
import { fitLogo } from '@/lib/documents/deck-layout';
import { LABEL, LINK, Notice, QUIET } from '../ui';

// Signaturbyggaren (§ 62.9). All logik (tvätt, validering, HTML) ligger i den
// rena `email-signature.ts`; komponenten håller bara formuläret, visar
// resultatet och kopierar det. Förhandsvisningen renderar samma HTML som
// kopieras — den är byggd med escapeHtml för varje värde (§ 10.3).

const STORAGE_KEY = 'movexum-signature-v1';
// Organisationens logotyp för ljus yta (§ 66): portalens uppladdade logotyp,
// annars den under Inställningar → Utseende, annars den inbyggda bilden.
const LOGO_URL = '/api/documents/logo?yta=light';
/** Höjden på logotypens plats i signaturen (bildpunkter). */
const LOGO_SLOT_PX = 26;

interface SignatureLogo {
  src: string;
  width: number;
  height: number;
}

interface Stored extends Partial<SignatureInput> {
  lang?: SignatureLang;
  logo?: boolean;
}

const FIELDS: Array<{
  key: keyof SignatureInput;
  label: string;
  placeholder?: string;
  type?: string;
  autoComplete?: string;
  hint?: string;
}> = [
  { key: 'name', label: 'Namn', autoComplete: 'name' },
  { key: 'title', label: 'Titel', placeholder: 'Affärscoach', autoComplete: 'organization-title' },
  { key: 'organization', label: 'Organisation', autoComplete: 'organization' },
  { key: 'phone', label: 'Telefon', placeholder: '070-123 45 67', type: 'tel', autoComplete: 'tel' },
  { key: 'email', label: 'E-post', type: 'email', autoComplete: 'email' },
  { key: 'website', label: 'Webb' },
  { key: 'linkedin', label: 'LinkedIn', placeholder: 'linkedin.com/in/…', hint: 'Valfritt' },
  { key: 'booking', label: 'Bokningslänk', placeholder: 'Länk där man bokar möte med dig', hint: 'Valfritt' }
];

const INPUT =
  'mt-1 block w-full rounded-lg border border-default bg-surface px-3 py-2 text-[14px] text-foreground placeholder:text-foreground-subtle focus:border-strong focus:outline-none focus:ring-2 focus:ring-movexum-pastell-lila dark:focus:ring-movexum-morklila';

/**
 * Logotypen som en liten PNG (data-URL) i signaturens mått. Originalet kan
 * vara flera megabyte — signaturen bär en nedskalad kopia (dubbel upplösning
 * för skarpa skärmar), så mejlen inte växer.
 */
async function loadSignatureLogo(blob: Blob): Promise<SignatureLogo> {
  const url = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Logotypen kunde inte läsas.'));
      el.src = url;
    });
    const box = fitLogo({ width: img.naturalWidth, height: img.naturalHeight }, LOGO_SLOT_PX, LOGO_RATIO);
    const width = Math.max(1, Math.round(box.w));
    const height = Math.max(1, Math.round(box.h));
    const canvas = document.createElement('canvas');
    canvas.width = width * 2;
    canvas.height = height * 2;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Ingen rityta.');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return { src: canvas.toDataURL('image/png'), width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function SignatureCard({
  title,
  text,
  html,
  plain,
  filename,
  lang,
  disabled
}: {
  title: string;
  text: string;
  html: string;
  plain: string;
  filename: string;
  lang: SignatureLang;
  disabled: boolean;
}) {
  const previewRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<string | null>(null);

  function flash(message: string) {
    setStatus(message);
    window.setTimeout(() => setStatus(null), 2500);
  }

  async function copyFormatted() {
    try {
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/html': new Blob([html], { type: 'text/html' }),
            'text/plain': new Blob([plain], { type: 'text/plain' })
          })
        ]);
        flash('Kopierad — klistra in i Outlook.');
        return;
      }
    } catch {
      /* faller tillbaka på markering nedan */
    }
    // Reserv: markera förhandsvisningen och kopiera markeringen.
    const node = previewRef.current;
    const selection = window.getSelection();
    if (node && selection) {
      const range = document.createRange();
      range.selectNodeContents(node);
      selection.removeAllRanges();
      selection.addRange(range);
      const ok = document.execCommand('copy');
      selection.removeAllRanges();
      flash(ok ? 'Kopierad — klistra in i Outlook.' : 'Kunde inte kopiera. Markera signaturen och kopiera själv.');
    }
  }

  async function copyText() {
    try {
      await navigator.clipboard.writeText(plain);
      flash('Texten är kopierad.');
    } catch {
      flash('Kunde inte kopiera texten.');
    }
  }

  function download() {
    const url = URL.createObjectURL(new Blob([signatureDocument(html, lang)], { type: 'text/html;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  return (
    <section className="border-t border-default pt-5">
      <div className="flex items-baseline justify-between gap-4">
        <h3 className="font-heading text-[15px] font-semibold text-foreground">{title}</h3>
        <span className={LABEL}>{text}</span>
      </div>
      {/* Mejl har vit bakgrund — förhandsvisningen ligger därför på profilens
          fasta vita yta, även i mörkt läge. */}
      <div className="mt-3 overflow-x-auto rounded-lg border border-default bg-movexum-vit p-5">
        <div ref={previewRef} dangerouslySetInnerHTML={{ __html: html }} />
      </div>
      <div className="mt-3 flex flex-wrap items-baseline gap-x-5 gap-y-1 text-[13px]">
        <button type="button" className={LINK} onClick={copyFormatted} disabled={disabled}>
          Kopiera signaturen
        </button>
        <button type="button" className={QUIET} onClick={copyText} disabled={disabled}>
          Kopiera som text
        </button>
        <button type="button" className={QUIET} onClick={download} disabled={disabled}>
          Ladda ned som fil
        </button>
        <span className="text-foreground-muted" role="status" aria-live="polite">
          {status}
        </span>
      </div>
    </section>
  );
}

export default function SignatureBuilder({
  defaults,
  chatHref
}: {
  defaults: SignatureInput;
  chatHref: string | null;
}) {
  const [input, setInput] = useState<SignatureInput>(defaults);
  const [lang, setLang] = useState<SignatureLang>('sv');
  const [withLogo, setWithLogo] = useState(true);
  const [logo, setLogo] = useState<SignatureLogo | null>(null);
  const [loaded, setLoaded] = useState(false);

  // Det man fyllde i senast finns kvar i webbläsaren (bekvämlighet — inget
  // sparas på servern). Läses efter mount så att servern och klienten
  // renderar samma första bild.
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const saved = JSON.parse(raw) as Stored;
        setInput((prev) => {
          const next = { ...prev };
          for (const f of FIELDS) {
            const v = saved[f.key];
            if (typeof v === 'string' && v.trim()) next[f.key] = v;
          }
          return next;
        });
        if (saved.lang === 'en' || saved.lang === 'sv') setLang(saved.lang);
        if (typeof saved.logo === 'boolean') setWithLogo(saved.logo);
      }
    } catch {
      /* trasigt sparat värde — börja från kontots uppgifter */
    }
    setLoaded(true);
  }, []);

  useEffect(() => {
    if (!loaded) return;
    try {
      const stored: Stored = { ...input, lang, logo: withLogo };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(stored));
    } catch {
      /* lagringen är full eller avstängd — signaturen fungerar ändå */
    }
  }, [input, lang, withLogo, loaded]);

  // Logotypen bäddas in i signaturen (data-URL), så den följer med när
  // signaturen klistras in och inte behöver hämtas av mottagarens mejlprogram.
  useEffect(() => {
    let alive = true;
    fetch(LOGO_URL)
      .then((res) => (res.ok ? res.blob() : Promise.reject(new Error(String(res.status)))))
      .then(loadSignatureLogo)
      .then((loaded) => {
        if (alive) setLogo(loaded);
      })
      .catch(() => {
        /* utan logotyp byggs signaturen ändå */
      });
    return () => {
      alive = false;
    };
  }, []);

  const { fields, errors } = useMemo(() => cleanSignatureInput(input), [input]);
  const blocked = Boolean(errors.name);
  const render = (variant: SignatureVariant) => ({
    html: buildSignatureHtml(fields, {
      variant,
      lang,
      logoSrc: withLogo ? logo?.src : undefined,
      logoWidth: logo?.width,
      logoHeight: logo?.height
    }),
    plain: buildSignatureText(fields, { variant, lang })
  });
  const full = render('full');
  const short = render('short');

  return (
    <div className="grid gap-x-14 gap-y-10 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)]">
      <form className="space-y-4" onSubmit={(e) => e.preventDefault()}>
        <h3 className={LABEL}>Dina uppgifter</h3>
        {FIELDS.map((f) => (
          <label key={f.key} className="block text-[13px] font-semibold text-foreground">
            <span className="flex items-baseline justify-between gap-3">
              {f.label}
              {f.hint ? <span className="font-normal text-foreground-subtle">{f.hint}</span> : null}
            </span>
            <input
              type={f.type || 'text'}
              value={input[f.key]}
              onChange={(e) => setInput((prev) => ({ ...prev, [f.key]: e.target.value }))}
              placeholder={f.placeholder}
              autoComplete={f.autoComplete}
              aria-invalid={Boolean(errors[f.key])}
              className={INPUT}
            />
            {errors[f.key] ? (
              <span className="mt-1 block text-[12.5px] font-normal text-movexum-morkorange dark:text-movexum-orange">
                {errors[f.key]}
              </span>
            ) : null}
          </label>
        ))}

        <fieldset className="space-y-2 border-t border-default pt-4 text-[13px]">
          <legend className={LABEL}>Utseende</legend>
          <label className="flex items-center gap-2 pt-2 text-foreground">
            <input type="checkbox" checked={withLogo} onChange={(e) => setWithLogo(e.target.checked)} />
            Logotyp under den fullständiga signaturen
          </label>
          <label className="flex items-center gap-2 text-foreground">
            <input type="checkbox" checked={lang === 'en'} onChange={(e) => setLang(e.target.checked ? 'en' : 'sv')} />
            Engelska länktexter (”Book a meeting”)
          </label>
        </fieldset>

        <p className="text-[12.5px] leading-relaxed text-foreground-subtle">
          Uppgifterna sparas bara i den här webbläsaren, så att de finns kvar nästa gång.
          {chatHref ? (
            <>
              {' '}
              Vill du hellre beskriva signaturen i ord?{' '}
              <Link href={chatHref} className={QUIET}>
                Öppna agenten i chatten
              </Link>
              .
            </>
          ) : null}
        </p>
      </form>

      <div className="min-w-0 space-y-8">
        {blocked ? <Notice>Skriv ditt namn så visas signaturen.</Notice> : null}
        <SignatureCard
          title="Fullständig"
          text="Nya mejl"
          html={full.html}
          plain={full.plain}
          filename="movexum-signatur.htm"
          lang={lang}
          disabled={blocked}
        />
        <SignatureCard
          title="Kort"
          text="Svar och vidarebefordran"
          html={short.html}
          plain={short.plain}
          filename="movexum-signatur-kort.htm"
          lang={lang}
          disabled={blocked}
        />

        <section className="border-t border-default pt-5">
          <h3 className="font-heading text-[15px] font-semibold text-foreground">Så lägger du in den i Outlook</h3>
          <ol className="mt-2 max-w-prose list-decimal space-y-1.5 pl-5 text-[13px] leading-relaxed text-foreground-muted">
            <li>Klicka på ”Kopiera signaturen” ovan.</li>
            <li>
              Öppna Outlook → Inställningar → Konton → Signaturer (i äldre Outlook: Arkiv → Alternativ → E-post →
              Signaturer).
            </li>
            <li>Skapa en ny signatur, klistra in och spara. Gör likadant med den korta.</li>
            <li>Välj den fullständiga för nya meddelanden och den korta för svar och vidarebefordran.</li>
          </ol>
          <p className="mt-3 max-w-prose text-[12.5px] leading-relaxed text-foreground-subtle">
            Mejlprogram laddar inte Movexums typsnitt. Signaturen visas i Nunito Sans hos den som har typsnittet
            installerat och annars i Arial — så som i förhandsvisningen här.
          </p>
          <p className="mt-2 max-w-prose text-[12.5px] leading-relaxed text-foreground-subtle">
            Följer logotypen inte med när du klistrar in? Bocka ur logotypen, eller ladda ned signaturen som fil, öppna
            den i webbläsaren, markera allt och kopiera därifrån.
          </p>
        </section>
      </div>
    </div>
  );
}
