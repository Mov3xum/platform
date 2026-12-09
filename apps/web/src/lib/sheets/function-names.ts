// Kalkylblad (§ 70): funktionskatalogen — engelskt namn (det som lagras och
// skrivs till Excel-filen), svenskt namn (det användaren ser och skriver, som
// i svensk Excel), argument och en rad förklaring. Ren data.
//
// Katalogen är också VITLISTAN: bara funktioner som står här räknas och skrivs
// som formler till filen. Allt annat (WEBSERVICE, HYPERLINK, DDE m.m.) blir
// text i filen (§ 70.6).

export interface FunctionInfo {
  en: string;
  sv: string;
  /** Argumenten som de visas i tipset, med svensk avgränsare. */
  args: string;
  desc: string;
  group: 'Matematik' | 'Statistik' | 'Logik' | 'Text' | 'Datum' | 'Sök' | 'Finans';
}

export const FUNCTION_CATALOG: FunctionInfo[] = [
  // ── Matematik ─────────────────────────────────────────────────────────
  { en: 'SUM', sv: 'SUMMA', args: 'tal1; [tal2]; …', desc: 'Summerar talen.', group: 'Matematik' },
  { en: 'PRODUCT', sv: 'PRODUKT', args: 'tal1; [tal2]; …', desc: 'Multiplicerar talen.', group: 'Matematik' },
  { en: 'SUMPRODUCT', sv: 'PRODUKTSUMMA', args: 'område1; [område2]; …', desc: 'Multiplicerar områdena cell för cell och summerar.', group: 'Matematik' },
  { en: 'SUMIF', sv: 'SUMMA.OM', args: 'område; villkor; [summaområde]', desc: 'Summerar cellerna som uppfyller villkoret.', group: 'Matematik' },
  { en: 'SUMIFS', sv: 'SUMMA.OMF', args: 'summaområde; område1; villkor1; …', desc: 'Summerar cellerna som uppfyller alla villkor.', group: 'Matematik' },
  { en: 'ROUND', sv: 'AVRUNDA', args: 'tal; decimaler', desc: 'Avrundar till angivet antal decimaler.', group: 'Matematik' },
  { en: 'ROUNDUP', sv: 'AVRUNDA.UPPÅT', args: 'tal; decimaler', desc: 'Avrundar uppåt, bort från noll.', group: 'Matematik' },
  { en: 'ROUNDDOWN', sv: 'AVRUNDA.NEDÅT', args: 'tal; decimaler', desc: 'Avrundar nedåt, mot noll.', group: 'Matematik' },
  { en: 'MROUND', sv: 'MAVRUNDA', args: 'tal; multipel', desc: 'Avrundar till närmaste multipel.', group: 'Matematik' },
  { en: 'CEILING', sv: 'RUNDA.UPP', args: 'tal; [multipel]', desc: 'Avrundar uppåt till närmaste multipel.', group: 'Matematik' },
  { en: 'FLOOR', sv: 'RUNDA.NED', args: 'tal; [multipel]', desc: 'Avrundar nedåt till närmaste multipel.', group: 'Matematik' },
  { en: 'INT', sv: 'HELTAL', args: 'tal', desc: 'Avrundar nedåt till närmaste heltal.', group: 'Matematik' },
  { en: 'TRUNC', sv: 'AVKORTA', args: 'tal; [decimaler]', desc: 'Kapar decimalerna utan att avrunda.', group: 'Matematik' },
  { en: 'ABS', sv: 'ABS', args: 'tal', desc: 'Absolutbeloppet.', group: 'Matematik' },
  { en: 'SIGN', sv: 'TECKEN', args: 'tal', desc: 'Talets tecken: 1, 0 eller -1.', group: 'Matematik' },
  { en: 'SQRT', sv: 'ROT', args: 'tal', desc: 'Kvadratroten.', group: 'Matematik' },
  { en: 'POWER', sv: 'UPPHÖJT.TILL', args: 'tal; exponent', desc: 'Talet upphöjt till exponenten.', group: 'Matematik' },
  { en: 'MOD', sv: 'REST', args: 'tal; divisor', desc: 'Resten vid division.', group: 'Matematik' },
  { en: 'EXP', sv: 'EXP', args: 'tal', desc: 'e upphöjt till talet.', group: 'Matematik' },
  { en: 'LN', sv: 'LN', args: 'tal', desc: 'Naturliga logaritmen.', group: 'Matematik' },
  { en: 'LOG', sv: 'LOG', args: 'tal; [bas]', desc: 'Logaritmen i angiven bas (10 om ingen anges).', group: 'Matematik' },
  { en: 'LOG10', sv: 'LOG10', args: 'tal', desc: '10-logaritmen.', group: 'Matematik' },
  { en: 'PI', sv: 'PI', args: '', desc: 'Talet pi.', group: 'Matematik' },
  { en: 'RAND', sv: 'SLUMP', args: '', desc: 'Slumptal mellan 0 och 1.', group: 'Matematik' },
  { en: 'RANDBETWEEN', sv: 'SLUMP.MELLAN', args: 'nedre; övre', desc: 'Slumpat heltal mellan gränserna.', group: 'Matematik' },
  // ── Statistik ─────────────────────────────────────────────────────────
  { en: 'AVERAGE', sv: 'MEDEL', args: 'tal1; [tal2]; …', desc: 'Medelvärdet av talen.', group: 'Statistik' },
  { en: 'AVERAGEIF', sv: 'MEDEL.OM', args: 'område; villkor; [medelområde]', desc: 'Medelvärdet av cellerna som uppfyller villkoret.', group: 'Statistik' },
  { en: 'AVERAGEIFS', sv: 'MEDEL.OMF', args: 'medelområde; område1; villkor1; …', desc: 'Medelvärdet av cellerna som uppfyller alla villkor.', group: 'Statistik' },
  { en: 'MEDIAN', sv: 'MEDIAN', args: 'tal1; [tal2]; …', desc: 'Medianen av talen.', group: 'Statistik' },
  { en: 'MIN', sv: 'MIN', args: 'tal1; [tal2]; …', desc: 'Det minsta talet.', group: 'Statistik' },
  { en: 'MAX', sv: 'MAX', args: 'tal1; [tal2]; …', desc: 'Det största talet.', group: 'Statistik' },
  { en: 'MINIFS', sv: 'MINIFS', args: 'minområde; område1; villkor1; …', desc: 'Det minsta talet bland cellerna som uppfyller villkoren.', group: 'Statistik' },
  { en: 'MAXIFS', sv: 'MAXIFS', args: 'maxområde; område1; villkor1; …', desc: 'Det största talet bland cellerna som uppfyller villkoren.', group: 'Statistik' },
  { en: 'COUNT', sv: 'ANTAL', args: 'värde1; [värde2]; …', desc: 'Antal celler som innehåller tal.', group: 'Statistik' },
  { en: 'COUNTA', sv: 'ANTALV', args: 'värde1; [värde2]; …', desc: 'Antal celler som inte är tomma.', group: 'Statistik' },
  { en: 'COUNTBLANK', sv: 'ANTAL.TOMMA', args: 'område', desc: 'Antal tomma celler.', group: 'Statistik' },
  { en: 'COUNTIF', sv: 'ANTAL.OM', args: 'område; villkor', desc: 'Antal celler som uppfyller villkoret.', group: 'Statistik' },
  { en: 'COUNTIFS', sv: 'ANTAL.OMF', args: 'område1; villkor1; …', desc: 'Antal rader som uppfyller alla villkor.', group: 'Statistik' },
  { en: 'LARGE', sv: 'STÖRSTA', args: 'område; n', desc: 'Det n:te största talet.', group: 'Statistik' },
  { en: 'SMALL', sv: 'MINSTA', args: 'område; n', desc: 'Det n:te minsta talet.', group: 'Statistik' },
  { en: 'RANK', sv: 'RANG', args: 'tal; område; [ordning]', desc: 'Talets plats i området (1 = störst).', group: 'Statistik' },
  { en: 'STDEV', sv: 'STDAV', args: 'tal1; [tal2]; …', desc: 'Standardavvikelsen för ett urval.', group: 'Statistik' },
  { en: 'STDEVP', sv: 'STDAVP', args: 'tal1; [tal2]; …', desc: 'Standardavvikelsen för hela populationen.', group: 'Statistik' },
  { en: 'VAR', sv: 'VARIANS', args: 'tal1; [tal2]; …', desc: 'Variansen för ett urval.', group: 'Statistik' },
  { en: 'PERCENTILE', sv: 'PERCENTIL', args: 'område; k', desc: 'Den k:te percentilen (k mellan 0 och 1).', group: 'Statistik' },
  { en: 'QUARTILE', sv: 'KVARTIL', args: 'område; kvartil', desc: 'Kvartilen (0–4).', group: 'Statistik' },
  // ── Logik ─────────────────────────────────────────────────────────────
  { en: 'IF', sv: 'OM', args: 'villkor; värde_om_sant; [värde_om_falskt]', desc: 'Väljer värde beroende på om villkoret är sant.', group: 'Logik' },
  { en: 'IFS', sv: 'IFS', args: 'villkor1; värde1; [villkor2; värde2]; …', desc: 'Värdet för det första villkoret som är sant.', group: 'Logik' },
  { en: 'IFERROR', sv: 'OMFEL', args: 'värde; värde_om_fel', desc: 'Ersätter ett fel med ett annat värde.', group: 'Logik' },
  { en: 'IFNA', sv: 'OMSAKNAS', args: 'värde; värde_om_saknas', desc: 'Ersätter #SAKNAS! med ett annat värde.', group: 'Logik' },
  { en: 'AND', sv: 'OCH', args: 'villkor1; [villkor2]; …', desc: 'Sant om alla villkor är sanna.', group: 'Logik' },
  { en: 'OR', sv: 'ELLER', args: 'villkor1; [villkor2]; …', desc: 'Sant om något villkor är sant.', group: 'Logik' },
  { en: 'NOT', sv: 'ICKE', args: 'villkor', desc: 'Vänder sant till falskt och tvärtom.', group: 'Logik' },
  { en: 'XOR', sv: 'XELLER', args: 'villkor1; [villkor2]; …', desc: 'Sant om ett udda antal villkor är sanna.', group: 'Logik' },
  { en: 'SWITCH', sv: 'VÄXLA', args: 'uttryck; värde1; resultat1; …; [annars]', desc: 'Resultatet för det värde som matchar uttrycket.', group: 'Logik' },
  { en: 'TRUE', sv: 'SANT', args: '', desc: 'Det logiska värdet SANT.', group: 'Logik' },
  { en: 'FALSE', sv: 'FALSKT', args: '', desc: 'Det logiska värdet FALSKT.', group: 'Logik' },
  { en: 'ISBLANK', sv: 'ÄRTOM', args: 'värde', desc: 'Sant om cellen är tom.', group: 'Logik' },
  { en: 'ISNUMBER', sv: 'ÄRTAL', args: 'värde', desc: 'Sant om värdet är ett tal.', group: 'Logik' },
  { en: 'ISTEXT', sv: 'ÄRTEXT', args: 'värde', desc: 'Sant om värdet är text.', group: 'Logik' },
  { en: 'ISERROR', sv: 'ÄRFEL', args: 'värde', desc: 'Sant om värdet är ett fel.', group: 'Logik' },
  { en: 'ISNA', sv: 'ÄRSAKNAD', args: 'värde', desc: 'Sant om värdet är #SAKNAS!.', group: 'Logik' },
  { en: 'NA', sv: 'SAKNAS', args: '', desc: 'Felvärdet #SAKNAS!.', group: 'Logik' },
  // ── Sök ───────────────────────────────────────────────────────────────
  { en: 'VLOOKUP', sv: 'LETARAD', args: 'sökvärde; tabell; kolumnnr; [ungefärlig]', desc: 'Letar i tabellens första kolumn och hämtar värdet från en annan kolumn.', group: 'Sök' },
  { en: 'HLOOKUP', sv: 'LETAKOLUMN', args: 'sökvärde; tabell; radnr; [ungefärlig]', desc: 'Letar i tabellens första rad och hämtar värdet från en annan rad.', group: 'Sök' },
  { en: 'XLOOKUP', sv: 'XLETAUPP', args: 'sökvärde; sökområde; returområde; [om_saknas]', desc: 'Letar i ett område och hämtar motsvarande värde ur ett annat.', group: 'Sök' },
  { en: 'INDEX', sv: 'INDEX', args: 'område; rad; [kolumn]', desc: 'Värdet på angiven rad och kolumn i området.', group: 'Sök' },
  { en: 'MATCH', sv: 'PASSA', args: 'sökvärde; område; [typ]', desc: 'Platsen för sökvärdet i området.', group: 'Sök' },
  { en: 'CHOOSE', sv: 'VÄLJ', args: 'nummer; värde1; [värde2]; …', desc: 'Väljer värdet med angivet nummer.', group: 'Sök' },
  { en: 'ROW', sv: 'RAD', args: '[cell]', desc: 'Cellens radnummer.', group: 'Sök' },
  { en: 'COLUMN', sv: 'KOLUMN', args: '[cell]', desc: 'Cellens kolumnnummer.', group: 'Sök' },
  { en: 'ROWS', sv: 'RADER', args: 'område', desc: 'Antal rader i området.', group: 'Sök' },
  { en: 'COLUMNS', sv: 'KOLUMNER', args: 'område', desc: 'Antal kolumner i området.', group: 'Sök' },
  // ── Text ──────────────────────────────────────────────────────────────
  { en: 'CONCATENATE', sv: 'SAMMANFOGA', args: 'text1; [text2]; …', desc: 'Sätter ihop texterna.', group: 'Text' },
  { en: 'CONCAT', sv: 'SAMMAN', args: 'text1; [text2]; …', desc: 'Sätter ihop texter och områden.', group: 'Text' },
  { en: 'TEXTJOIN', sv: 'TEXTJOIN', args: 'avgränsare; hoppa_över_tomma; text1; …', desc: 'Sätter ihop texter med en avgränsare.', group: 'Text' },
  { en: 'LEFT', sv: 'VÄNSTER', args: 'text; [antal]', desc: 'De första tecknen i texten.', group: 'Text' },
  { en: 'RIGHT', sv: 'HÖGER', args: 'text; [antal]', desc: 'De sista tecknen i texten.', group: 'Text' },
  { en: 'MID', sv: 'EXTEXT', args: 'text; start; antal', desc: 'Tecken mitt i texten.', group: 'Text' },
  { en: 'LEN', sv: 'LÄNGD', args: 'text', desc: 'Antal tecken i texten.', group: 'Text' },
  { en: 'UPPER', sv: 'VERSALER', args: 'text', desc: 'Texten med stora bokstäver.', group: 'Text' },
  { en: 'LOWER', sv: 'GEMENER', args: 'text', desc: 'Texten med små bokstäver.', group: 'Text' },
  { en: 'PROPER', sv: 'INITIAL', args: 'text', desc: 'Stor bokstav i början av varje ord.', group: 'Text' },
  { en: 'TRIM', sv: 'RENSA', args: 'text', desc: 'Tar bort överflödiga blanksteg.', group: 'Text' },
  { en: 'SUBSTITUTE', sv: 'BYT.UT', args: 'text; gammal; ny; [förekomst]', desc: 'Byter en text mot en annan.', group: 'Text' },
  { en: 'REPLACE', sv: 'ERSÄTT', args: 'text; start; antal; ny', desc: 'Ersätter tecken på en given plats.', group: 'Text' },
  { en: 'FIND', sv: 'HITTA', args: 'sök; text; [start]', desc: 'Platsen för en text i en annan (skiftlägeskänslig).', group: 'Text' },
  { en: 'SEARCH', sv: 'SÖK', args: 'sök; text; [start]', desc: 'Platsen för en text i en annan.', group: 'Text' },
  { en: 'TEXT', sv: 'TEXT', args: 'värde; format', desc: 'Formaterar ett tal som text, t.ex. "0,00" eller "åååå-mm-dd".', group: 'Text' },
  { en: 'VALUE', sv: 'TEXTNUM', args: 'text', desc: 'Gör om text till ett tal.', group: 'Text' },
  { en: 'REPT', sv: 'REP', args: 'text; antal', desc: 'Upprepar texten.', group: 'Text' },
  { en: 'EXACT', sv: 'EXAKT', args: 'text1; text2', desc: 'Sant om texterna är exakt lika.', group: 'Text' },
  // ── Datum ─────────────────────────────────────────────────────────────
  { en: 'TODAY', sv: 'IDAG', args: '', desc: 'Dagens datum.', group: 'Datum' },
  { en: 'NOW', sv: 'NU', args: '', desc: 'Datum och tid just nu.', group: 'Datum' },
  { en: 'DATE', sv: 'DATUM', args: 'år; månad; dag', desc: 'Ett datum av år, månad och dag.', group: 'Datum' },
  { en: 'YEAR', sv: 'ÅR', args: 'datum', desc: 'Året i datumet.', group: 'Datum' },
  { en: 'MONTH', sv: 'MÅNAD', args: 'datum', desc: 'Månaden i datumet (1–12).', group: 'Datum' },
  { en: 'DAY', sv: 'DAG', args: 'datum', desc: 'Dagen i månaden.', group: 'Datum' },
  { en: 'WEEKDAY', sv: 'VECKODAG', args: 'datum; [typ]', desc: 'Veckodagen som tal (typ 2: måndag = 1).', group: 'Datum' },
  { en: 'WEEKNUM', sv: 'VECKONR', args: 'datum; [typ]', desc: 'Veckans nummer (typ 21: ISO-vecka).', group: 'Datum' },
  { en: 'ISOWEEKNUM', sv: 'ISOVECKONR', args: 'datum', desc: 'Veckans nummer enligt ISO 8601 (som i Sverige).', group: 'Datum' },
  { en: 'EDATE', sv: 'EDATUM', args: 'startdatum; månader', desc: 'Datumet ett antal månader före eller efter.', group: 'Datum' },
  { en: 'EOMONTH', sv: 'SLUTMÅNAD', args: 'startdatum; månader', desc: 'Sista dagen i månaden ett antal månader bort.', group: 'Datum' },
  { en: 'DAYS', sv: 'DAGAR', args: 'slutdatum; startdatum', desc: 'Antal dagar mellan två datum.', group: 'Datum' },
  { en: 'DATEDIF', sv: 'DATEDIF', args: 'startdatum; slutdatum; enhet', desc: 'Skillnaden i "Y" (år), "M" (månader) eller "D" (dagar).', group: 'Datum' },
  { en: 'NETWORKDAYS', sv: 'NETTOARBETSDAGAR', args: 'startdatum; slutdatum', desc: 'Antal vardagar mellan två datum (helgdagar räknas inte bort).', group: 'Datum' },
  // ── Finans ────────────────────────────────────────────────────────────
  { en: 'PMT', sv: 'BETALNING', args: 'ränta; perioder; nuvärde; [slutvärde]; [typ]', desc: 'Betalningen per period för ett lån.', group: 'Finans' },
  { en: 'FV', sv: 'SLUTVÄRDE', args: 'ränta; perioder; betalning; [nuvärde]; [typ]', desc: 'Slutvärdet av en investering.', group: 'Finans' },
  { en: 'PV', sv: 'NUVÄRDE', args: 'ränta; perioder; betalning; [slutvärde]; [typ]', desc: 'Nuvärdet av en investering.', group: 'Finans' },
  { en: 'NPV', sv: 'NETNUVÄRDE', args: 'ränta; värde1; [värde2]; …', desc: 'Nettonuvärdet av en serie betalningar.', group: 'Finans' },
  { en: 'IRR', sv: 'IR', args: 'värden; [gissning]', desc: 'Internräntan för en serie betalningar.', group: 'Finans' },
  { en: 'NPER', sv: 'PERIODER', args: 'ränta; betalning; nuvärde; [slutvärde]; [typ]', desc: 'Antal perioder för ett lån.', group: 'Finans' }
];

