'use client';

import { useEffect, useMemo, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  isActivityOutcome,
  ANNUAL_WHEEL_TAGS,
  ANNUAL_WHEEL_CATEGORY_LABEL_MAX,
  ANNUAL_WHEEL_COLOR_TOKENS,
  annualWheelCategoryColorVar,
  annualWheelCategoryLabel,
  annualWheelColorVar,
  annualWheelDateLabel,
  annualWheelRangeLabel,
  annualWheelShortDateLabel,
  annualWheelShortRangeLabel,
  annualWheelTagsInUse,
  annualWheelTagsInGroup,
  annualWheelMonthlyLoad,
  annualWheelYearStats,
  countItemsByCategory,
  countItemsByQuarter,
  countItemsByResponsible,
  isAnnualWheelPeriod,
  packAnnualWheelArcs,
  expandAnnualWheelSeries,
  ANNUAL_WHEEL_REPEATS,
  ANNUAL_WHEEL_DEFAULT_SERIES_YEARS,
  ANNUAL_WHEEL_MAX_SERIES_YEARS,
  ANNUAL_WHEEL_TAG_GROUP_LABELS,
  ANNUAL_WHEEL_QUARTERS,
  ANNUAL_WHEEL_SORTS,
  annualWheelPeriodLabel,
  annualWheelQuarterLabel,
  annualWheelTagLabel,
  isAnnualWheelSort,
  itemInAnnualWheelPeriod,
  monthPeriodKey,
  monthsInAnnualWheelPeriod,
  periodMonth,
  periodQuarter,
  quarterPeriodKey,
  toggleAnnualWheelPeriod,
  annulusSectorPath,
  buildAnnualWheelTable,
  countItemsByTag,
  dateAngleInYear,
  daysInMonth,
  filterAnnualWheelItems,
  groupItemsByMonth,
  monthLongLabel,
  monthShortLabel,
  monthSliceAngles,
  nextUpcomingItem,
  polarPoint,
  quarterForMonth,
  quarterSliceAngles,
  roundedAnnulusSectorPath,
  slugifyAnnualWheelCategoryKey,
  type AnnualWheelCategory,
  type AnnualWheelCategoryDef,
  type AnnualWheelColorToken,
  type AnnualWheelItem,
  type AnnualWheelPeriodKey,
  type AnnualWheelOccurrence,
  type AnnualWheelRepeat,
  type AnnualWheelSort,
  type AnnualWheelTag,
  type NextAnnualWheelItem
} from '@platform/shared';
import { Icon } from '@/components/proto/Icon';
import { NextCaption, Wheel } from './Wheel';
import {
  CategoryShareBar,
  DashSection,
  HBarList,
  MonthlyLoadChart,
  QuarterStrip,
  StatsRow,
  responsibleRows,
  tagRows,
  type LoadMode
} from './Dashboard';
import type { AssignableResource } from '@/lib/assignments/types';
import type { ActivityIndicatorOption } from '@/lib/goals/activities';
import { ActivityGoalPanel } from '@/components/activities/ActivityGoalPanel';
import { LinkedTeams } from '@/components/missions/LinkedTeams';
import type { MissionRef } from '@/lib/missions/activities.server';
import {
  createAnnualWheelCategoryAction,
  createAnnualWheelItemAction,
  deleteAnnualWheelCategoryAction,
  deleteAnnualWheelItemAction,
  repairAnnualWheelSchemaAction,
  updateAnnualWheelCategoryAction,
  updateAnnualWheelItemFieldsAction
} from '@/lib/actions/annual-wheel';

type AnnualWheelWritableFieldClient =
  | 'title'
  | 'month'
  | 'day'
  | 'end_month'
  | 'end_day'
  | 'tags'
  | 'category'
  | 'responsible'
  | 'notes'
  | 'year';

interface Props {
  items: AnnualWheelItem[];
  /** Tenantens kategorier (legend, filter, färg). */
  categories: AnnualWheelCategoryDef[];
  canEdit: boolean;
  /** Movexum-resurser som kan sättas som ansvariga (id + visningsnamn). */
  people: AssignableResource[];
  /** Bara superadmin (`admin`) får lägga till/ta bort kategorier. */
  canManageCategories: boolean;
  /** Schemadrift som inte kunde repareras automatiskt (server-side check). */
  schemaNotice?: string | null;
  /** Läsfel/kapning från sidan — visas som banner i stället för ett tomt hjul. */
  readNotice?: string | null;
  /**
   * Djuplänk (`/arshjul?item=<id>`, t.ex. från Översiktens kalender): posten
   * öppnas i sin helhet vid inläsning — redigeringsdialogen för staff,
   * annars fokus + markering i månadslistan.
   */
  openItemId?: string | null;
  /** Indikatorer en aktivitet kan bidra till (§ 53.4). */
  goalOptions?: ActivityIndicatorOption[];
  /** Event som genomför respektive post (wheel_item → event). */
  eventsByItem?: Record<string, { id: string; name: string }[]>;
  /** Tvärfunktionella team som arbetar med respektive post (§ 29.8). */
  teamsByItem?: Record<string, MissionRef[]>;
}

interface FormState {
  id?: string;
  year: number;
  title: string;
  month: string; // '' = helår
  day: string; // '' = hela månaden
  endMonth: string; // '' = punktaktivitet (ingen period)
  endDay: string; // '' = slutmånadens sista dag
  tags: AnnualWheelTag[]; // valfria, flera tillåtna
  category: AnnualWheelCategory;
  responsible: string; // '' = ingen ansvarig
  notes: string;
  repeat: AnnualWheelRepeat; // 'none' = engångsaktivitet
  repeatUntilMonth: string; // '' = december
  repeatUntilYear: string; // '' = basåret + 2 (bara 'yearly')
}

/** Förekomsterna en serie skulle skapa (för förhandsbeskedet i UI:t). */
function seriesPreview(form: FormState): AnnualWheelOccurrence[] {
  if (form.month === '' && form.repeat !== 'yearly') return [];
  return expandAnnualWheelSeries(
    {
      year: form.year,
      month: form.month === '' ? null : Number(form.month),
      day: form.day === '' ? null : Number(form.day),
      end_month: form.endMonth === '' ? null : Number(form.endMonth),
      end_day: form.endDay === '' ? null : Number(form.endDay)
    },
    form.repeat,
    form.repeatUntilMonth === '' ? 12 : Number(form.repeatUntilMonth),
    form.repeatUntilYear === '' ? null : Number(form.repeatUntilYear)
  );
}

/**
 * Förhandsbesked som säger VAD serien blir, inte bara hur många: "3 aktiviteter
 * — en per år, 2026–2028" respektive "8 aktiviteter — en per månad, maj–dec".
 * Så att "varje år" aldrig kan förväxlas med "varje månad" innan man sparar.
 */
function seriesPreviewLabel(form: FormState): string {
  const occ = seriesPreview(form);
  const count = Math.max(1, occ.length);
  if (form.repeat === 'yearly') {
    const first = occ[0]?.year ?? form.year;
    const last = occ[occ.length - 1]?.year ?? form.year;
    return count === 1
      ? 'Skapar 1 aktivitet (bara det här året)'
      : `Skapar ${count} aktiviteter — en per år, ${first}–${last}`;
  }
  const months = occ.map((o) => o.month).filter((m): m is number => m !== null);
  const span =
    months.length > 1 ? `, ${monthShortLabel(months[0])}–${monthShortLabel(months[months.length - 1])}` : '';
  const cadence =
    form.repeat === 'monthly' ? 'en per månad' : form.repeat === 'bimonthly' ? 'en varannan månad' : 'en per kvartal';
  return count === 1 ? 'Skapar 1 aktivitet' : `Skapar ${count} aktiviteter — ${cadence}${span}`;
}

/** Ordnings-okänslig jämförelse av två tagguppsättningar. */
function sameTags(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, i) => v === sb[i]);
}

