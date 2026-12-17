import fs from 'node:fs';
import path from 'node:path';
import type { AppDatabase } from './db.ts';
import { inferJobSeniority } from './db.ts';
import type { GupyKit, Job, JobSeniority, Language, NewJobInput, Profile } from './types.ts';
import {
  analyzeAndHighlightJob,
  detectJobLanguage,
  generateHonestTailoredCv,
  generateRecruiterMessages
} from './ats-engine.ts';
import { generateAtsPdfBuffer } from './pdf-generator.ts';

export type WorkModeFilter = 'remoto_br' | 'remoto_global' | 'hibrido_br' | 'hibrido_sp' | 'presencial_br';
export type LocationScope = 'br' | 'global';
export type ModalityOption = 'remoto' | 'hibrido' | 'presencial';
export type DatePostedFilter = 'all' | '24h' | '3d' | '7d' | '30d';

let scrapePageOffset = 0;


// ---------------------------------------------------------------------------
// Pós-filtros reais de busca.
//
// A query enviada a cada fonte é só um pré-filtro barato (e nem toda fonte
// aceita todos os parâmetros). A decisão de gravar ou não uma vaga é tomada
// aqui, por predicados puros aplicados a TODOS os candidatos antes do
// upsert, com contagem de descartados por motivo (`filteredOut`).
//
// Semântica (estrita, de propósito): quando o usuário pede uma senioridade
// ou modalidade específica, vaga sem marcador detectável NÃO entra — nada de
// inventar "pleno" ou "(Remoto)". Vazio/todas = sem filtro naquele eixo.
// ---------------------------------------------------------------------------

export type FilterDiscardReason = 'title' | 'location' | 'modality' | 'seniority';

export interface FilteredOutSummary {
  total: number;
  byReason: Record<FilterDiscardReason, number>;
}

export type ScrapeSource = 'linkedin' | 'gupy' | 'jobicy' | 'remotive';

/** Candidato coletado de uma fonte, com evidências estruturadas p/ o filtro. */
export interface ScrapeCandidate extends NewJobInput {
  source?: ScrapeSource;
  /** Modalidade vinda de campo estruturado da fonte (Gupy workplaceType, boards remotos). */
  structuredModality?: ModalityOption;
  /** Evidência fraca: fonte filtrada por modalidade única (LinkedIn f_WT). Só vale sem texto explícito. */
  weakModality?: ModalityOption;
  /** País estruturado da fonte (Gupy `country`), quando houver. */
  country?: string;
  /** Busca já restrita geograficamente ao Brasil na fonte (LinkedIn geoId). */
  brGeoFiltered?: boolean;
}

export interface ResolvedSearchFilters {
  locationScope: LocationScope;
  /** Vazio = todas. `junior_pleno` já expandido; nunca contém `junior_pleno`. */
  seniorities: Set<JobSeniority>;
  /** Vazio = todas. */
  workModes: Set<ModalityOption>;
}

export interface SearchFilterOptions {
  seniorityFilter?: string;
  seniorities?: string[];
  workMode?: WorkModeFilter;
  locationFilter?: LocationScope;
  workModes?: ModalityOption[];
}