const BY_EN = new Map(FUNCTION_CATALOG.map((f) => [f.en, f]));
const SV_TO_EN = new Map(FUNCTION_CATALOG.map((f) => [f.sv, f.en]));

// Alternativa namn som svensk och engelsk Excel också godtar.
const ALIASES: Record<string, string> = {
  'STDEV.S': 'STDEV',
  'STDEV.P': 'STDEVP',
  'STDAV.S': 'STDEV',
  'STDAV.P': 'STDEVP',
  'VAR.S': 'VAR',
  'VARIANS.S': 'VAR',
  'RANK.EQ': 'RANK',
  'RANG.EKV': 'RANK',
  'PERCENTILE.INC': 'PERCENTILE',
  'PERCENTIL.INK': 'PERCENTILE',
  'QUARTILE.INC': 'QUARTILE',
  'KVARTIL.INK': 'QUARTILE',
  'CEILING.MATH': 'CEILING',
  'FLOOR.MATH': 'FLOOR'
};

/** Kanoniskt (engelskt) namn för en funktion som skrivits på svenska eller engelska. Okänd → null. */
export function canonicalFunction(name: string): string | null {
  const upper = name.toUpperCase();
  if (BY_EN.has(upper)) return upper;
  const fromSv = SV_TO_EN.get(upper);
  if (fromSv) return fromSv;
  return ALIASES[upper] ?? null;
}

export function isKnownFunction(en: string): boolean {
  return BY_EN.has(en);
}

/** Svenskt namn för visning; okända funktioner visas som de skrevs. */
export function swedishFunctionName(en: string): string {
  return BY_EN.get(en)?.sv ?? en;
}

export function functionInfo(en: string): FunctionInfo | undefined {
  return BY_EN.get(en);
}

/** Funktioner vars svenska eller engelska namn börjar med prefixet (för förslag medan man skriver). */
export function suggestFunctions(prefix: string, limit = 6): FunctionInfo[] {
  const p = prefix.toUpperCase();
  if (!p) return [];
  const starts = FUNCTION_CATALOG.filter((f) => f.sv.startsWith(p) || f.en.startsWith(p));
  // Exakt träff och korta namn först — "SUM" ska ge SUMMA före SUMMA.OMF.
  return starts.sort((a, b) => a.sv.length - b.sv.length || a.sv.localeCompare(b.sv, 'sv')).slice(0, limit);
}