export function AnnualWheelView({
  items,
  categories,
  canEdit,
  people,
  canManageCategories,
  schemaNotice = null,
  readNotice = null,
  openItemId = null,
  goalOptions = [],
  eventsByItem = {},
  teamsByItem = {}
}: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  // Kategorier som används av poster men inte längre finns i listan (raderade)
  // — de visas i legenden som "okänd" så inget band blir oförklarat.
  const orphanCategories = useMemo(() => {
    const known = new Set(categories.map((c) => c.id));
    return [...new Set(items.map((i) => i.category).filter((c) => c && !known.has(c)))];
  }, [items, categories]);

  const colorVar = (id: string) => annualWheelCategoryColorVar(id, categories);

  const [manageCategories, setManageCategories] = useState(false);

  const years = useMemo(() => {
    const set = new Set<number>(items.map((i) => i.year));
    set.add(new Date().getFullYear());
    return [...set].sort((a, b) => a - b);
  }, [items]);

  const [year, setYear] = useState<number>(() => {
    const now = new Date().getFullYear();
    return years.includes(now) ? now : years[years.length - 1];
  });
  // Kategorier är FLERVAL (tom = alla): väljs i dropdownen, i legenden eller
  // genom att klicka på en ring i hjulet (då sätts även månadsfokus).
  const [selectedCategories, setSelectedCategories] = useState<ReadonlySet<AnnualWheelCategory>>(
    () => new Set()
  );
  const categoryList = useMemo(() => [...selectedCategories], [selectedCategories]);
  const [tag, setTag] = useState<AnnualWheelTag | 'all' | 'none'>('all');
  const [responsible, setResponsible] = useState<string>('all');
  // Period = markerat kvartal (q1–q4) eller månad (m1–m12). Ett klick i
  // hjulet (kvartalsring eller månadsring) och Period-väljaren styr samma
  // state, så Q4 filtrerar listor och tabell precis som en enskild månad.
  const [period, setPeriod] = useState<AnnualWheelPeriodKey>('all');
  const [sort, setSort] = useState<AnnualWheelSort>('date');

  function toggleCategory(id: AnnualWheelCategory, month?: number | null) {
    const focusMonth = periodMonth(period);
    setSelectedCategories((cur) => {
      const next = new Set(cur);
      // Samma ring + samma månad igen → avmarkera; annars lägg till/byt månad.
      if (next.has(id) && (month == null || focusMonth === month)) next.delete(id);
      else next.add(id);
      return next;
    });
    if (month != null) setPeriod(monthPeriodKey(month));
  }

  const [form, setForm] = useState<FormState | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Icke-blockerande varning från servern (t.ex. schemat saknar datumfältet).
  const [warning, setWarning] = useState<string | null>(null);
  // Positiv kvittens (t.ex. "12 aktiviteter lades till").
  const [notice, setNotice] = useState<string | null>(null);
  // Schemadrift från servern kan repareras manuellt av admin/incubator_lead.
  const [schemaWarning, setSchemaWarning] = useState<string | null>(schemaNotice);
  const [repairing, setRepairing] = useState(false);

  function repairSchema() {
    setRepairing(true);
    startTransition(async () => {
      const res = await repairAnnualWheelSchemaAction();
      setRepairing(false);
      if (res?.error) {
        setSchemaWarning(res.error);
        return;
      }
      setSchemaWarning(null);
      if (res?.notice) setNotice(res.notice);
      router.refresh();
    });
  }

  const filtered = useMemo(
    () => filterAnnualWheelItems(items, { year, categories: categoryList, tag, responsible }),
    [items, year, categoryList, tag, responsible]
  );
  // Hjulet följer kategorivalet: bara valda kategorier ritas som ringar
  // (tomt val = alla). Fler kategorier väljs i legenden eller dropdownen —
  // ett klick på en ring i hjulet avmarkerar den kategorin.
  const wheelItems = filtered;
  // Kategoriernas legend-ordning styr sorteringen "Kategori".
  const categoryOrder = useMemo(() => categories.map((c) => c.id), [categories]);
  const byMonth = useMemo(
    () => groupItemsByMonth(filtered, sort, categoryOrder),
    [filtered, sort, categoryOrder]
  );
  const undated = byMonth[0];
  // Månaderna som den valda perioden täcker (hela året → 1–12).
  const periodMonths = useMemo(() => monthsInAnnualWheelPeriod(period), [period]);
  const periodMonthSet = useMemo(() => new Set(periodMonths), [periodMonths]);
  // Poster i perioden — hjulet tonar ned resten så markeringen syns direkt.
  const periodIds = useMemo(
    () =>
      period === 'all'
        ? undefined
        : new Set(filtered.filter((it) => itemInAnnualWheelPeriod(it, period)).map((it) => it.id)),
    [filtered, period]
  );
  const periodCount = useMemo(
    () => (periodIds ? periodIds.size : filtered.length - undated.length),
    [periodIds, filtered.length, undated.length]
  );
  // Bara taggar som faktiskt används blir kolumner — annars blir tabellen en
  // vägg av tomma kolumner när man jobbar med t.ex. bara marknadsaktiviteter.
  const tableTags = useMemo(() => annualWheelTagsInUse(filtered), [filtered]);
  const tableRows = useMemo(
    () =>
      buildAnnualWheelTable(filtered, tableTags, sort, categoryOrder).filter((row) =>
        periodMonthSet.has(row.month)
      ),
    [filtered, tableTags, sort, categoryOrder, periodMonthSet]
  );
  // Uppföljning per tagg — räknas på årets poster (före tagg-filtret) så
  // chipsen fungerar som en översikt man kan filtrera med.
  const tagCounts = useMemo(
    () => countItemsByTag(filterAnnualWheelItems(items, { year, categories: categoryList, responsible })),
    [items, year, categoryList, responsible]
  );

  // ── Dashboard-underlag (ren logik i @platform/shared, filtren styr allt) ──
  const today = useMemo(() => new Date(), []);
  const previousYear = year - 1;
  // Föregående år med SAMMA kategori-/tagg-/ansvarig-filter → jämförbar linje.
  const prevFiltered = useMemo(
    () => filterAnnualWheelItems(items, { year: previousYear, categories: categoryList, tag, responsible }),
    [items, previousYear, categoryList, tag, responsible]
  );
  const hasPreviousYear = useMemo(() => items.some((i) => i.year === previousYear), [items, previousYear]);
  const stats = useMemo(() => annualWheelYearStats(filtered, year, today), [filtered, year, today]);
  const load = useMemo(() => annualWheelMonthlyLoad(filtered), [filtered]);
  const prevLoad = useMemo(
    () => (hasPreviousYear ? annualWheelMonthlyLoad(prevFiltered) : null),
    [hasPreviousYear, prevFiltered]
  );
  const [loadMode, setLoadMode] = useState<LoadMode>('active');
  const categoryCounts = useMemo(() => countItemsByCategory(filtered, categories), [filtered, categories]);
  // Antal per kategori för kryssrute-menyn — räknas UTAN kategorifiltret så
  // en avbockad kategori fortfarande visar hur många aktiviteter den döljer.
  const categoryPickerCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const it of filterAnnualWheelItems(items, { year, tag, responsible })) {
      map.set(it.category, (map.get(it.category) ?? 0) + 1);
    }
    return map;
  }, [items, year, tag, responsible]);
  const quarterCounts = useMemo(() => countItemsByQuarter(filtered), [filtered]);
  // Ansvarig-fördelning räknas före ansvarig-filtret så staplarna kan användas som filter.
  const responsibleCounts = useMemo(
    () => countItemsByResponsible(filterAnnualWheelItems(items, { year, categories: categoryList, tag })),
    [items, year, categoryList, tag]
  );

  // "Idag"-visare + nedräkning (bara meningsfullt för innevarande år).
  const todayAngle = useMemo(() => dateAngleInYear(today, year), [today, year]);
  const currentMonth = today.getFullYear() === year ? today.getMonth() + 1 : null;
  const next = useMemo(() => nextUpcomingItem(filtered, today), [filtered, today]);

  const activeFilters =
    (selectedCategories.size > 0 ? 1 : 0) +
    (tag !== 'all' ? 1 : 0) +
    (responsible !== 'all' ? 1 : 0) +
    (period !== 'all' ? 1 : 0);

  // "Presentera" tar med aktuellt urval (år, kategorier, tagg, ansvarig, ev. månad).
  const presentationHref = useMemo(() => {
    const q = new URLSearchParams();
    q.set('year', String(year));
    if (categoryList.length > 0) q.set('cat', categoryList.join(','));
    if (tag !== 'all') q.set('tag', tag);
    if (responsible !== 'all') q.set('resp', responsible);
    const m = periodMonth(period);
    if (m !== null) q.set('month', String(m));
    return `/arshjul/presentation?${q.toString()}`;
  }, [year, categoryList, tag, responsible, period]);

  function toggleMonthFocus(m: number) {
    setPeriod((cur) => toggleAnnualWheelPeriod(cur, monthPeriodKey(m)));
  }

  function toggleQuarterFocus(q: number) {
    setPeriod((cur) => toggleAnnualWheelPeriod(cur, quarterPeriodKey(q)));
  }

  // Aktivitet som senast klickades i hjulet — lyfts fram i månadslistan en
  // kort stund så man ser var den hamnade.
  const [highlightId, setHighlightId] = useState<string | null>(null);

  function pickFromWheel(item: AnnualWheelItem) {
    // Månad + kategori sätts av onToggleCategory; här lyfts bara raden fram.
    setHighlightId(item.id);
    // Scrolla fram raden när listan renderats om med den fokuserade månaden.
    requestAnimationFrame(() => {
      document
        .getElementById(`aw-item-${item.id}`)
        ?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
    window.setTimeout(() => setHighlightId((cur) => (cur === item.id ? null : cur)), 2400);
  }

  // Djuplänk från Översikt: öppna posten i sin helhet direkt vid inläsning.
  // Query-parametern tas bort ur URL:en efteråt så en omladdning inte öppnar
  // dialogen igen.
  const openedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!openItemId || openedRef.current === openItemId) return;
    const item = items.find((i) => i.id === openItemId);
    if (!item) return;
    openedRef.current = openItemId;
    setYear(item.year);
    if (item.month != null) setPeriod(monthPeriodKey(item.month));
    pickFromWheel(item);
    if (canEdit) openEdit(item);
    try {
      const url = new URL(window.location.href);
      url.searchParams.delete('item');
      window.history.replaceState(window.history.state, '', url);
    } catch {
      /* bekvämlighet */
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openItemId, items]);

  function openCreate() {
    setError(null);
    setForm({
      year,
      title: '',
      month: '',
      day: '',
      endMonth: '',
      endDay: '',
      repeat: 'none',
      repeatUntilMonth: '',
      repeatUntilYear: '',
      // Taggar är valfria — förifyll bara den man redan filtrerar på.
      tags: tag !== 'all' && tag !== 'none' ? [tag] : [],
      category: categoryList[0] ?? categories[0]?.id ?? 'ledning',
      responsible: responsible !== 'all' && responsible !== 'none' ? responsible : '',
      notes: ''
    });
  }

  function openEdit(item: AnnualWheelItem) {
    setError(null);
    setForm({
      id: item.id,
      year: item.year,
      title: item.title,
      month: item.month ? String(item.month) : '',
      day: item.day ? String(item.day) : '',
      endMonth: item.end_month ? String(item.end_month) : '',
      endDay: item.end_day ? String(item.end_day) : '',
      // Serier expanderas vid skapandet — en befintlig post redigeras enskilt.
      repeat: 'none',
      repeatUntilMonth: '',
      repeatUntilYear: '',
      tags: [...(item.tags ?? [])],
      category: item.category,
      responsible: item.responsible ?? '',
      notes: item.notes ?? ''
    });
  }

  function submitForm() {
    if (!form) return;
    const title = form.title.trim();
    if (!title) {
      setError('Ange en titel.');
      return;
    }
    if (!form.category) {
      setError('Välj en kategori.');
      return;
    }
    const monthValue = form.month === '' ? null : Number(form.month);
    // En dag utan månad är meningslös → nollställ.
    const dayValue = monthValue === null || form.day === '' ? null : Number(form.day);
    // Slutdatum bara relevant när aktiviteten har en startmånad (= period).
    const endMonthValue = monthValue === null || form.endMonth === '' ? null : Number(form.endMonth);
    const endDayValue = endMonthValue === null || form.endDay === '' ? null : Number(form.endDay);
    if (endMonthValue !== null && monthValue !== null && endMonthValue < monthValue) {
      setError('Periodens slut måste ligga efter starten.');
      return;
    }
    setError(null);
    setWarning(null);
    setNotice(null);

    startTransition(async () => {
      if (form.id) {
        // Uppdatera ändrade fält i ETT anrop via det delade lagret, så att en
        // periods start och slut valideras tillsammans (fält för fält föll på
        // "slutet måste ligga efter starten" mot det GAMLA slutet).
        const original = items.find((i) => i.id === form.id);
        const changes: Partial<Record<AnnualWheelWritableFieldClient, unknown>> = {};
        if (!original || original.title !== title) changes.title = title;
        if (!original || (original.month ?? null) !== monthValue) changes.month = monthValue;
        if (!original || (original.day ?? null) !== dayValue) changes.day = dayValue;
        if (!original || (original.end_month ?? null) !== endMonthValue)
          changes.end_month = endMonthValue;
        if (!original || (original.end_day ?? null) !== endDayValue) changes.end_day = endDayValue;
        if (!original || !sameTags(original.tags ?? [], form.tags)) changes.tags = form.tags;
        if (!original || original.category !== form.category) changes.category = form.category;
        if (!original || (original.responsible ?? '') !== form.responsible)
          changes.responsible = form.responsible || null;
        if (!original || (original.notes ?? '') !== form.notes.trim())
          changes.notes = form.notes.trim();
        if (!original || original.year !== form.year) changes.year = form.year;

        if (Object.keys(changes).length > 0) {
          const res = await updateAnnualWheelItemFieldsAction(form.id, changes);
          if (res?.error) {
            setError(res.error);
            return;
          }
          if (res?.warning) setWarning(res.warning);
          if (res?.notice) setNotice(res.notice);
        }
      } else {
        const res = await createAnnualWheelItemAction({
          year: form.year,
          title,
          month: monthValue,
          day: dayValue,
          end_month: endMonthValue,
          end_day: endDayValue,
          tags: form.tags,
          category: form.category,
          responsible: form.responsible || null,
          notes: form.notes.trim() || undefined,
          repeat: form.repeat,
          repeatUntilMonth: form.repeatUntilMonth === '' ? null : Number(form.repeatUntilMonth),
          repeatUntilYear: form.repeatUntilYear === '' ? null : Number(form.repeatUntilYear)
        });
        if (res?.error) {
          setError(res.error);
          return;
        }
        if (res?.warning) setWarning(res.warning);
        const parts: string[] = [];
        if ((res?.created ?? 1) > 1) parts.push(`${res!.created} aktiviteter lades till i årshjulet.`);
        if (res?.notice) parts.push(res.notice);
        if (parts.length > 0) setNotice(parts.join(' '));
      }
      setForm(null);
      router.refresh();
    });
  }

  function remove(item: AnnualWheelItem) {
    if (!confirm(`Ta bort "${item.title}" ur årshjulet?`)) return;
    startTransition(async () => {
      const res = await deleteAnnualWheelItemAction(item.id);
      if (res?.error) {
        setError(res.error);
        return;
      }
      router.refresh();
    });
  }

  return (
    <div className="space-y-6 py-6">
      {schemaWarning ? (
        <div className="flex items-start gap-2 rounded-xl bg-movexum-pastell-orange px-3 py-2 text-[12.5px] text-movexum-morkorange">
          <Icon name="alert" size={14} />
          <span className="flex-1">{schemaWarning}</span>
          {canManageCategories || canEdit ? (
            <button
              type="button"
              onClick={repairSchema}
              disabled={repairing}
              className="shrink-0 rounded-md bg-movexum-morkorange/15 px-2 py-0.5 text-[12px] font-medium hover:bg-movexum-morkorange/25 disabled:opacity-60"
            >
              {repairing ? 'Reparerar…' : 'Försök reparera'}
            </button>
          ) : null}
        </div>
      ) : null}
      {readNotice ? (
        <div className="flex items-start gap-2 rounded-xl bg-movexum-pastell-orange px-3 py-2 text-[12.5px] text-movexum-morkorange">
          <Icon name="alert" size={14} />
          <span className="flex-1">{readNotice}</span>
        </div>
      ) : null}
      {notice ? (
        <div className="flex items-start gap-2 rounded-xl bg-canvas-muted px-3 py-2 text-[12.5px] text-foreground">
          <Icon name="check" size={14} />
          <span className="flex-1">{notice}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="shrink-0 opacity-70 hover:opacity-100"
            aria-label="Stäng"
          >
            <Icon name="x" size={12} />
          </button>
        </div>
      ) : null}
      {warning ? (
        <div className="flex items-start gap-2 rounded-xl bg-movexum-pastell-orange px-3 py-2 text-[12.5px] text-movexum-morkorange">
          <Icon name="alert" size={14} />
          <span className="flex-1">{warning}</span>
          <button
            type="button"
            onClick={() => setWarning(null)}
            className="shrink-0 opacity-70 hover:opacity-100"
            aria-label="Stäng"
          >
            <Icon name="x" size={12} />
          </button>
        </div>
      ) : null}
      {error && !form ? (
        <div className="flex items-start gap-2 rounded-xl bg-movexum-pastell-orange px-3 py-2 text-[12.5px] text-movexum-morkorange">
          <Icon name="alert" size={14} />
          <span className="flex-1">{error}</span>
          <button
            type="button"
            onClick={() => setError(null)}
            className="shrink-0 opacity-70 hover:opacity-100"
            aria-label="Stäng"
          >
            <Icon name="x" size={12} />
          </button>
        </div>
      ) : null}

      {/* Filterrad — en rad ovanför allt den styr (nyckeltal, hjul, listor, diagram, tabell). */}
      <div className="flex flex-wrap items-center gap-3">
        <FilterSelect
          label="År"
          value={String(year)}
          onChange={(v) => setYear(Number(v))}
          options={years.map((y) => ({ value: String(y), label: String(y) }))}
        />
        <CategoryFilter
          categories={categories}
          orphans={orphanCategories}
          selected={selectedCategories}
          counts={categoryPickerCounts}
          onChange={setSelectedCategories}
        />
        <FilterSelect
          label="Tagg"
          value={tag}
          onChange={(v) => setTag(v as AnnualWheelTag | 'all' | 'none')}
          options={[
            { value: 'all', label: 'Alla taggar' },
            ...ANNUAL_WHEEL_TAGS.map((t) => ({ value: t.id, label: t.label })),
            { value: 'none', label: 'Utan tagg' }
          ]}
        />
        <FilterSelect
          label="Ansvarig"
          value={responsible}
          onChange={setResponsible}
          options={[
            { value: 'all', label: 'Alla ansvariga' },
            ...people.map((p) => ({ value: p.id, label: p.name })),
            { value: 'none', label: 'Utan ansvarig' }
          ]}
        />
        <FilterSelect
          label="Period"
          value={period}
          onChange={(v) => setPeriod(v as AnnualWheelPeriodKey)}
          options={[
            { value: 'all', label: 'Hela året' },
            ...ANNUAL_WHEEL_QUARTERS.map((q) => ({
              value: quarterPeriodKey(q),
              label: annualWheelQuarterLabel(q)
            })),
            ...Array.from({ length: 12 }, (_, i) => i + 1).map((m) => ({
              value: monthPeriodKey(m),
              label: monthLongLabel(m)
            }))
          ]}
        />
        <FilterSelect
          label="Sortering"
          value={sort}
          onChange={(v) => setSort(isAnnualWheelSort(v) ? v : 'date')}
          options={ANNUAL_WHEEL_SORTS.map((s) => ({ value: s.id, label: s.label }))}
        />
        {activeFilters > 0 ? (
          <button
            type="button"
            onClick={() => {
              setSelectedCategories(new Set());
              setTag('all');
              setResponsible('all');
              setPeriod('all');
            }}
            className="inline-flex items-center gap-1 rounded-full bg-brand/10 px-2.5 py-1 text-[12px] font-medium text-brand hover:bg-brand/15"
          >
            <Icon name="x" size={11} /> Rensa {activeFilters === 1 ? 'filter' : `${activeFilters} filter`}
          </button>
        ) : null}
        <div className="ml-auto flex items-center gap-2">
          {canManageCategories ? (
            <button
              type="button"
              onClick={() => setManageCategories(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-default px-3 py-1.5 text-[13px] font-medium text-foreground-muted hover:border-strong hover:text-foreground"
            >
              <Icon name="filter" size={14} /> Kategorier
            </button>
          ) : null}
          <Link
            href={presentationHref}
            className="inline-flex items-center gap-1.5 rounded-lg border border-default px-3 py-1.5 text-[13px] font-medium text-foreground-muted hover:border-strong hover:text-foreground"
            title="Helskärmsläge för måndagsgenomgången — tar med aktuellt urval"
          >
            <Icon name="external" size={14} /> Presentera
          </Link>
          {canEdit ? (
            <button
              type="button"
              onClick={openCreate}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-medium text-brand-foreground hover:bg-brand-hover"
            >
              <Icon name="plus" size={14} /> Ny aktivitet
            </button>
          ) : null}
        </div>
      </div>

      {/* Nyckeltal — räknas på det filtrerade urvalet så alla siffror hänger ihop. */}
      <StatsRow
        stats={stats}
        previousTotal={hasPreviousYear ? prevFiltered.length : null}
        year={year}
        previousYear={previousYear}
        spark={load.map((r) => r.active)}
      />

      {/* Kvartal — snabbval. Samma state som Period-väljaren och hjulets ring. */}
      <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Markera kvartal">
        <button
          type="button"
          onClick={() => setPeriod('all')}
          aria-pressed={period === 'all'}
          className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[12px] transition-colors ${
            period === 'all'
              ? 'border-brand bg-brand/10 text-brand'
              : 'border-default text-foreground-muted hover:border-strong hover:text-foreground'
          }`}
        >
          Hela året
        </button>
        {ANNUAL_WHEEL_QUARTERS.map((q) => {
          const active = periodQuarter(period) === q;
          const count = filtered.filter((it) => itemInAnnualWheelPeriod(it, quarterPeriodKey(q))).length;
          return (
            <button
              key={q}
              type="button"
              onClick={() => toggleQuarterFocus(q)}
              aria-pressed={active}
              title={annualWheelQuarterLabel(q)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[12px] transition-colors ${
                active
                  ? 'border-brand bg-brand/10 text-brand'
                  : 'border-default text-foreground-muted hover:border-strong hover:text-foreground'
              }`}
            >
              Q{q}
              <span className="mx-tnum text-[11px] text-foreground-subtle">{count}</span>
            </button>
          );
        })}
        {periodMonth(period) !== null ? (
          <span className="inline-flex items-center gap-1 rounded-full bg-brand/10 px-2.5 py-1 text-[12px] font-medium text-brand">
            {annualWheelPeriodLabel(period)}
          </span>
        ) : null}
      </div>

      <div className="grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,520px)_minmax(0,1fr)]">
        {/* Hjulet */}
        <section className="min-w-0">
          <Wheel
            items={wheelItems}
            year={year}
            categories={categories}
            onPick={pickFromWheel}
            onEdit={canEdit ? openEdit : undefined}
            selectedCategories={selectedCategories}
            onToggleCategory={toggleCategory}
            todayAngle={todayAngle}
            currentMonth={currentMonth}
            monthFocus={periodMonth(period)}
            onFocusMonth={toggleMonthFocus}
            quarterFocus={periodQuarter(period)}
            onFocusQuarter={toggleQuarterFocus}
            focusIds={periodIds}
            next={next}
          />
          {next ? <NextCaption next={next} /> : null}
          <Legend
            categories={categories}
            orphans={orphanCategories}
            selected={selectedCategories}
            onToggle={(id) => toggleCategory(id)}
            onClear={() => setSelectedCategories(new Set())}
          />
        </section>

        {/* Odaterade + snabböversikt */}
        <section className="space-y-4">
          {undated.length > 0 ? (
            <div className="min-w-0">
              <h3 className="mb-1 font-heading text-[14px] font-semibold text-foreground">
                Helårs- / återkommande aktiviteter
              </h3>
              <p className="mb-2 text-[11.5px] text-foreground-subtle">Ligger i hjulets mitt — utan fast månad.</p>
              <ul className="space-y-0.5">
                {undated.map((it) => (
                  <ItemPill
                    key={it.id}
                    item={it}
                    categories={categories}
                    onEdit={canEdit ? openEdit : undefined}
                    onDelete={canEdit ? remove : undefined}
                  />
                ))}
              </ul>
            </div>
          ) : null}

          {/* Inline (boxlös, § 30.5bis) — ingen egen scrollruta; listan flödar med sidan. */}
          <div className={`min-w-0 ${undated.length > 0 ? 'border-t border-default pt-4' : ''}`}>
            <div className="mb-1 flex items-center justify-between gap-2">
              <h3 className="font-heading text-[14px] font-semibold text-foreground">
                Per månad
                <span className="mx-tnum ml-1.5 text-[11px] font-normal text-foreground-subtle">
                  {periodCount} {periodCount === 1 ? 'aktivitet' : 'aktiviteter'}
                </span>
              </h3>
              {period !== 'all' ? (
                <button
                  type="button"
                  onClick={() => setPeriod('all')}
                  className="inline-flex items-center gap-1 rounded-full bg-brand/10 px-2 py-0.5 text-[11px] font-medium text-brand hover:bg-brand/15"
                  title="Visa hela året"
                >
                  {annualWheelPeriodLabel(period)}
                  <Icon name="x" size={11} />
                </button>
              ) : null}
            </div>
            {filtered.length === 0 ? (
              <p className="py-6 text-center text-[13px] text-foreground-muted">
                Inga aktiviteter matchar filtret för {year}.
              </p>
            ) : (
              <div>
                {byMonth
                  .slice(1)
                  .map((monthItems, idx) => ({ monthItems, m: idx + 1 }))
                  .filter(({ m }) => periodMonthSet.has(m))
                  .map(({ monthItems, m }) =>
                    monthItems.length > 0 ? (
                      <div key={m} className="pb-3 pt-2">
                        <div className="mb-1 flex items-baseline justify-between gap-2 border-b border-default px-1.5 pb-1">
                          <span className="inline-flex items-center gap-1.5 font-heading text-[12.5px] font-semibold text-foreground">
                            {monthLongLabel(m)}
                            {m === currentMonth ? (
                              <span className="rounded-full bg-brand/10 px-1.5 py-px text-[10px] font-medium text-brand">Nu</span>
                            ) : null}
                          </span>
                          <span className="mx-tnum shrink-0 text-[11px] text-foreground-subtle">
                            Q{quarterForMonth(m)} · {monthItems.length}{' '}
                            {monthItems.length === 1 ? 'aktivitet' : 'aktiviteter'}
                          </span>
                        </div>
                        <ul className="space-y-0.5">
                          {monthItems.map((it) => (
                            <ItemPill
                              key={it.id}
                              item={it}
                              categories={categories}
                              highlighted={highlightId === it.id}
                              onEdit={canEdit ? openEdit : undefined}
                              onDelete={canEdit ? remove : undefined}
                            />
                          ))}
                        </ul>
                      </div>
                    ) : period !== 'all' ? (
                      <p key={m} className="py-4 text-center text-[12.5px] text-foreground-muted">
                        Inga aktiviteter i {monthLongLabel(m).toLowerCase()}.
                      </p>
                    ) : null
                  )}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Analys — linjer och fördelningar; klick på tagg/ansvarig filtrerar allt ovan. */}
      <div className="flex flex-wrap items-baseline justify-between gap-2 pt-2">
        <div>
          <div className="text-[10.5px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">Analys</div>
          <h2 className="font-heading text-[18px] font-semibold text-foreground">Så fördelar sig året</h2>
        </div>
        <span className="text-[12px] text-foreground-subtle">
          Räknas på {filtered.length} {filtered.length === 1 ? 'aktivitet' : 'aktiviteter'} i det aktuella urvalet
          {hasPreviousYear ? ` · jämförs med ${previousYear}` : ''}
        </span>
      </div>
      <div className="grid grid-cols-1 gap-x-10 gap-y-6 lg:grid-cols-3">
        <DashSection className="lg:col-span-2">
          <MonthlyLoadChart
            load={load}
            previous={prevLoad}
            year={year}
            previousYear={previousYear}
            today={today}
            mode={loadMode}
            onModeChange={setLoadMode}
          />
        </DashSection>
        <DashSection title="Per kategori" subtitle={`Fördelning av ${filtered.length} aktiviteter`}>
          <CategoryShareBar counts={categoryCounts} categories={categories} total={filtered.length} />
          <div className="mt-5">
            <div className="mb-2 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-foreground-subtle">
              Per kvartal
            </div>
            <QuarterStrip counts={quarterCounts} currentQuarter={currentMonth ? quarterForMonth(currentMonth) : null} />
          </div>
        </DashSection>
      </div>

      <div className="grid grid-cols-1 gap-x-10 gap-y-6 lg:grid-cols-2">
        <DashSection title="Per tagg" subtitle="En aktivitet med flera taggar räknas i varje tagg · klicka för att filtrera">
          <HBarList
            rows={tagRows(tagCounts, tag, (value) =>
              setTag(tag === value ? 'all' : (value as AnnualWheelTag | 'none'))
            )}
            emptyText="Inga aktiviteter matchar filtret."
          />
        </DashSection>
        <DashSection title="Per ansvarig" subtitle="Vem som äger flest aktiviteter · klicka för att filtrera">
          <HBarList
            rows={responsibleRows(responsibleCounts, responsible, (value) =>
              setResponsible(responsible === value ? 'all' : value)
            )}
            emptyText="Inga aktiviteter matchar filtret."
          />
        </DashSection>
      </div>

      {/* Tabell (månad × spår) — speglar Excel-vyn */}
      <section className="border-t border-default pt-4">
        <h3 className="mb-3 font-heading text-[14px] font-semibold text-foreground">
          Verksamhetstabell {year}
          {period !== 'all' ? (
            <span className="ml-1.5 text-[12px] font-normal text-foreground-subtle">
              · {annualWheelPeriodLabel(period)}
            </span>
          ) : null}
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-[12px]">
            <thead>
              <tr className="text-left text-foreground-subtle">
                <th className="sticky left-0 bg-canvas/85 px-2 py-1.5 font-medium backdrop-blur-sm">Månad</th>
                {tableTags.map((t) => (
                  <th key={t} className="min-w-[170px] px-2 py-1.5 font-medium">
                    {annualWheelTagLabel(t)}
                  </th>
                ))}
                <th className="min-w-[170px] px-2 py-1.5 font-medium">Utan tagg</th>
              </tr>
            </thead>
            <tbody>
              {tableRows.map((row) => (
                <tr
                  key={row.month}
                  className={`border-t align-top ${
                    row.month === currentMonth ? 'border-brand/30 bg-brand/5' : 'border-default'
                  } ${row.month % 3 === 1 && row.month > 1 ? 'border-t-2' : ''}`}
                >
                  <th
                    className={`sticky left-0 px-2 py-1.5 text-left font-medium text-foreground ${
                      row.month === currentMonth ? 'bg-brand/5' : 'bg-canvas/85 backdrop-blur-sm'
                    }`}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      {row.monthLabel}
                      {row.month === currentMonth ? (
                        <span className="inline-block h-1.5 w-1.5 rounded-full bg-brand" aria-hidden />
                      ) : null}
                    </span>
                    {row.month % 3 === 1 ? (
                      <span className="ml-1 text-[10px] font-normal text-foreground-subtle">Q{row.quarter}</span>
                    ) : null}
                  </th>
                  {row.cells.map((cell) => (
                    <td key={cell.tag ?? '__untagged'} className="px-2 py-1.5">
                      <div className="flex flex-col gap-1">
                        {cell.items.map((it) => (
                          <span
                            key={it.id}
                            className="flex items-start gap-1.5 whitespace-nowrap text-foreground-muted"
                            title={`${it.title} · ${annualWheelRangeLabel(it)}${it.responsible_name ? ` · ${it.responsible_name}` : ''}`}
                          >
                            <span
                              className="mt-[5px] inline-block h-2 w-2 shrink-0 rounded-full"
                              style={{ background: colorVar(it.category) }}
                              aria-hidden
                            />
                            <span className="min-w-0">
                              {it.day || isAnnualWheelPeriod(it) ? (
                                <span className="mx-tnum mr-1 font-medium text-foreground-subtle">
                                  {annualWheelShortRangeLabel(it)}
                                </span>
                              ) : null}
                              <span className="font-medium text-foreground">{it.title}</span>
                              {it.responsible_name ? (
                                <span className="text-foreground-subtle"> · {it.responsible_name}</span>
                              ) : null}
                            </span>
                          </span>
                        ))}
                      </div>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {form ? (
        <EditorModal
          form={form}
          categories={categories}
          setForm={setForm}
          onSubmit={submitForm}
          onClose={() => setForm(null)}
          pending={pending}
          error={error}
          people={people}
          goalPanel={(() => {
            const saved = form.id ? items.find((i) => i.id === form.id) : undefined;
            if (!saved) return null;
            const teams = teamsByItem[saved.id] ?? [];
            return (
              <>
                {teams.length > 0 ? (
                  <div className="border-b border-default pb-3">
                    <LinkedTeams teams={teams} compact />
                  </div>
                ) : null}
                <ActivityGoalPanel
                  kind="annual_wheel"
                  id={saved.id}
                  options={goalOptions}
                  selected={saved.goal_indicators ?? []}
                  plannedParticipants={saved.planned_participants ?? null}
                  outcome={isActivityOutcome(saved.outcome_verdict) ? saved.outcome_verdict : null}
                  completedAt={saved.completed_at}
                  viaEvents={eventsByItem[saved.id]}
                  canEdit={canEdit}
                />
              </>
            );
          })()}
        />
      ) : null}

      {manageCategories && canManageCategories ? (
        <CategoryManagerModal
          categories={categories}
          items={items}
          onClose={() => setManageCategories(false)}
        />
      ) : null}
    </div>
  );
}

function Legend({
  categories,
  orphans,
  selected,
  onToggle,
  onClear
}: {
  categories: AnnualWheelCategoryDef[];
  orphans: string[];
  selected: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onClear: () => void;
}) {
  const any = selected.size > 0;
  const chip = (id: string, label: string, color: string, orphan = false) => {
    const active = selected.has(id);
    return (
      <button
        key={id}
        type="button"
        onClick={() => onToggle(id)}
        aria-pressed={active}
        title={orphan ? 'Kategorin har tagits bort — välj en ny på aktiviteten.' : 'Klicka för att välja (flera kan väljas)'}
        className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[12px] transition-colors ${
          active
            ? 'border-brand/40 bg-brand/10 text-foreground'
            : any
              ? 'border-transparent text-foreground-subtle hover:text-foreground'
              : 'border-transparent text-foreground-muted hover:text-foreground'
        }`}
      >
        <span
          className="inline-block h-2.5 w-2.5 rounded-sm"
          style={{ background: color, opacity: any && !active ? 0.4 : 1 }}
          aria-hidden
        />
        {label}
        {orphan ? <span className="text-foreground-subtle">(borttagen)</span> : null}
      </button>
    );
  };
  return (
    <div className="mt-2 flex flex-wrap items-center justify-center gap-x-1.5 gap-y-1">
      {categories.map((c) => chip(c.id, c.label, annualWheelColorVar(c.token)))}
      {orphans.map((key) => chip(key, key, annualWheelColorVar(undefined), true))}
      {any ? (
        <button
          type="button"
          onClick={onClear}
          className="ml-1 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-medium text-brand hover:bg-brand/10"
        >
          <Icon name="x" size={11} /> Visa alla
        </button>
      ) : null}
    </div>
  );
}

/**
 * Liten datumbricka (mini-kalenderblad) per aktivitet: dag + månad när ett
 * specifikt datum är satt, bara månad för månadsaktiviteter, och en
 * kalenderikon för helårs-/återkommande poster.
 */
function DateBadge({ item }: { item: AnnualWheelItem }) {
  const month = item.month ?? null;
  const day = item.day ?? null;
  if (isAnnualWheelPeriod(item)) {
    const endMonth = item.end_month ?? null;
    const endDay = item.end_day ?? null;
    const sameMonth = endMonth === month;
    if (day && endDay) {
      // Flerdagars-event med datum: visa från- och till-DAG ("26 → 27" + AUG),
      // inte månad-till-månad. Går perioden över ett månadsskifte visas
      // respektive månad under varje dag ("30 AUG → 2 SEP").
      return (
        <span
          className="flex h-9 w-9 shrink-0 flex-col items-center justify-center rounded-lg border border-default bg-canvas-subtle leading-none"
          aria-hidden
        >
          {sameMonth ? (
            <>
              <span className="mx-tnum flex items-center gap-0.5 text-[11px] font-semibold text-foreground">
                {day}
                <span className="text-[8px] text-foreground-subtle">→</span>
                {endDay}
              </span>
              <span className="mt-0.5 text-[8px] font-semibold uppercase tracking-wide text-foreground-subtle">
                {monthShortLabel(month)}
              </span>
            </>
          ) : (
            <>
              <span className="mx-tnum text-[9px] font-semibold text-foreground">
                {day} <span className="text-[7px] uppercase text-foreground-subtle">{monthShortLabel(month)}</span>
              </span>
              <span className="my-px text-[7px] text-foreground-subtle">→</span>
              <span className="mx-tnum text-[9px] font-semibold text-foreground">
                {endDay} <span className="text-[7px] uppercase text-foreground-subtle">{monthShortLabel(endMonth)}</span>
              </span>
            </>
          )}
        </span>
      );
    }
    // Kampanj utan dagar: "JAN → FEB".
    return (
      <span
        className="flex h-9 w-9 shrink-0 flex-col items-center justify-center rounded-lg border border-default bg-canvas-subtle leading-none"
        aria-hidden
      >
        <span className="text-[8.5px] font-semibold uppercase tracking-wide text-foreground">
          {monthShortLabel(month)}
        </span>
        <span className="my-0.5 text-[8px] text-foreground-subtle">→</span>
        <span className="text-[8.5px] font-semibold uppercase tracking-wide text-foreground">
          {monthShortLabel(endMonth)}
        </span>
      </span>
    );
  }
  return (
    <span
      className="flex h-9 w-9 shrink-0 flex-col items-center justify-center rounded-lg border border-default bg-canvas-subtle leading-none"
      aria-hidden
    >
      {month === null ? (
        <Icon name="calendar" size={14} className="text-foreground-subtle" />
      ) : day ? (
        <>
          <span className="mx-tnum text-[13px] font-semibold text-foreground">{day}</span>
          <span className="mt-0.5 text-[8px] font-semibold uppercase tracking-wide text-foreground-subtle">
            {monthShortLabel(month)}
          </span>
        </>
      ) : (
        <span className="text-[10px] font-semibold uppercase tracking-wide text-foreground-muted">
          {monthShortLabel(month)}
        </span>
      )}
    </span>
  );
}

function ItemPill({
  item,
  categories,
  highlighted = false,
  onEdit,
  onDelete
}: {
  item: AnnualWheelItem;
  categories: AnnualWheelCategoryDef[];
  /** Lyfts fram (klickad i hjulet) — mjuk brand-ton som tonar bort. */
  highlighted?: boolean;
  onEdit?: (item: AnnualWheelItem) => void;
  onDelete?: (item: AnnualWheelItem) => void;
}) {
  const tagText = (item.tags ?? []).map((t) => annualWheelTagLabel(t)).join(' · ');
  return (
    <li
      id={`aw-item-${item.id}`}
      className={`group flex items-center gap-2.5 rounded-xl px-1.5 py-1.5 transition-colors duration-500 hover:bg-canvas-subtle ${
        highlighted ? 'bg-brand/10 ring-1 ring-brand/30' : ''
      }`}
    >
      <DateBadge item={item} />
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 text-[13px] leading-snug">
          <span
            className="inline-block h-2 w-2 shrink-0 rounded-full"
            style={{ background: annualWheelCategoryColorVar(item.category, categories) }}
            aria-hidden
          />
          <span className="min-w-0 truncate font-medium text-foreground">{item.title}</span>
        </p>
        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 pl-3.5 text-[11px] text-foreground-subtle">
          <span
            className="mx-tnum shrink-0 rounded-md bg-canvas-subtle px-1.5 py-0.5 font-medium text-foreground-muted"
            title={annualWheelRangeLabel(item)}
          >
            {annualWheelShortRangeLabel(item)}
          </span>
          {item.responsible_name ? (
            <span className="truncate" title={`Ansvarig: ${item.responsible_name}`}>
              {item.responsible_name}
            </span>
          ) : null}
          {tagText ? <span className="truncate">{tagText}</span> : null}
        </div>
      </div>
      {onEdit ? (
        <button
          type="button"
          onClick={() => onEdit(item)}
          className="shrink-0 rounded-md p-1 text-foreground-subtle transition-colors hover:bg-canvas-muted hover:text-brand"
          aria-label="Redigera"
        >
          <Icon name="pencil" size={13} />
        </button>
      ) : null}
      {onDelete ? (
        <button
          type="button"
          onClick={() => onDelete(item)}
          className="shrink-0 rounded-md p-1 text-foreground-subtle transition-colors hover:bg-canvas-muted hover:text-movexum-orange"
          aria-label="Ta bort"
        >
          <Icon name="trash" size={13} />
        </button>
      ) : null}
    </li>
  );
}

/**
 * Kategorifilter med kryssrutor — bocka i/ur de kategorier som ska visas.
 * Internt är tomt val = "alla" (samma state som legenden och hjulets ringar),
 * men menyn visar det som att ALLA rutor är ibockade: att bocka ur en kategori
 * väljer då resten, och när alla åter är ibockade nollställs valet till "alla".
 */
function CategoryFilter({
  categories,
  orphans,
  selected,
  counts,
  onChange
}: {
  categories: AnnualWheelCategoryDef[];
  orphans: string[];
  selected: ReadonlySet<AnnualWheelCategory>;
  counts: ReadonlyMap<string, number>;
  onChange: (next: ReadonlySet<AnnualWheelCategory>) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const rows: { id: string; label: string; color: string; orphan: boolean }[] = [
    ...categories.map((c) => ({ id: c.id, label: c.label, color: annualWheelColorVar(c.token), orphan: false })),
    ...orphans.map((key) => ({ id: key, label: key, color: annualWheelColorVar(undefined), orphan: true }))
  ];
  const allIds = rows.map((r) => r.id);
  const showAll = selected.size === 0;
  const isChecked = (id: string) => showAll || selected.has(id);
  const checkedCount = showAll ? allIds.length : allIds.filter((id) => selected.has(id)).length;

  function toggle(id: string) {
    const next = new Set<AnnualWheelCategory>(showAll ? allIds : selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    // Alla ibockade igen → tillbaka till "alla" (tomt val), så hjul/legend
    // inte tonar ned något i onödan.
    onChange(next.size >= allIds.length ? new Set() : next);
  }

  function solo(id: string) {
    onChange(new Set([id]));
  }

  const summary = showAll
    ? 'Alla kategorier'
    : checkedCount === 1
      ? (rows.find((r) => selected.has(r.id))?.label ?? '1 kategori')
      : `${checkedCount} av ${allIds.length} kategorier`;

  return (
    <div ref={ref} className="relative flex items-center gap-1.5 text-[12px] text-foreground-subtle">
      <span>Kategori</span>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title="Bocka i eller ur de kategorier som ska visas"
        className={`inline-flex items-center gap-1.5 rounded-lg border bg-surface px-2 py-1.5 text-[13px] text-foreground ${
          showAll ? 'border-default' : 'border-brand/40'
        }`}
      >
        {!showAll ? (
          <span className="flex items-center -space-x-0.5" aria-hidden>
            {rows
              .filter((r) => selected.has(r.id))
              .slice(0, 4)
              .map((r) => (
                <span key={r.id} className="inline-block h-2.5 w-2.5 rounded-sm ring-1 ring-surface" style={{ background: r.color }} />
              ))}
          </span>
        ) : null}
        <span>{summary}</span>
        <Icon name="chevdown" size={12} />
      </button>
      {open ? (
        <div
          role="listbox"
          aria-multiselectable
          aria-label="Kategorier att visa"
          className="absolute left-0 top-full z-30 mt-1 min-w-[240px] rounded-xl border border-default bg-surface p-1.5 shadow-lg shadow-movexum-svart/10"
        >
          <div className="flex items-center justify-between gap-2 px-2 pb-1.5 pt-1 text-[11.5px] text-foreground-subtle">
            <span>
              {checkedCount} av {allIds.length} visas
            </span>
            <button
              type="button"
              onClick={() => onChange(new Set())}
              disabled={showAll}
              className="font-medium text-brand hover:underline disabled:cursor-default disabled:text-foreground-subtle disabled:no-underline"
            >
              Visa alla
            </button>
          </div>
          <ul className="max-h-72 overflow-y-auto">
            {rows.map((r) => {
              const checked = isChecked(r.id);
              const n = counts.get(r.id) ?? 0;
              return (
                <li key={r.id} className="group flex items-center gap-1">
                  <label
                    className={`flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-[13px] hover:bg-canvas-subtle ${
                      checked ? 'text-foreground' : 'text-foreground-subtle'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggle(r.id)}
                      className="h-3.5 w-3.5 shrink-0 accent-[var(--color-brand)]"
                      aria-label={`Visa ${r.label}`}
                    />
                    <span
                      className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm"
                      style={{ background: r.color, opacity: checked ? 1 : 0.4 }}
                      aria-hidden
                    />
                    <span className="truncate">
                      {r.label}
                      {r.orphan ? <span className="text-foreground-subtle"> (borttagen)</span> : null}
                    </span>
                    <span className="mx-tnum ml-auto text-[11px] text-foreground-subtle">{n}</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => solo(r.id)}
                    title={`Visa bara ${r.label}`}
                    className="shrink-0 rounded-md px-1.5 py-1 text-[11px] font-medium text-brand opacity-0 hover:bg-brand/10 focus:opacity-100 group-hover:opacity-100"
                  >
                    Bara
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function FilterSelect({
  label,
  value,
  onChange,
  options
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
}) {
  return (
    <label className="flex items-center gap-1.5 text-[12px] text-foreground-subtle">
      <span>{label}</span>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="rounded-lg border border-default bg-surface px-2 py-1.5 text-[13px] text-foreground"
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function EditorModal({
  form,
  categories,
  setForm,
  onSubmit,
  onClose,
  pending,
  error,
  people,
  goalPanel = null
}: {
  form: FormState;
  categories: AnnualWheelCategoryDef[];
  setForm: (f: FormState) => void;
  onSubmit: () => void;
  onClose: () => void;
  pending: boolean;
  error: string | null;
  people: AssignableResource[];
  /** "Mål & genomförande" för en sparad post (§ 53.4) — sparas för sig. */
  goalPanel?: React.ReactNode;
}) {
  const yearNow = new Date().getFullYear();
  const yearOptions = [yearNow - 1, yearNow, yearNow + 1, yearNow + 2];
  if (!yearOptions.includes(form.year)) yearOptions.push(form.year);
  yearOptions.sort((a, b) => a - b);

  // Period och upprepning är avancerade val — hopfällda tills man slår på
  // dem, så dialogen inte känns som ett formulär för allt på en gång.
  const [periodOpen, setPeriodOpen] = useState(form.endMonth !== '');
  const [repeatOpen, setRepeatOpen] = useState(form.repeat !== 'none');
  const hasMonth = form.month !== '';

  // Nollställ dagen om den inte finns i den nya månaden/året (t.ex. 31 → april).
  function clampedDay(year: number, month: string, day: string): string {
    if (month === '' || day === '') return month === '' ? '' : day;
    return Number(day) > daysInMonth(year, Number(month)) ? '' : day;
  }

  function togglePeriod(on: boolean) {
    setPeriodOpen(on);
    if (!on) setForm({ ...form, endMonth: '', endDay: '' });
  }

  function toggleRepeat(on: boolean) {
    setRepeatOpen(on);
    // "Upprepa" i ett årshjul betyder i första hand SAMMA DATUM VARJE ÅR —
    // det är därför standardvalet (för daterade OCH odaterade aktiviteter).
    // Varje månad/varannan/kvartal väljs uttryckligen i "Hur ofta"; tidigare
    // förvaldes 'monthly' för daterade poster, vilket gjorde att ett "upprepa"
    // tyst blev en förekomst i varje månad under året.
    setForm({
      ...form,
      repeat: on ? 'yearly' : 'none',
      repeatUntilMonth: on ? form.repeatUntilMonth : '',
      repeatUntilYear: on ? form.repeatUntilYear : ''
    });
  }

  const inputCls =
    'w-full rounded-lg border border-default bg-canvas px-2.5 py-1.5 text-[13px] text-foreground disabled:opacity-50';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-movexum-svart/40 p-4"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="max-h-[calc(100vh-3rem)] w-full max-w-xl overflow-y-auto rounded-2xl border border-default bg-surface shadow-lg shadow-movexum-svart/20"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-default bg-surface/95 px-5 py-3.5 backdrop-blur-sm">
          <div>
            <h3 className="font-heading text-[16px] font-semibold text-foreground">
              {form.id ? 'Redigera aktivitet' : 'Ny aktivitet'}
            </h3>
            <p className="mt-0.5 text-[12px] text-foreground-subtle">
              {form.id
                ? 'Ändringarna sparas fält för fält och loggas.'
                : 'Titel, kategori och när — resten är valfritt.'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md p-1 text-foreground-subtle hover:bg-canvas-subtle hover:text-foreground"
            aria-label="Stäng"
          >
            <Icon name="x" size={16} />
          </button>
        </div>

        <div className="space-y-5 px-5 py-4">
          {/* ── Vad ─────────────────────────────────────────────────────── */}
          <section className="space-y-3">
            <Field label="Titel">
              <input
                type="text"
                value={form.title}
                maxLength={200}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                className={`${inputCls} text-[14px]`}
                placeholder="t.ex. LinkedIn-kampanj, Styrelsemöte, Strategidagar"
                autoFocus
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Kategori">
                <select
                  value={form.category}
                  onChange={(e) => setForm({ ...form, category: e.target.value })}
                  className={inputCls}
                >
                  {categories.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.label}
                    </option>
                  ))}
                  {/* Posten kan peka på en raderad kategori — visa den så den inte
                      byts tyst, men uppmuntra ett aktivt val. */}
                  {form.category && !categories.some((c) => c.id === form.category) ? (
                    <option value={form.category}>{form.category} (borttagen)</option>
                  ) : null}
                </select>
              </Field>
              <Field label="Ansvarig">
                <select
                  value={form.responsible}
                  onChange={(e) => setForm({ ...form, responsible: e.target.value })}
                  className={inputCls}
                >
                  <option value="">Ingen ansvarig</option>
                  {people.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          </section>

          {/* ── När ─────────────────────────────────────────────────────── */}
          <section className="space-y-3">
            <SectionHeading icon="calendar" label="När" />
            <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-3">
              <Field label="År">
                <select
                  value={String(form.year)}
                  onChange={(e) => {
                    const year = Number(e.target.value);
                    setForm({ ...form, year, day: clampedDay(year, form.month, form.day) });
                  }}
                  className={inputCls}
                >
                  {yearOptions.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Månad">
                <select
                  value={form.month}
                  onChange={(e) => {
                    const month = e.target.value;
                    setForm({
                      ...form,
                      month,
                      day: clampedDay(form.year, month, form.day),
                      // Utan månad finns ingen period, och bara ÅRLIG upprepning.
                      ...(month === ''
                        ? {
                            endMonth: '',
                            endDay: '',
                            repeat: (form.repeat === 'yearly' ? 'yearly' : 'none') as AnnualWheelRepeat
                          }
                        : {})
                    });
                    if (month === '') {
                      setPeriodOpen(false);
                      if (form.repeat !== 'yearly') setRepeatOpen(false);
                    }
                  }}
                  className={inputCls}
                >
                  <option value="">Helår / återkommande</option>
                  {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => (
                    <option key={m} value={String(m)}>
                      {monthLongLabel(m)} (Q{quarterForMonth(m)})
                    </option>
                  ))}
                </select>
              </Field>
            </div>

            {hasMonth ? (
              <DayCalendar
                year={form.year}
                month={Number(form.month)}
                selected={form.day === '' ? null : Number(form.day)}
                onSelect={(d) => setForm({ ...form, day: d === null ? '' : String(d) })}
              />
            ) : (
              <p className="rounded-xl border border-dashed border-default bg-canvas-subtle px-3 py-2.5 text-[12px] text-foreground-muted">
                Utan månad gäller aktiviteten hela året. Välj en månad för att sätta datum,
                period eller upprepning.
              </p>
            )}

            {/* Period */}
            <ToggleRow
              icon="target"
              label="Pågår över tid"
              hint={
                periodOpen && form.endMonth !== ''
                  ? `Till ${form.endDay !== '' ? `${form.endDay} ` : ''}${monthLongLabel(Number(form.endMonth)).toLowerCase()}`
                  : 'Kampanj eller projekt med start och slut'
              }
              checked={periodOpen}
              disabled={!hasMonth}
              onChange={togglePeriod}
            >
              <div className="grid grid-cols-2 gap-3">
                <Field label="Slutmånad">
                  <select
                    value={form.endMonth}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        endMonth: e.target.value,
                        endDay: e.target.value === '' ? '' : form.endDay
                      })
                    }
                    className={inputCls}
                  >
                    <option value="">Välj slutmånad…</option>
                    {Array.from({ length: 12 }, (_, i) => i + 1)
                      .filter((m) => m >= Number(form.month))
                      .map((m) => (
                        <option key={m} value={String(m)}>
                          {monthLongLabel(m)}
                        </option>
                      ))}
                  </select>
                </Field>
                <Field label="Slutdag">
                  <select
                    value={form.endDay}
                    disabled={form.endMonth === ''}
                    onChange={(e) => setForm({ ...form, endDay: e.target.value })}
                    className={inputCls}
                  >
                    <option value="">Månadens sista dag</option>
                    {form.endMonth !== ''
                      ? Array.from(
                          { length: daysInMonth(form.year, Number(form.endMonth)) },
                          (_, i) => i + 1
                        ).map((d) => (
                          <option key={d} value={String(d)}>
                            {d} {monthLongLabel(Number(form.endMonth)).toLowerCase()}
                          </option>
                        ))
                      : null}
                  </select>
                </Field>
              </div>
            </ToggleRow>

            {/* Upprepning (bara vid nyskapande — serien expanderas då). */}
            {!form.id ? (
              <ToggleRow
                icon="copy"
                label="Upprepa"
                hint={
                  repeatOpen && form.repeat !== 'none'
                    ? seriesPreviewLabel(form)
                    : hasMonth
                      ? 'Samma datum varje år — eller varje månad/kvartal'
                      : 'Samma helårsaktivitet varje år'
                }
                checked={repeatOpen}
                onChange={toggleRepeat}
              >
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Hur ofta">
                    <select
                      value={form.repeat}
                      onChange={(e) => setForm({ ...form, repeat: e.target.value as AnnualWheelRepeat })}
                      className={inputCls}
                    >
                      {/* Varje år först — det är standardvalet och det vanligaste i ett årshjul. */}
                      {[...ANNUAL_WHEEL_REPEATS]
                        .filter((r) => r.id !== 'none' && (hasMonth || r.id === 'yearly'))
                        .sort((a, b) => Number(b.id === 'yearly') - Number(a.id === 'yearly'))
                        .map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.label}
                          </option>
                        ))}
                    </select>
                  </Field>
                  {form.repeat === 'yearly' ? (
                    <Field label="T.o.m. år">
                      <select
                        value={form.repeatUntilYear}
                        onChange={(e) => setForm({ ...form, repeatUntilYear: e.target.value })}
                        className={inputCls}
                      >
                        <option value="">{form.year + ANNUAL_WHEEL_DEFAULT_SERIES_YEARS - 1} (tre år)</option>
                        {Array.from({ length: ANNUAL_WHEEL_MAX_SERIES_YEARS - 1 }, (_, i) => form.year + 1 + i).map(
                          (y) => (
                            <option key={y} value={String(y)}>
                              {y}
                            </option>
                          )
                        )}
                      </select>
                    </Field>
                  ) : (
                    <Field label="T.o.m.">
                      <select
                        value={form.repeatUntilMonth}
                        onChange={(e) => setForm({ ...form, repeatUntilMonth: e.target.value })}
                        className={inputCls}
                      >
                        <option value="">December</option>
                        {Array.from({ length: 12 }, (_, i) => i + 1)
                          .filter((m) => m >= Number(form.month))
                          .map((m) => (
                            <option key={m} value={String(m)}>
                              {monthLongLabel(m)}
                            </option>
                          ))}
                      </select>
                    </Field>
                  )}
                </div>
              </ToggleRow>
            ) : null}
          </section>

          {/* ── Taggar ──────────────────────────────────────────────────── */}
          <section className="space-y-2">
            <SectionHeading icon="filter" label="Taggar" hint="valfritt — för uppföljning" />
            {(['marknad', 'verksamhet'] as const).map((group) => (
              <div key={group} className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 w-[86px] shrink-0 text-[11px] font-medium text-foreground-subtle">
                  {ANNUAL_WHEEL_TAG_GROUP_LABELS[group]}
                </span>
                {annualWheelTagsInGroup(group).map((t) => {
                  const active = form.tags.includes(t.id);
                  return (
                    <button
                      key={t.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() =>
                        setForm({
                          ...form,
                          tags: active ? form.tags.filter((x) => x !== t.id) : [...form.tags, t.id]
                        })
                      }
                      className={`rounded-full border px-2.5 py-0.5 text-[12px] transition-colors ${
                        active
                          ? 'border-brand bg-brand/10 font-medium text-brand'
                          : 'border-default text-foreground-muted hover:border-strong hover:text-foreground'
                      }`}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>
            ))}
          </section>

          {/* ── Anteckning ──────────────────────────────────────────────── */}
          <Field label="Anteckning (valfritt)">
            <textarea
              value={form.notes}
              maxLength={2000}
              rows={2}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
              className={inputCls}
            />
          </Field>

          {error ? (
            <p className="flex items-start gap-2 rounded-lg bg-movexum-pastell-orange px-3 py-2 text-[12.5px] text-movexum-morkorange">
              <Icon name="alert" size={14} />
              <span>{error}</span>
            </p>
          ) : null}

          {goalPanel ? (
            <div className="space-y-2 rounded-xl border border-default p-3">
              <div className="flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
                <Icon name="target" size={13} /> Mål &amp; genomförande
              </div>
              {goalPanel}
            </div>
          ) : null}
        </div>

        <div className="sticky bottom-0 flex items-center justify-end gap-2 border-t border-default bg-surface/95 px-5 py-3 backdrop-blur-sm">
          {form.id ? (
            // Uppföljning av en kampanj/aktivitet (§ 47.4): öppnar "Ny enkät"
            // förkopplad till posten. Bara för sparade poster (id krävs).
            <Link
              href={`/inflode/utvardering/new?for=${encodeURIComponent(`annual_wheel:${form.id}`)}`}
              className="mr-auto inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-[13px] text-foreground-muted hover:text-brand"
              title="Skapa en enkät som följer upp den här aktiviteten"
            >
              <Icon name="link" size={13} /> Skapa uppföljning
            </Link>
          ) : null}
          {form.id ? (
            // Genomförandet (§ 53): ett event med deltagarlista som pekar
            // tillbaka på den här aktiviteten — namn och datum förifylls.
            <Link
              href={`/inflode/events/new?fran=${encodeURIComponent(form.id)}`}
              className="inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-[13px] text-foreground-muted hover:text-brand"
              title="Skapa ett event med deltagarlista för den här aktiviteten"
            >
              <Icon name="calendar" size={13} /> Skapa event
            </Link>
          ) : null}
          <button
            type="button"
            onClick={onClose}
            disabled={pending}
            className="rounded-lg px-3 py-1.5 text-[13px] text-foreground-muted hover:text-foreground"
          >
            Avbryt
          </button>
          <button
            type="button"
            onClick={onSubmit}
            disabled={pending}
            className="rounded-lg bg-brand px-4 py-1.5 text-[13px] font-medium text-brand-foreground hover:bg-brand-hover disabled:opacity-60"
          >
            {pending ? 'Sparar…' : form.id ? 'Spara ändringar' : 'Lägg till'}
          </button>
        </div>
      </div>
    </div>
  );
}

function SectionHeading({ icon, label, hint }: { icon: 'calendar' | 'filter'; label: string; hint?: string }) {
  return (
    <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-foreground-subtle">
      <Icon name={icon} size={12} />
      {label}
      {hint ? <span className="font-normal normal-case tracking-normal">· {hint}</span> : null}
    </div>
  );
}

/**
 * Hopfällbar rad med en switch: stängd = en lugn rad med förklaring, öppen =
 * fälten visas under. Håller dialogen kort utan att gömma funktionerna.
 */
function ToggleRow({
  icon,
  label,
  hint,
  checked,
  disabled,
  onChange,
  children
}: {
  icon: 'target' | 'copy';
  label: string;
  hint: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <div
      className={`rounded-xl border transition-colors ${
        checked ? 'border-brand/40 bg-brand/[0.03]' : 'border-default'
      } ${disabled ? 'opacity-50' : ''}`}
    >
      <label className="flex cursor-pointer items-center gap-3 px-3 py-2.5">
        <Icon name={icon} size={14} className="shrink-0 text-foreground-subtle" />
        <span className="min-w-0 flex-1">
          <span className="block text-[13px] font-medium text-foreground">{label}</span>
          <span className="block truncate text-[11.5px] text-foreground-subtle">{hint}</span>
        </span>
        <input
          type="checkbox"
          className="sr-only"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span
          aria-hidden
          className={`relative inline-block h-5 w-9 shrink-0 rounded-full transition-colors ${
            checked ? 'bg-brand' : 'bg-canvas-muted'
          }`}
        >
          <span
            className={`absolute top-0.5 h-4 w-4 rounded-full bg-surface shadow-sm shadow-movexum-svart/20 transition-transform ${
              checked ? 'translate-x-[18px]' : 'translate-x-0.5'
            }`}
          />
        </span>
      </label>
      {checked ? <div className="border-t border-default/60 px-3 py-3">{children}</div> : null}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-[11px] font-medium text-foreground-subtle">{label}</span>
      {children}
    </label>
  );
}

// ─── Kalender (datumval i editorn) ───────────────────────────────────────────

/** Veckodagsrubriker, måndagsstartad vecka (svensk standard). */
const WEEKDAYS_SV = ['Må', 'Ti', 'On', 'To', 'Fr', 'Lö', 'Sö'] as const;

/**
 * Mini-kalender för "Specifikt datum": ett klick väljer dagen, ett klick på
 * den valda dagen (eller "Hela månaden") rensar valet. Dagens datum ringas in
 * när den visade månaden är innevarande månad.
 */
function DayCalendar({
  year,
  month,
  selected,
  onSelect
}: {
  year: number;
  month: number;
  selected: number | null;
  onSelect: (day: number | null) => void;
}) {
  const dim = daysInMonth(year, month);
  // getDay() har söndag = 0 → skifta till måndagsstartat index (0 = måndag).
  const leading = (new Date(year, month - 1, 1).getDay() + 6) % 7;
  const now = new Date();
  const todayDay =
    now.getFullYear() === year && now.getMonth() + 1 === month ? now.getDate() : null;

  return (
    <div className="rounded-xl border border-default bg-canvas p-2.5">
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-foreground">
          <Icon name="calendar" size={13} className="text-foreground-subtle" />
          {monthLongLabel(month)} {year}
        </span>
        <button
          type="button"
          onClick={() => onSelect(null)}
          aria-pressed={selected === null}
          className={`rounded-full border px-2 py-0.5 text-[11px] transition-colors ${
            selected === null
              ? 'border-brand bg-brand/10 font-medium text-brand'
              : 'border-default text-foreground-muted hover:border-strong hover:text-foreground'
          }`}
        >
          Hela månaden
        </button>
      </div>
      <div className="grid grid-cols-7 gap-0.5 text-center">
        {WEEKDAYS_SV.map((d, i) => (
          <span
            key={`wd-${i}`}
            className="pb-1 text-[10px] font-semibold uppercase tracking-wide text-foreground-subtle"
          >
            {d}
          </span>
        ))}
        {Array.from({ length: leading }, (_, i) => (
          <span key={`blank-${i}`} aria-hidden />
        ))}
        {Array.from({ length: dim }, (_, i) => i + 1).map((d) => {
          const isSelected = selected === d;
          const isToday = todayDay === d;
          return (
            <button
              key={d}
              type="button"
              onClick={() => onSelect(isSelected ? null : d)}
              aria-pressed={isSelected}
              aria-label={`${d} ${monthLongLabel(month).toLowerCase()} ${year}`}
              className={`mx-tnum h-8 rounded-lg text-[12.5px] transition-colors ${
                isSelected
                  ? 'bg-brand font-semibold text-brand-foreground shadow-sm shadow-movexum-svart/10'
                  : isToday
                    ? 'font-semibold text-brand ring-1 ring-inset ring-brand/35 hover:bg-brand/10'
                    : 'text-foreground hover:bg-canvas-subtle'
              }`}
            >
              {d}
            </button>
          );
        })}
      </div>
      <p className="mt-2 border-t border-default pt-2 text-[11px] text-foreground-subtle">
        {selected !== null
          ? `Valt datum: ${annualWheelDateLabel(month, selected, year)}`
          : 'Ingen specifik dag vald — aktiviteten gäller hela månaden.'}
      </p>
    </div>
  );
}

// ─── Kategori-hantering (superadmin) ─────────────────────────────────────────
//
// Bara superadmin (`admin`) når denna modal — behörigheten enforce:as i
// server-actionerna (säkerhetsgränsen) och i PB:s update/delete-regler; UI:t
// är bara en bekvämlighet. Färgerna är låsta till Movexums brand-tokens (§ 2.2).

function CategoryManagerModal({
  categories,
  items,
  onClose
}: {
  categories: AnnualWheelCategoryDef[];
  items: AnnualWheelItem[];
  onClose: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [newLabel, setNewLabel] = useState('');
  const [newToken, setNewToken] = useState<AnnualWheelColorToken>(
    ANNUAL_WHEEL_COLOR_TOKENS[0].id
  );
  const [newShowOnHome, setNewShowOnHome] = useState(true);

  // Hur många aktiviteter använder respektive kategori (styr radera-knappen).
  const usage = useMemo(() => {
    const map = new Map<string, number>();
    for (const it of items) map.set(it.category, (map.get(it.category) ?? 0) + 1);
    return map;
  }, [items]);

  const previewKey = slugifyAnnualWheelCategoryKey(newLabel);

  function run(action: () => Promise<{ ok?: boolean; error?: string }>) {
    setError(null);
    startTransition(async () => {
      const res = await action();
      if (res?.error) {
        setError(res.error);
        return;
      }
      router.refresh();
    });
  }

  function add() {
    const label = newLabel.trim();
    if (!label) {
      setError('Ange ett namn på kategorin.');
      return;
    }
    if (!previewKey) {
      setError('Namnet måste innehålla minst en bokstav eller siffra.');
      return;
    }
    run(async () => {
      const res = await createAnnualWheelCategoryAction({ label, token: newToken, showOnHome: newShowOnHome });
      if (!res?.error) setNewLabel('');
      return res;
    });
  }

  function rename(cat: AnnualWheelCategoryDef, label: string) {
    const next = label.trim();
    if (!cat.recordId || !next || next === cat.label) return;
    run(() => updateAnnualWheelCategoryAction(cat.recordId!, { label: next }));
  }

  function recolor(cat: AnnualWheelCategoryDef, token: string) {
    if (!cat.recordId || token === cat.token) return;
    run(() => updateAnnualWheelCategoryAction(cat.recordId!, { token }));
  }

  function toggleHome(cat: AnnualWheelCategoryDef, showOnHome: boolean) {
    if (!cat.recordId) return;
    run(() => updateAnnualWheelCategoryAction(cat.recordId!, { showOnHome }));
  }

  function remove(cat: AnnualWheelCategoryDef) {
    if (!cat.recordId) return;
    if (!confirm(`Ta bort kategorin "${cat.label}"?`)) return;
    run(() => deleteAnnualWheelCategoryAction(cat.recordId!));
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-movexum-svart/40 p-4"
      role="dialog"
      aria-modal="true"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-default bg-surface p-5 shadow-lg shadow-movexum-svart/20"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="font-heading text-[16px] font-semibold text-foreground">
          Årshjulets kategorier
        </h3>
        <p className="mt-1 text-[12px] text-foreground-muted">
          Kategorierna styr hjulets legend och färg. Bara superadmin kan lägga till eller ta bort
          dem. En kategori som används av aktiviteter måste tömmas först. Bocken{' '}
          <span className="font-medium text-foreground">Översikt</span> avgör om kategorins
          aktiviteter visas i kalendern på startsidan för hela organisationen (t.ex. Event ja,
          Styrelse &amp; VD nej).
        </p>

        <ul className="mt-4 space-y-2">
          {categories.map((c) => {
            const used = usage.get(c.id) ?? 0;
            const persisted = !!c.recordId;
            return (
              <li key={c.id} className="flex items-center gap-2 rounded-xl border border-default p-2">
                <span
                  className="inline-block h-4 w-4 shrink-0 rounded-sm"
                  style={{ background: annualWheelColorVar(c.token) }}
                  aria-hidden
                />
                <input
                  type="text"
                  defaultValue={c.label}
                  maxLength={ANNUAL_WHEEL_CATEGORY_LABEL_MAX}
                  disabled={pending || !persisted}
                  onBlur={(e) => rename(c, e.target.value)}
                  aria-label={`Namn på kategorin ${c.label}`}
                  className="min-w-0 flex-1 rounded-lg border border-default bg-canvas px-2 py-1 text-[13px] text-foreground disabled:opacity-60"
                />
                <select
                  value={c.token}
                  disabled={pending || !persisted}
                  onChange={(e) => recolor(c, e.target.value)}
                  aria-label={`Färg för kategorin ${c.label}`}
                  className="rounded-lg border border-default bg-canvas px-2 py-1 text-[12px] text-foreground disabled:opacity-60"
                >
                  {ANNUAL_WHEEL_COLOR_TOKENS.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label}
                    </option>
                  ))}
                </select>
                <label
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[11px] text-foreground-muted"
                  title="Visa kategorins aktiviteter i kalendern på Översikt"
                >
                  <input
                    type="checkbox"
                    checked={c.showOnHome !== false}
                    disabled={pending || !persisted}
                    onChange={(e) => toggleHome(c, e.target.checked)}
                    className="accent-brand"
                  />
                  Översikt
                </label>
                <span
                  className="w-12 shrink-0 text-right text-[11px] text-foreground-subtle"
                  title="Antal aktiviteter i kategorin"
                >
                  {used} st
                </span>
                <button
                  type="button"
                  onClick={() => remove(c)}
                  disabled={pending || !persisted || used > 0 || categories.length <= 1}
                  className="shrink-0 text-foreground-subtle hover:text-movexum-orange disabled:cursor-not-allowed disabled:opacity-30"
                  aria-label={`Ta bort kategorin ${c.label}`}
                  title={
                    used > 0
                      ? 'Kategorin används av aktiviteter — flytta dem först.'
                      : categories.length <= 1
                        ? 'Årshjulet måste ha minst en kategori.'
                        : 'Ta bort kategorin'
                  }
                >
                  <Icon name="trash" size={14} />
                </button>
              </li>
            );
          })}
        </ul>

        <div className="mt-4 rounded-xl border border-default bg-canvas-subtle p-3">
          <span className="mb-1.5 block text-[11px] font-medium text-foreground-subtle">
            Ny kategori
          </span>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={newLabel}
              maxLength={ANNUAL_WHEEL_CATEGORY_LABEL_MAX}
              placeholder="t.ex. Ägarmöten"
              onChange={(e) => setNewLabel(e.target.value)}
              className="min-w-0 flex-1 rounded-lg border border-default bg-canvas px-2.5 py-1.5 text-[13px] text-foreground"
            />
            <select
              value={newToken}
              onChange={(e) => setNewToken(e.target.value as AnnualWheelColorToken)}
              aria-label="Färg för den nya kategorin"
              className="rounded-lg border border-default bg-canvas px-2 py-1.5 text-[12px] text-foreground"
            >
              {ANNUAL_WHEEL_COLOR_TOKENS.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={add}
              disabled={pending}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-brand px-3 py-1.5 text-[13px] font-medium text-brand-foreground hover:bg-brand-hover disabled:opacity-60"
            >
              <Icon name="plus" size={14} /> Lägg till
            </button>
          </div>
          <label className="mt-2 inline-flex cursor-pointer items-center gap-1.5 text-[12px] text-foreground-muted">
            <input
              type="checkbox"
              checked={newShowOnHome}
              onChange={(e) => setNewShowOnHome(e.target.checked)}
              className="accent-brand"
            />
            Visa i kalendern på Översikt
          </label>
          {previewKey ? (
            <p className="mt-1.5 text-[11px] text-foreground-subtle">
              Nyckel: <span className="mx-tnum">{previewKey}</span> (kan inte ändras senare)
            </p>
          ) : null}
        </div>

        {error ? (
          <p className="mt-3 rounded-lg bg-movexum-pastell-orange px-2.5 py-1.5 text-[12px] text-movexum-morkorange">
            {error}
          </p>
        ) : null}

        <div className="mt-4 flex items-center justify-end">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3 py-1.5 text-[13px] text-foreground-muted hover:text-foreground"
          >
            Stäng
          </button>
        </div>
      </div>
    </div>
  );
}