export function normalizeText(value: string): string {
  return (value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function tokenize(value: string): string[] {
  return normalizeText(value)
    .replace(/-/g, '')
    .split(/[^a-z0-9+#]+/)
    .filter(Boolean);
}

/**
 * Normaliza os filtros uma única vez. Local default é Brasil: worldwide só
 * com `locationFilter:'global'` ou `workMode:'remoto_global'` explícitos
 * (`locationFilter`, quando presente, vence o `workMode`).
 */
export function resolveSearchFilters(options: SearchFilterOptions = {}): ResolvedSearchFilters {
  const locationScope: LocationScope =
    options.locationFilter ?? (options.workMode === 'remoto_global' ? 'global' : 'br');

  const rawSeniorities = options.seniorities?.length
    ? options.seniorities
    : options.seniorityFilter && options.seniorityFilter !== 'all'
      ? [options.seniorityFilter]
      : [];
  const seniorities = new Set<JobSeniority>();
  for (const raw of rawSeniorities) {
    if (raw === 'junior_pleno') {
      seniorities.add('junior');
      seniorities.add('pleno');
    } else if (raw === 'estagio' || raw === 'junior' || raw === 'pleno' || raw === 'senior' || raw === 'especialista') {
      seniorities.add(raw);
    }
  }
  // Todas selecionadas = sem filtro (vaga sem marcador também entra).
  if (seniorities.size >= 5) seniorities.clear();

  let workModes: Set<ModalityOption>;
  if (options.workModes !== undefined) {
    // Semântica da UI: nenhuma marcada = todas.
    workModes = new Set(options.workModes.filter((m) => m === 'remoto' || m === 'hibrido' || m === 'presencial'));
    if (workModes.size >= 3) workModes.clear();
  } else {
    const workMode = options.workMode ?? 'remoto_br';
    workModes = new Set<ModalityOption>([
      workMode.startsWith('hibrido') ? 'hibrido' : workMode === 'presencial_br' ? 'presencial' : 'remoto'
    ]);
  }

  return { locationScope, seniorities, workModes };
}

// --- Senioridade -----------------------------------------------------------

const SENIORITY_PATTERNS: Array<[JobSeniority, RegExp]> = [
  ['estagio', /\b(estagio|intern|internship|trainee)\b/],
  // lead/architect contam como especialista, alinhado ao rótulo de inferJobSeniority (db.ts).
  ['especialista', /\b(especialista|staff|principal|lead|architect|arquiteto|arquiteta)\b/],
  ['senior', /\b(senior|sr)\b/],
  ['pleno', /\b(pleno|midlevel|mid-level|mid level|mid)\b/],
  ['junior', /\b(junior|jr|entrylevel|entry-level|entry level)\b/]
];

/**
 * Marcadores explícitos de senioridade. O título manda: se ele tem marcador,
 * a descrição é ignorada. Sem marcador em lugar nenhum, retorna conjunto
 * vazio (desconhecido) — nunca inventa `pleno`.
 */
export function detectExplicitSeniorities(title: string, description = ''): Set<JobSeniority> {
  const fromTitle = new Set<JobSeniority>();
  const normalizedTitle = normalizeText(title);
  for (const [seniority, pattern] of SENIORITY_PATTERNS) {
    if (pattern.test(normalizedTitle)) fromTitle.add(seniority);
  }
  if (fromTitle.size > 0 || !description) return fromTitle;

  const fromDescription = new Set<JobSeniority>();
  const normalizedDescription = normalizeText(description.slice(0, 600));
  for (const [seniority, pattern] of SENIORITY_PATTERNS) {
    if (pattern.test(normalizedDescription)) fromDescription.add(seniority);
  }
  return fromDescription;
}

export function detectExplicitSeniority(title: string, description = ''): JobSeniority | null {
  const detected = detectExplicitSeniorities(title, description);
  for (const [seniority] of SENIORITY_PATTERNS) {
    if (detected.has(seniority)) return seniority;
  }
  return null;
}

// --- Modalidade ------------------------------------------------------------

const MODALITY_PATTERNS: Array<[ModalityOption, RegExp]> = [
  ['presencial', /\b(presencial|onsite|on-site|on site|in-office|in office)\b/],
  ['hibrido', /\b(hibrido|hibrida|hybrid)\b/],
  ['remoto', /\b(remoto|remota|remote|home office|work from home|wfh)\b/]
];

function detectModalities(candidate: Pick<ScrapeCandidate, 'title' | 'location' | 'description' | 'structuredModality'>): Set<ModalityOption> {
  if (candidate.structuredModality) return new Set([candidate.structuredModality]);
  const detected = new Set<ModalityOption>();
  const titleAndLocation = normalizeText(`${candidate.title} ${candidate.location || ''}`);
  for (const [modality, pattern] of MODALITY_PATTERNS) {
    if (pattern.test(titleAndLocation)) detected.add(modality);
  }
  if (detected.size > 0) return detected;
  const description = normalizeText((candidate.description || '').slice(0, 600));
  for (const [modality, pattern] of MODALITY_PATTERNS) {
    if (pattern.test(description)) detected.add(modality);
  }
  return detected;
}

/** Modalidade detectável da vaga; `'unknown'` quando não há evidência nenhuma. */
export function inferModality(
  candidate: Pick<ScrapeCandidate, 'title' | 'location' | 'description' | 'structuredModality' | 'weakModality'>
): ModalityOption | 'unknown' {
  const detected = detectModalities(candidate);
  for (const [modality] of MODALITY_PATTERNS) {
    if (detected.has(modality)) return modality;
  }
  return candidate.weakModality ?? 'unknown';
}

function matchesModality(candidate: ScrapeCandidate, allowed: Set<ModalityOption>, deferUnknown: boolean): boolean {
  if (allowed.size === 0) return true;
  const detected = detectModalities(candidate);
  if (detected.size > 0) return [...detected].some((m) => allowed.has(m));
  if (candidate.weakModality) return allowed.has(candidate.weakModality);
  // Sem evidência: não entra numa busca de modalidade específica
  // (exceto no pré-filtro de cards, onde a descrição ainda será buscada).
  return deferUnknown;
}

// --- Localização -----------------------------------------------------------

const BR_EXPLICIT = /\b(brasil|brazil)\b/;
const WORLDWIDE_SIGNAL = /\b(worldwide|anywhere|global)\b/;
const LATAM_SIGNAL = /\b(latam|latin america|america latina|south america|america do sul|sudamerica)\b/;
const PLAIN_REMOTE = /\b(remoto|remota|remote)\b/;

const BR_PLACES = [
  'sao paulo', 'rio de janeiro', 'belo horizonte', 'brasilia', 'salvador', 'fortaleza', 'curitiba',
  'porto alegre', 'recife', 'goiania', 'belem', 'manaus', 'campinas', 'florianopolis', 'vitoria',
  'natal', 'joao pessoa', 'cuiaba', 'campo grande', 'teresina', 'maceio', 'aracaju', 'sao luis',
  'porto velho', 'rio branco', 'macapa', 'boa vista', 'palmas', 'santos', 'ribeirao preto',
  'uberlandia', 'sorocaba', 'niteroi', 'joinville', 'londrina', 'maringa', 'caxias do sul',
  'blumenau', 'pelotas', 'anapolis', 'feira de santana', 'juiz de fora', 'vila velha', 'contagem',
  'betim', 'osasco', 'guarulhos', 'santo andre', 'sao bernardo', 'jundiai', 'bauru', 'franca',
  'sao jose dos campos', 'sao jose do rio preto', 'taubate', 'barueri', 'cotia', 'indaiatuba',
  'americana', 'araraquara', 'presidente prudente', 'marilia', 'linhares', 'chapeco', 'cascavel',
  'foz do iguacu', 'ponta grossa', 'sao jose', 'sao carlos', 'aracatuba', 'limeira', 'piracicaba',
  'ac', 'al', 'ap', 'am', 'ba', 'ce', 'df', 'es', 'go', 'ma', 'mt', 'ms', 'mg', 'pa', 'pb', 'pr',
  'pe', 'pi', 'rj', 'rn', 'rs', 'ro', 'rr', 'sc', 'sp', 'se', 'to'
];

const FOREIGN_PLACES = [
  // América do Norte
  'canada', 'toronto', 'ontario', 'vancouver', 'montreal', 'calgary', 'ottawa', 'winnipeg', 'edmonton',
  'usa', 'united states', 'texas', 'california', 'florida', 'washington', 'oregon', 'colorado',
  'arizona', 'illinois', 'massachusetts', 'virginia', 'pennsylvania', 'ohio', 'georgia', 'michigan',
  'minnesota', 'wisconsin', 'missouri', 'maryland', 'connecticut', 'utah', 'nevada', 'idaho',
  'montana', 'wyoming', 'vermont', 'maine', 'hawaii', 'alaska', 'delaware', 'nebraska', 'kansas',
  'arkansas', 'mississippi', 'alabama', 'kentucky', 'tennessee', 'indiana', 'iowa', 'oklahoma',
  'louisiana', 'new york', 'new jersey', 'north carolina', 'south carolina', 'new mexico',
  'rhode island', 'west virginia', 'north dakota', 'south dakota', 'new hampshire',
  'austin', 'seattle', 'san francisco', 'los angeles', 'chicago', 'boston', 'denver', 'atlanta',
  'miami', 'dallas', 'houston', 'phoenix', 'portland', 'san diego', 'san jose', 'nashville',
  'charlotte', 'raleigh', 'pittsburgh', 'detroit', 'minneapolis', 'salt lake', 'las vegas',
  'kansas city', 'columbus', 'cleveland', 'cincinnati', 'milwaukee', 'baltimore', 'richmond',
  'sacramento', 'santa clara', 'sunnyvale', 'mountain view', 'palo alto', 'redmond', 'bellevue',
  // Europa
  'europe', 'european', 'uk', 'united kingdom', 'england', 'scotland', 'wales', 'london', 'germany',
  'berlin', 'munich', 'france', 'paris', 'spain', 'madrid', 'barcelona', 'portugal', 'lisbon',
  'lisboa', 'italy', 'milan', 'rome', 'netherlands', 'amsterdam', 'ireland', 'dublin',
  'poland', 'warsaw', 'ukraine', 'romania', 'bulgaria', 'hungary', 'czech', 'croatia', 'serbia',
  'greece', 'turkey', 'sweden', 'stockholm', 'norway', 'oslo', 'denmark', 'copenhagen', 'finland',
  'helsinki', 'switzerland', 'zurich', 'austria', 'vienna', 'belgium', 'brussels', 'emea',
  // Ásia / Oceania / Oriente Médio / África
  'india', 'bangalore', 'bengaluru', 'hyderabad', 'pune', 'mumbai', 'delhi', 'apac', 'australia',
  'sydney', 'melbourne', 'japan', 'tokyo', 'singapore', 'china', 'hong kong', 'taiwan', 'korea',
  'seoul', 'new zealand', 'auckland', 'philippines', 'manila', 'vietnam', 'indonesia', 'jakarta',
  'thailand', 'bangkok', 'malaysia', 'pakistan', 'bangladesh', 'israel', 'tel aviv', 'egypt',
  'cairo', 'nigeria', 'lagos', 'kenya', 'nairobi', 'south africa', 'cape town', 'johannesburg',
  // América Latina (país único ≠ LatAm elegível a partir do Brasil)
  'mexico', 'argentina', 'buenos aires', 'chile', 'santiago', 'colombia', 'bogota', 'peru', 'lima',
  'uruguay', 'montevideo', 'paraguay', 'asuncion', 'ecuador', 'quito', 'bolivia', 'venezuela',
  'costa rica', 'panama', 'guatemala', 'dominican republic', 'puerto rico', 'cuba', 'jamaica',
  'honduras', 'el salvador', 'nicaragua', 'guyana', 'suriname', 'french guiana', 'belize', 'bahamas'
];

function placePattern(places: string[]): RegExp {
  return new RegExp(`\\b(?:${places.join('|')})\\b`);
}
const BR_PLACES_PATTERN = placePattern(BR_PLACES);
const FOREIGN_PLACES_PATTERN = placePattern(FOREIGN_PLACES);

/**
 * Elegibilidade de localização a partir do Brasil.
 * - `br`: exige sinal brasileiro (país, cidade ou UF). Worldwide/LatAm
 *   genérico e país estrangeiro não entram. Local desconhecido só passa com
 *   evidência da fonte (Gupy Brasil / LinkedIn com geoId BR / `country` BR).
 * - `global`: aceita worldwide/anywhere/LatAm/Brasil e remoto sem país
 *   declarado; rejeita vaga restrita a um país estrangeiro (Canada-only,
 *   USA-only, Europe-only...), pois a promessa da UI é "Global / LatAm"
 *   elegível a partir do Brasil.
 */
export function isLocationEligible(
  location: string,
  scope: LocationScope,
  evidence: Pick<ScrapeCandidate, 'source' | 'country' | 'brGeoFiltered'> = {}
): boolean {
  const text = normalizeText(location || '');
  const country = normalizeText(evidence.country || '');

  if (scope === 'br') {
    if (country) return BR_EXPLICIT.test(country);
    if (BR_EXPLICIT.test(text)) return true;
    if (WORLDWIDE_SIGNAL.test(text) || LATAM_SIGNAL.test(text) || FOREIGN_PLACES_PATTERN.test(text)) return false;
    if (BR_PLACES_PATTERN.test(text)) return true;
    return evidence.brGeoFiltered === true || evidence.source === 'gupy';
  }

  if (WORLDWIDE_SIGNAL.test(text) || LATAM_SIGNAL.test(text) || BR_EXPLICIT.test(text)) return true;
  if (country && !BR_EXPLICIT.test(country)) return false;
  if (FOREIGN_PLACES_PATTERN.test(text)) return false;
  if (BR_PLACES_PATTERN.test(text)) return true;
  return PLAIN_REMOTE.test(text);
}

// --- Relevância de título --------------------------------------------------

const TITLE_STOPWORDS = new Set([
  'de', 'da', 'do', 'das', 'dos', 'e', 'em', 'para', 'com', 'of', 'the', 'and', 'for', 'in', 'at',
  'a', 'an', 'o', 'os', 'as', 'um', 'uma', 'ao', 'aos'
]);
const TITLE_SENIORITY_WORDS = new Set([
  'estagio', 'intern', 'trainee', 'junior', 'jr', 'pleno', 'senior', 'sr', 'especialista', 'staff',
  'principal', 'mid', 'midlevel', 'entry', 'entrylevel'
]);
const TITLE_MODALITY_WORDS = new Set(['remoto', 'remota', 'remote', 'hibrido', 'hibrida', 'hybrid', 'presencial', 'onsite']);

const SYNONYM_GROUPS: string[][] = [
  ['engenheiro', 'engenheira', 'engineer', 'engenharia', 'engineering'],
  ['desenvolvedor', 'desenvolvedora', 'developer', 'dev', 'desenvolvimento', 'development', 'programador', 'programadora', 'programmer'],
  ['analista', 'analyst'],
  ['dados', 'data'],
  ['nuvem', 'cloud'],
  ['arquiteto', 'arquiteta', 'architect', 'arquitetura', 'architecture'],
  ['gerente', 'manager', 'gestao', 'management', 'gestor', 'gestora'],
  ['suporte', 'support'],
  ['seguranca', 'security'],
  ['qualidade', 'quality', 'qa', 'teste', 'testes', 'testing', 'test'],
  ['produto', 'product'],
  ['projeto', 'projetos', 'project', 'projects'],
  ['sistema', 'sistemas', 'system', 'systems'],
  ['infraestrutura', 'infrastructure', 'infra'],
  ['rede', 'redes', 'network', 'networking'],
  ['banco', 'database', 'db'],
  ['frontend', 'front'],
  ['backend', 'back'],
  ['fullstack', 'full'],
  ['devops', 'sre'],
  ['plataforma', 'platform'],
  ['automacao', 'automation'],
  ['integracao', 'integration'],
  ['mobile', 'movel'],
  ['tecnico', 'tecnica', 'technical', 'technician'],
  ['consultor', 'consultora', 'consultant'],
  ['coordenador', 'coordenadora', 'coordinator'],
  ['diretor', 'diretora', 'director'],
  ['designer', 'design'],
  ['cientista', 'scientist'],
  ['operacoes', 'operations', 'ops'],
  ['confiabilidade', 'reliability'],
  ['lead', 'lider', 'lideranca', 'leadership'],
  ['tech', 'tecnologia', 'technology', 'tecnologico', 'tecnologica']
];
const SYNONYMS_BY_TOKEN = new Map<string, string[]>();
for (const group of SYNONYM_GROUPS) {
  for (const token of group) SYNONYMS_BY_TOKEN.set(token, group);
}

/** Funções não-engenharia que o match fuzzy das fontes costuma trazer. */
const NON_ENGINEERING_TITLE_PHRASES = [
  'account executive', 'account manager', 'customer service', 'customer support', 'customer success',
  'customer experience', 'business development', 'inside sales', 'field sales', 'sales', 'vendas',
  'vendedor', 'vendedora', 'analista de vendas', 'representante comercial', 'sdr', 'bdr', 'recruiter',
  'recrutador', 'recrutadora', 'recrutamento', 'marketing', 'atendimento', 'suporte ao cliente',
  'executivo de contas', 'executiva de contas', 'gerente de contas', 'pre vendas', 'presales',
  'pre sales', 'human resources', 'recursos humanos'
];

function containsPhrase(normalizedText: string, phrase: string): boolean {
  return new RegExp(`\\b${phrase.replace(/ /g, '\\s+')}\\b`).test(normalizedText);
}

function coreTitleTokens(roleTitle: string): string[] {
  const tokens = tokenize(roleTitle).filter(
    (t) => !TITLE_STOPWORDS.has(t) && !TITLE_SENIORITY_WORDS.has(t) && !TITLE_MODALITY_WORDS.has(t)
  );
  return [...new Set(tokens)];
}

/**
 * Relevância pelo TÍTULO (match só na descrição não basta): exige pelo menos
 * metade dos tokens-núcleo do título buscado (mín. 1), com sinônimos PT↔EN,
 * e rejeita funções não-engenharia — salvo se o próprio título buscado for
 * daquela função (ex.: buscar "Sales Engineer").
 */
export function isTitleRelevant(title: string, roleTitle: string): boolean {
  const normalizedTitle = normalizeText(title);
  const normalizedRole = normalizeText(roleTitle);
  for (const phrase of NON_ENGINEERING_TITLE_PHRASES) {
    if (containsPhrase(normalizedTitle, phrase) && !containsPhrase(normalizedRole, phrase)) {
      return false;
    }
  }
  const core = coreTitleTokens(roleTitle);
  if (core.length === 0) return true;
  const titleTokens = new Set(tokenize(title));
  const matched = core.filter((token) => (SYNONYMS_BY_TOKEN.get(token) ?? [token]).some((s) => titleTokens.has(s))).length;
  return matched >= Math.max(1, core.length / 2);
}

/** Tag do Jobicy: token mais distintivo do título, não a primeira palavra. */
export function pickJobicyTag(roleTitle: string): string {
  const tokens = coreTitleTokens(roleTitle);
  const distinctive = [
    'devops', 'sre', 'backend', 'frontend', 'fullstack', 'cloud', 'data', 'dados', 'security',
    'seguranca', 'mobile', 'qa', 'platform', 'plataforma', 'infrastructure', 'infraestrutura',
    'software', 'developer', 'desenvolvedor', 'engineer', 'engenheiro'
  ];
  for (const candidate of distinctive) {
    if (tokens.includes(candidate)) return candidate;
  }
  let longest = '';
  for (const token of tokens) {
    if (token.length > longest.length) longest = token;
  }
  return longest || 'devops';
}

// --- Filtro combinado ------------------------------------------------------

/**
 * Aplica título → local → modalidade → senioridade (nesta ordem; o primeiro
 * motivo que reprova é o contado em `filteredOut.byReason`).
 * `deferUnknown*` é só para o pré-filtro de cards do LinkedIn, antes de
 * buscar a descrição completa: desconhecido ainda pode se resolver nela.
 */
export function filterCandidates(
  candidates: ScrapeCandidate[],
  filters: ResolvedSearchFilters & { roleTitle: string },
  options: { deferUnknownSeniority?: boolean; deferUnknownModality?: boolean } = {}
): { kept: ScrapeCandidate[]; filteredOut: FilteredOutSummary } {
  const kept: ScrapeCandidate[] = [];
  const byReason: Record<FilterDiscardReason, number> = { title: 0, location: 0, modality: 0, seniority: 0 };

  for (const candidate of candidates) {
    if (!isTitleRelevant(candidate.title, filters.roleTitle)) {
      byReason.title += 1;
      continue;
    }
    if (!isLocationEligible(candidate.location || '', filters.locationScope, candidate)) {
      byReason.location += 1;
      continue;
    }
    if (!matchesModality(candidate, filters.workModes, options.deferUnknownModality === true)) {
      byReason.modality += 1;
      continue;
    }
    if (filters.seniorities.size > 0) {
      const detected = detectExplicitSeniorities(candidate.title, candidate.description);
      const deferred = options.deferUnknownSeniority === true && detected.size === 0;
      if (!deferred && ![...detected].some((s) => filters.seniorities.has(s))) {
        byReason.seniority += 1;
        continue;
      }
    }
    kept.push(candidate);
  }

  const total = byReason.title + byReason.location + byReason.modality + byReason.seniority;
  return { kept, filteredOut: { total, byReason } };
}

function mergeFilteredOut(target: FilteredOutSummary, extra: FilteredOutSummary): void {
  target.total += extra.total;
  target.byReason.title += extra.byReason.title;
  target.byReason.location += extra.byReason.location;
  target.byReason.modality += extra.byReason.modality;
  target.byReason.seniority += extra.byReason.seniority;
}


export function isSafeExternalHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === '::' ||
      host.startsWith('fe80:') ||
      host.startsWith('fc00:') ||
      host.startsWith('fd00:') ||
      host === 'metadata.google.internal'
    ) {
      return false;
    }
    // Check IPv4 private / loopback / link-local / cloud metadata ranges
    const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (ipv4Match) {
      const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
      if (
        a === 0 ||
        a === 10 ||
        a === 127 ||
        (a === 169 && b === 254) ||
        (a === 172 && b >= 16 && b <= 31) ||
        (a === 192 && b === 168) ||
        (a === 100 && b >= 64 && b <= 127)
      ) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function sanitizeExternalUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  if (/^mailto:[^\s<>"]+$/i.test(trimmed)) return trimmed;
  return isSafeExternalHttpUrl(trimmed) ? trimmed : '';
}

function detectPlatformFromUrl(url: string, description = ''): string {
  const lower = `${url} ${description}`.toLowerCase();
  if (lower.includes('gupy.io') || /\bgupy\b/i.test(lower)) return 'Gupy';
  if (lower.includes('inhire.app') || lower.includes('inhire.com') || /\binhire\b/i.test(lower)) return 'InHire';
  if (lower.includes('greenhouse.io')) return 'Greenhouse';
  if (lower.includes('lever.co')) return 'Lever';
  if (lower.includes('workday')) return 'Workday';
  if (lower.includes('linkedin.com')) return 'LinkedIn';
  if (lower.includes('mailto:')) return 'E-mail Direto';
  return 'Portal / Direto';
}

function stripHtmlTags(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/li>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function buildSearchQueryFromProfile(
  profile: Profile,
  seniorityFilter: string | string[] = 'all',
  workMode: WorkModeFilter = 'remoto_br',
  extra?: {
    customQueryTitle?: string;
    seniorities?: string[];
    locationFilter?: LocationScope;
    workModes?: ModalityOption[];
    datePosted?: DatePostedFilter;
  }
): { keywords: string; location: string; remoteFilter: string; roleTitle: string; timePostedParam: string } {
  // Primary search driver is customQueryTitle entered in the Search Popup (falls back to profile.titlePt if omitted)
  const baseTitleSource = extra?.customQueryTitle?.trim() || profile.titlePt || 'DevOps Engineer';
  const rawTitle = baseTitleSource
    .split(/[|•–—/]/)[0]
    .replace(/\s*\(.*?\)/g, '')
    .trim();
  const roleTitle = rawTitle || 'DevOps Engineer';

  const seniorityMap: Record<string, string> = {
    all: '',
    estagio: 'Estágio',
    junior: 'Junior',
    junior_pleno: 'Junior Pleno',
    pleno: 'Pleno',
    senior: 'Senior',
    especialista: 'Especialista'
  };

  let senKeyword = '';
  const senList = extra?.seniorities?.length
    ? extra.seniorities
    : Array.isArray(seniorityFilter)
    ? seniorityFilter
    : seniorityFilter && seniorityFilter !== 'all'
    ? [seniorityFilter]
    : [];

  if (senList.length > 0 && senList.length < 6) {
    senKeyword = senList
      .map((s) => seniorityMap[s] || '')
      .filter(Boolean)
      .slice(0, 2)
      .join(' ');
  }

  const keywords = [roleTitle, senKeyword].filter(Boolean).join(' ').trim();

  // Map Modalities (Checkboxes: Remoto='2', Híbrido='3', Presencial='1')
  const modeToCode: Record<ModalityOption, string> = {
    remoto: '2',
    hibrido: '3',
    presencial: '1'
  };

  let remoteFilter = '2';
  if (extra?.workModes !== undefined) {
    if (extra.workModes.length === 0 || extra.workModes.length === 3) {
      remoteFilter = '2,3,1';
    } else {
      remoteFilter = extra.workModes.map((m) => modeToCode[m] || '2').join(',');
    }
  } else if (workMode === 'hibrido_br' || workMode === 'hibrido_sp') {
    remoteFilter = '3';
  } else if (workMode === 'presencial_br') {
    remoteFilter = '1';
  }

  // Map Location (Brasil vs Global/LatAm)
  let location = 'Brazil';
  if (extra?.locationFilter === 'global' || workMode === 'remoto_global') {
    location = 'Worldwide';
  }

  // Map Date Posted filter to LinkedIn f_TPR parameter
  const tprMap: Record<string, string> = {
    '24h': 'r86400',
    '3d': 'r259200',
    '7d': 'r604800',
    '30d': 'r2592000'
  };
  const timePostedParam = extra?.datePosted ? tprMap[extra.datePosted] || '' : '';

  return { keywords, location, remoteFilter, roleTitle, timePostedParam };
}

export function parseLinkedInGuestSearchHtml(html: string): Array<{
  jobId: string;
  title: string;
  company: string;
  location: string;
  url: string;
  postedAt: string;
}> {
  const cards = html.split('<li').slice(1);
  const results: Array<{ jobId: string; title: string; company: string; location: string; url: string; postedAt: string }> = [];

  for (const card of cards) {
    const idMatch = card.match(/data-entity-urn="urn:li:jobPosting:(\d+)"/);
    const titleMatch = card.match(/base-search-card__title[^>]*>([\s\S]*?)<\/h3>/i);
    const companyMatch = card.match(/base-search-card__subtitle[^>]*>([\s\S]*?)<\/h4>/i);
    const locMatch = card.match(/job-search-card__location[^>]*>([\s\S]*?)<\/span>/i);
    const linkMatch = card.match(/href="(https:\/\/[^"?]+linkedin\.com\/jobs\/view\/[^"?]+)/i);
    const dateMatch = card.match(/<time[^>]*datetime="([^"]+)"/i);

    if (!idMatch || !titleMatch) continue;
    const jobId = idMatch[1];
    const title = stripHtmlTags(titleMatch[1]);
    const company = companyMatch ? stripHtmlTags(companyMatch[1]) : 'Empresa no LinkedIn';
    const location = locMatch ? stripHtmlTags(locMatch[1]) : 'Remoto';
    const url = linkMatch ? linkMatch[1] : `https://www.linkedin.com/jobs/view/${jobId}`;
    const postedAt = dateMatch ? new Date(dateMatch[1].trim()).toISOString() : new Date().toISOString();

    results.push({ jobId, title, company, location, url, postedAt });
  }

  return results;
}

export async function collectRemoteDevOpsJobs(
  db: AppDatabase,
  fetchImpl: typeof fetch = fetch,
  options: {
    customQueryTitle?: string;
    seniorityFilter?: string;
    seniorities?: string[];
    workMode?: WorkModeFilter;
    locationFilter?: LocationScope;
    workModes?: ModalityOption[];
    datePosted?: DatePostedFilter;
  } = {}
): Promise<{
  added: number;
  total: number;
  jobs: Job[];
  sourceSummary: string[];
  filteredOut: FilteredOutSummary;
  roleTitleUsed: string;
  queryUsed: string;
}> {
  const beforeCount = db.listJobs().length;
  const profile = db.getProfile();
  const weights = db.getPreferenceWeights();

  // Filtros resolvidos uma vez: local default Brasil, worldwide só explícito.
  const filters = resolveSearchFilters(options);
  const isBrazilOnly = filters.locationScope === 'br';
  // locationFilter explícito vence workMode contraditório também na query.
  const effectiveWorkMode: WorkModeFilter =
    isBrazilOnly && options.workMode === 'remoto_global' ? 'remoto_br' : options.workMode || 'remoto_br';
  const query = buildSearchQueryFromProfile(profile, options.seniorityFilter || 'all', effectiveWorkMode, {
    customQueryTitle: options.customQueryTitle,
    seniorities: options.seniorities,
    locationFilter: filters.locationScope,
    workModes: options.workModes,
    datePosted: options.datePosted
  });
  const filterSpec = { ...filters, roleTitle: query.roleTitle };

  const keptCandidates: ScrapeCandidate[] = [];
  const sourceSummary: string[] = [];
  const filteredOut: FilteredOutSummary = {
    total: 0,
    byReason: { title: 0, location: 0, modality: 0, seniority: 0 }
  };

  // Filtra um lote de uma fonte, aplica o teto pós-filtro e acumula motivos.
  const acceptFromSource = (raw: ScrapeCandidate[], cap: number): ScrapeCandidate[] => {
    const { kept, filteredOut: discarded } = filterCandidates(raw, filterSpec);
    mergeFilteredOut(filteredOut, discarded);
    const accepted = kept.slice(0, cap);
    keptCandidates.push(...accepted);
    return accepted;
  };
  const summaryLine = (label: string, keptCount: number, discardedCount: number, term: string): string =>
    `${label} (${keptCount} vagas após filtros para "${term}"; ${discardedCount} descartadas)`;

  // 1. Live LinkedIn Guest Jobs Search directed by customQueryTitle, Seniority, Location & Modality
  try {
    const startOffset = scrapePageOffset;
    scrapePageOffset = (scrapePageOffset + 10) % 40;
    const tprPart = query.timePostedParam ? `&f_TPR=${query.timePostedParam}` : '';
    const geoPart = isBrazilOnly ? '&geoId=106057199' : '';
    const liSearchUrl = `https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=${encodeURIComponent(
      query.keywords
    )}&location=${encodeURIComponent(query.location)}${geoPart}&f_WT=${encodeURIComponent(query.remoteFilter)}${tprPart}&start=${startOffset}`;

    // f_WT de modalidade única é evidência fraca da modalidade do card;
    // nunca vira rótulo gravado no location.
    const weakModality: ModalityOption | undefined =
      query.remoteFilter === '2' ? 'remoto' : query.remoteFilter === '3' ? 'hibrido' : query.remoteFilter === '1' ? 'presencial' : undefined;

    const liResp = await fetchImpl(liSearchUrl, {
      headers: {
        'user-agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
      }
    });

    if (liResp.ok) {
      const bodyText = await liResp.text();
      // Check if it's JSON (from unit test mock) or LinkedIn HTML
      if (bodyText.trim().startsWith('{')) {
        const json = JSON.parse(bodyText) as {
          jobs?: Array<{
            title?: string;
            company_name?: string;
            url?: string;
            candidate_required_location?: string;
            description?: string;
            publication_date?: string;
          }>;
        };
        const raw: ScrapeCandidate[] = [];
        for (const item of json.jobs || []) {
          if (!item.title || !item.company_name || !item.url) continue;
          raw.push({
            title: item.title,
            company: item.company_name,
            url: item.url,
            platform: detectPlatformFromUrl(item.url),
            location: item.candidate_required_location || '100% Remote',
            description: stripHtmlTags(item.description || item.title),
            postedAt: item.publication_date ? new Date(item.publication_date).toISOString() : new Date().toISOString(),
            source: 'linkedin',
            weakModality,
            brGeoFiltered: isBrazilOnly
          });
        }
        const before = filteredOut.total;
        const accepted = acceptFromSource(raw, 7);
        sourceSummary.push(summaryLine('LinkedIn Jobs', accepted.length, filteredOut.total - before, query.keywords));
      } else {
        // Pré-filtro nos cards ANTES do corte/detalhe: irrelevante não consome
        // vaga de detalhe. Senioridade/modalidade desconhecidas no card são
        // adiadas para depois da descrição completa.
        const parsedCards = parseLinkedInGuestSearchHtml(bodyText);
        const cardCandidates: ScrapeCandidate[] = parsedCards.map((card) => ({
          title: card.title,
          company: card.company,
          url: card.url,
          platform: detectPlatformFromUrl(card.url),
          location: card.location,
          description: '',
          postedAt: card.postedAt,
          source: 'linkedin' as const,
          weakModality,
          brGeoFiltered: isBrazilOnly
        }));
        const { kept: keptCards, filteredOut: cardDiscarded } = filterCandidates(cardCandidates, filterSpec, {
          deferUnknownSeniority: true,
          deferUnknownModality: true
        });
        mergeFilteredOut(filteredOut, cardDiscarded);
        const cardByCandidate = new Map(cardCandidates.map((candidate, i) => [candidate, parsedCards[i]]));
        const cardsToDetail = keptCards
          .map((candidate) => cardByCandidate.get(candidate))
          .filter((card): card is (typeof parsedCards)[number] => Boolean(card))
          .slice(0, 7);

        // Fetch full descriptions in parallel for up to 7 cards (pós-filtro)
        const detailedCards: ScrapeCandidate[] = await Promise.all(
          cardsToDetail.map(async (card) => {
            let fullDesc = `Vaga de ${card.title} na empresa ${card.company} (${card.location}).`;
            try {
              const detResp = await fetchImpl(
                `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${card.jobId}`,
                { headers: { 'user-agent': 'Mozilla/5.0' } }
              );
              if (detResp.ok) {
                const detHtml = await detResp.text();
                const markupMatch = detHtml.match(/show-more-less-html__markup[^>]*>([\s\S]*?)<\/div>/i);
                if (markupMatch) {
                  fullDesc = stripHtmlTags(markupMatch[1]);
                }
              }
            } catch {
              // Keep card summary if detail call fails
            }
            return {
              title: card.title,
              company: card.company,
              url: card.url,
              platform: detectPlatformFromUrl(card.url, fullDesc),
              // Location exatamente como veio do card — sem fabricar "(Remoto)".
              location: card.location,
              description: fullDesc,
              postedAt: card.postedAt,
              source: 'linkedin' as const,
              weakModality,
              brGeoFiltered: isBrazilOnly
            };
          })
        );
        const before = filteredOut.total;
        const accepted = acceptFromSource(detailedCards, 7);
        sourceSummary.push(
          summaryLine('LinkedIn Jobs', accepted.length, cardDiscarded.total + (filteredOut.total - before), query.keywords)
        );
      }
    }
  } catch {
    // Continue to secondary feeds
  }

  // 2. When Local is Brasil, also query Gupy Public Brazil Portal API (never Worldwide boards)
  if (isBrazilOnly) {
    try {
      const gupyResp = await fetchImpl(
        `https://portal.api.gupy.io/api/v1/jobs?jobName=${encodeURIComponent(query.roleTitle)}&limit=20`,
        { headers: { 'user-agent': 'CamaleaoATS/1.0', accept: 'application/json' } }
      );
      if (gupyResp.ok) {
        const gupyData = (await gupyResp.json()) as {
          data?: Array<{
            name?: string;
            careerPageName?: string;
            companyName?: string;
            jobUrl?: string;
            city?: string;
            state?: string;
            country?: string;
            isRemoteWork?: boolean;
            workplaceType?: string;
            description?: string;
            publishedDate?: string;
          }>;
        };
        if (Array.isArray(gupyData.data)) {
          const raw: ScrapeCandidate[] = [];
          for (const g of gupyData.data) {
            const company = g.careerPageName || g.companyName;
            if (!g.name || !company || !g.jobUrl) continue;
            const structuredModality: ModalityOption | undefined =
              g.workplaceType === 'hybrid'
                ? 'hibrido'
                : g.workplaceType === 'on-site'
                  ? 'presencial'
                  : g.workplaceType === 'remote' || g.isRemoteWork
                    ? 'remoto'
                    : undefined;
            const modeStr =
              structuredModality === 'hibrido'
                ? 'Híbrido'
                : structuredModality === 'presencial'
                  ? 'Presencial'
                  : structuredModality === 'remoto'
                    ? 'Remoto'
                    : 'Brasil';
            const cityState = [g.city, g.state].filter(Boolean).join(' - ') || 'Brasil';
            raw.push({
              title: g.name,
              company,
              url: g.jobUrl,
              platform: 'Gupy',
              location: `${cityState} (${modeStr})`,
              description: stripHtmlTags(g.description || g.name),
              postedAt: g.publishedDate ? new Date(g.publishedDate).toISOString() : new Date().toISOString(),
              source: 'gupy',
              structuredModality,
              country: g.country
            });
          }
          const before = filteredOut.total;
          const accepted = acceptFromSource(raw, 6);
          sourceSummary.push(summaryLine('Gupy Brasil', accepted.length, filteredOut.total - before, query.roleTitle));
        }
      }
    } catch {
      // Continue
    }
  }

  // 3. Worldwide feeds (Jobicy & Remotive) ONLY when Global/LatAm is explicitly selected.
  //    Default (sem locationFilter) é Brasil e nunca chama estes boards.
  if (!isBrazilOnly) {
    try {
      const roleTag = pickJobicyTag(query.roleTitle);
      const jobicyResp = await fetchImpl(`https://jobicy.com/api/v2/remote-jobs?count=20&tag=${encodeURIComponent(roleTag)}`, {
        headers: { 'user-agent': 'CamaleaoATS/1.0' }
      });
      if (jobicyResp.ok) {
        const data = (await jobicyResp.json()) as {
          jobs?: Array<{
            jobTitle?: string;
            companyName?: string;
            url?: string;
            jobGeo?: string;
            jobDescription?: string;
            pubDate?: string;
          }>;
        };
        if (Array.isArray(data.jobs)) {
          const raw: ScrapeCandidate[] = [];
          for (const item of data.jobs) {
            if (!item.jobTitle || !item.companyName || !item.url) continue;
            raw.push({
              title: item.jobTitle,
              company: item.companyName,
              url: item.url,
              platform: detectPlatformFromUrl(item.url),
              location: `100% Remote (${item.jobGeo || 'Worldwide'})`,
              description: stripHtmlTags(item.jobDescription || item.jobTitle),
              postedAt: item.pubDate ? new Date(item.pubDate).toISOString() : new Date().toISOString(),
              source: 'jobicy',
              structuredModality: 'remoto'
            });
          }
          const before = filteredOut.total;
          const accepted = acceptFromSource(raw, 5);
          sourceSummary.push(summaryLine('Jobicy Remote', accepted.length, filteredOut.total - before, roleTag));
        }
      }
    } catch {
      // Continue
    }

    try {
      const remResp = await fetchImpl(
        `https://remotive.com/api/remote-jobs?search=${encodeURIComponent(query.roleTitle)}&limit=20`,
        {
          headers: { 'user-agent': 'CamaleaoATS/1.0' }
        }
      );
      if (remResp.ok) {
        const payload = (await remResp.json()) as {
          jobs?: Array<{
            title?: string;
            company_name?: string;
            url?: string;
            candidate_required_location?: string;
            description?: string;
            publication_date?: string;
          }>;
        };
        if (Array.isArray(payload.jobs)) {
          const raw: ScrapeCandidate[] = [];
          for (const item of payload.jobs) {
            if (!item.title || !item.company_name || !item.url) continue;
            raw.push({
              title: item.title,
              company: item.company_name,
              url: item.url,
              platform: detectPlatformFromUrl(item.url),
              location: item.candidate_required_location || '100% Remote',
              description: stripHtmlTags(item.description || item.title),
              postedAt: item.publication_date ? new Date(item.publication_date).toISOString() : new Date().toISOString(),
              source: 'remotive',
              structuredModality: 'remoto'
            });
          }
          const before = filteredOut.total;
          const accepted = acceptFromSource(raw, 5);
          sourceSummary.push(summaryLine('Remotive', accepted.length, filteredOut.total - before, query.roleTitle));
        }
      }
    } catch {
      // Offline: sem fallback fictício — retorno vazio com summary explicando.
    }
  }

  // Sem fallback fictício: nenhuma vaga aprovada = nenhuma vaga gravada.
  if (keptCandidates.length === 0) {
    sourceSummary.push(
      filteredOut.total > 0
        ? `Nenhuma vaga passou nos filtros (${filteredOut.total} descartadas: título ${filteredOut.byReason.title}, local ${filteredOut.byReason.location}, modalidade ${filteredOut.byReason.modality}, senioridade ${filteredOut.byReason.seniority}).`
        : 'Nenhuma vaga encontrada nas fontes para os filtros selecionados.'
    );
  }

  for (const cand of keptCandidates) {
    const { source: _source, structuredModality: _structured, weakModality: _weak, country: _country, brGeoFiltered: _geo, ...jobInput } = cand;
    const lang = cand.language ?? detectJobLanguage(`${cand.title} ${cand.description}`);
    const analysis = analyzeAndHighlightJob(
      {
        title: cand.title,
        company: cand.company,
        location: cand.location || '100% Remoto',
        description: cand.description
      },
      profile,
      weights
    );

    db.upsertJob({
      ...jobInput,
      platform: cand.platform || detectPlatformFromUrl(cand.url, cand.description),
      seniority: cand.seniority ?? detectExplicitSeniority(cand.title, cand.description) ?? inferJobSeniority(cand.title, cand.description),
      language: lang,
      matchScore: analysis.matchScore
    });
  }

  const allJobs = db.listJobs();
  return {
    added: Math.max(0, allJobs.length - beforeCount),
    total: allJobs.length,
    jobs: allJobs,
    sourceSummary,
    filteredOut,
    roleTitleUsed: query.roleTitle,
    queryUsed: query.keywords
  };
}

export async function ingestJobFromUrlOrText(
  db: AppDatabase,
  input: {
    url?: string;
    rawText?: string;
    title?: string;
    company?: string;
    location?: string;
    seniority?: JobSeniority;
    recruiterName?: string;
    recruiterUrl?: string;
    recruiterEmail?: string;
  },
  fetchImpl: typeof fetch = fetch
): Promise<Job> {
  const url = sanitizeExternalUrl(input.url || '');
  let description = (input.rawText || '').trim();
  let title = (input.title || '').trim();
  const company = (input.company || '').trim() || 'Empresa Remota';

  if (url && !description && isSafeExternalHttpUrl(url)) {
    try {
      const resp = await fetchImpl(url, {
        headers: { 'user-agent': 'Mozilla/5.0 CamaleaoATS' },
        redirect: 'error',
        signal: AbortSignal.timeout(8000)
      });
      if (resp.ok) {
        const html = await resp.text();
        const titleMatch = html.match(/<title[^>]*>([^<]+)<\/title>/i);
        if (!title && titleMatch) {
          title = titleMatch[1].trim();
        }
        description = stripHtmlTags(html).slice(0, 4000);
      }
    } catch {
      // Fallback if URL requires login or redirects
    }
  }

  if (!title) {
    title = 'DevOps / SRE Engineer (Remoto)';
  }
  if (!description) {
    description = `Vaga remota de ${title} na ${company} (Stack: Cloud AWS, Docker, CI/CD, GitHub Actions, ArgoCD, Kubernetes YAML).`;
  }

  const profile = db.getProfile();
  const weights = db.getPreferenceWeights();
  const lang = detectJobLanguage(`${title} ${description}`);
  const analysis = analyzeAndHighlightJob(
    {
      title,
      company,
      location: input.location || '100% Remoto',
      description
    },
    profile,
    weights
  );

  return db.upsertJob({
    title,
    company,
    url: url || `https://www.linkedin.com/jobs/search/?keywords=${encodeURIComponent(title + ' ' + company)}`,
    platform: detectPlatformFromUrl(url, description),
    location: input.location || '100% Remoto',
    seniority: input.seniority ?? inferJobSeniority(title, description),
    description,
    language: lang,
    matchScore: analysis.matchScore,
    recruiterName: input.recruiterName,
    recruiterUrl: input.recruiterUrl,
    recruiterEmail: input.recruiterEmail
  });
}

export async function runAutoApplication(
  db: AppDatabase,
  jobId: number,
  options: { dryRun?: boolean; outputDir?: string; lang?: Language } = {}
): Promise<{
  mode: 'gupy_apresentese' | 'pdf_upload';
  movedTo: 'em_processo';
  pdfPath: string;
  playwrightScriptPath: string;
  gupyKit: GupyKit;
  stepsExecuted: string[];
}> {
  const job = db.getJob(jobId);
  if (!job) throw new Error(`Job ${jobId} not found`);

  const profile = db.getProfile();
  const targetLang = options.lang ?? job.language;
  const tailoredCv = generateHonestTailoredCv(job, profile, targetLang);
  const analysis = analyzeAndHighlightJob(job, profile, db.getPreferenceWeights());
  const recruiterMsgs = generateRecruiterMessages(job, profile, analysis.strongMatches, targetLang);

  const outDir = options.outputDir || path.join(process.cwd(), 'data', 'applications');
  fs.mkdirSync(outDir, { recursive: true });

  const safeSlug = `${job.company}-${job.id}`.replace(/[^a-zA-Z0-9_-]/g, '_');
  const pdfPath = path.join(outDir, `CV-${safeSlug}-${targetLang}.pdf`);
  const pdfBuffer = generateAtsPdfBuffer(tailoredCv, profile);
  fs.writeFileSync(pdfPath, pdfBuffer);

  const isGupy = job.platform.toLowerCase() === 'gupy' || job.url.toLowerCase().includes('gupy.io');
  const playwrightScriptPath = path.join(outDir, `auto-apply-${safeSlug}.mjs`);
  const stepsExecuted: string[] = [];

  if (isGupy) {
    const gupyScript = `// Auto-generated Playwright Gupy Runner for Job #${job.id} (${job.title} @ ${job.company})
import { chromium } from 'playwright';

const userDataDir = process.env.CAMALEAO_BROWSER_PROFILE || './data/browser-session';
const context = await chromium.launchPersistentContext(userDataDir, { headless: false });
const page = await context.newPage();

await page.goto(${JSON.stringify(job.url)});

// Gupy Mode: Preenchemos o campo "Apresente-se" e apoiamos o ajuste do currículo pré-cadastrado
const apresenteseText = ${JSON.stringify(tailoredCv.gupyKit.apresenteseText)};
const textareaSelectors = [
  'textarea[name*="apresente" i]',
  'textarea[placeholder*="apresente" i]',
  'textarea[aria-label*="Apresente-se" i]',
  'textarea'
];

for (const sel of textareaSelectors) {
  const loc = page.locator(sel).first();
  if (await loc.count() > 0) {
    await loc.fill(apresenteseText);
    break;
  }
}

console.log('Texto Apresente-se preenchido com sucesso na Gupy! Revise e clique em Finalizar candidatura.');
`;
    fs.writeFileSync(playwrightScriptPath, gupyScript, 'utf8');
    stepsExecuted.push(
      'Modo Gupy ativado: Gerado texto "Apresente-se" calibrado com as palavras-chave da vaga para a IA Gaia.',
      'Gerados os blocos de Resumo e Experiências para atualizar o CV pré-cadastrado na Gupy.',
      `Script Playwright Gupy salvo em ${playwrightScriptPath}.`,
      'Card da vaga movido automaticamente para a coluna "Em Processo".'
    );
  } else {
    const portalScript = `// Auto-generated Playwright Portal Runner (InHire / LinkedIn / Career Site) for Job #${job.id}
import { chromium } from 'playwright';

const userDataDir = process.env.CAMALEAO_BROWSER_PROFILE || './data/browser-session';
const context = await chromium.launchPersistentContext(userDataDir, { headless: false });
const page = await context.newPage();

await page.goto(${JSON.stringify(job.url)});

const fileInput = page.locator('input[type="file"]').first();
if (await fileInput.count() > 0) {
  await fileInput.setInputFiles(${JSON.stringify(pdfPath)});
}

const nameInput = page.locator('input[name*="name" i], input[placeholder*="nome" i]').first();
if (await nameInput.count() > 0) await nameInput.fill(${JSON.stringify(profile.name)});

const emailInput = page.locator('input[type="email"], input[name*="email" i]').first();
if (await emailInput.count() > 0) await emailInput.fill(${JSON.stringify(profile.email)});

const msgArea = page.locator('textarea').first();
if (await msgArea.count() > 0) await msgArea.fill(${JSON.stringify(recruiterMsgs.postAcceptDm)});

console.log('PDF ATS anexado e campos preenchidos! Revise e confirme o envio.');
`;
    fs.writeFileSync(playwrightScriptPath, portalScript, 'utf8');
    stepsExecuted.push(
      `PDF otimizado para ATS (${targetLang}) gerado em ${pdfPath}.`,
      `Script Playwright de preenchimento e upload (${job.platform}) salvo em ${playwrightScriptPath}.`,
      'Card da vaga movido automaticamente para a coluna "Em Processo".'
    );
  }

  db.moveJob(jobId, 'em_processo');

  return {
    mode: isGupy ? 'gupy_apresentese' : 'pdf_upload',
    movedTo: 'em_processo',
    pdfPath,
    playwrightScriptPath,
    gupyKit: tailoredCv.gupyKit,
    stepsExecuted
  };
}
