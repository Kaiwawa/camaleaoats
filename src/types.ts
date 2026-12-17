export type Language = 'pt-BR' | 'en';
export type SkillLevel = 'evolving' | 'practical' | 'solid';
export type KanbanStatus = 'abertas' | 'em_processo' | 'sem_sucesso' | 'ruins';
export type RecruiterStatus = 'nao_enviado' | 'aguardando_aceite' | 'dm_enviada';
export type JobSeniority = 'estagio' | 'junior' | 'junior_pleno' | 'pleno' | 'senior' | 'especialista';
export type ThemeMode = 'auto' | 'light' | 'dark';

export interface Skill {
  id: number;
  name: string;
  category: string;
  level: SkillLevel;
  /**
   * Somente aliases evidenciados da própria skill (ex.: "k8s" para Kubernetes).
   * Nunca ferramentas vizinhas/concorrentes (ex.: "gitlab ci" numa skill de
   * GitHub Actions geraria match falso para quem nunca usou GitLab).
   */
  keywords: string[];
  honestFramingPt: string;
  honestFramingEn: string;
  projectNote?: string;
}

export interface CertificationItem {
  id: number;
  name: string;
  code: string;
  issuer: string;
  year: string;
  credentialUrl?: string;
}

export interface EducationItem {
  id: number;
  course: string;
  institution: string;
  degree: string;
  status: string;
  year: string;
}

export interface PersonalProject {
  id: number;
  name: string;
  techStack: string[];
  descriptionPt: string;
  descriptionEn: string;
  url?: string;
}

export interface LanguageItem {
  id: number;
  language: string;
  proficiency: string;
}

export interface ExperienceItem {
  id: number;
  role: string;
  company: string;
  period: string;
  descriptionPt: string;
  descriptionEn: string;
}

export interface Profile {
  id: number;
  name: string;
  titlePt: string;
  titleEn: string;
  email: string;
  phone: string;
  linkedin: string;
  github: string;
  locationPt: string;
  locationEn: string;
  baseSummaryPt: string;
  baseSummaryEn: string;
  certifications: string[];
  certificationItems: CertificationItem[];
  educations: EducationItem[];
  personalProjects: PersonalProject[];
  languages: LanguageItem[];
  experiences: ExperienceItem[];
  /**
   * @deprecated Calculado por contagem de skills; a geração de CV/Gupy/recruiter
   * não usa mais estes campos. Senioridade só aparece se estiver no
   * título/resumo escritos pelo usuário. Mantidos por compatibilidade.
   */
  targetSeniority: string;
  targetSeniorityEn: string;
  skills: Skill[];
}

export interface AppSettings {
  aiProvider: 'deterministic' | 'openai' | 'gemini' | 'groq' | 'ollama';
  apiKey: string;
  modelName: string;
  baseUrl: string;
  theme: ThemeMode;
}

export interface AgentPromptMd {
  slug: string;
  title: string;
  description: string;
  content: string;
  updatedAt: string;
}

export interface NewJobInput {
  title: string;
  company: string;
  url: string;
  platform?: string;
  location?: string;
  seniority?: JobSeniority;
  description: string;
  language?: Language;
  matchScore?: number;
  recruiterName?: string;
  recruiterUrl?: string;
  recruiterEmail?: string;
  postedAt?: string;
}

export interface Job {
  id: number;
  title: string;
  company: string;
  url: string;
  platform: string;
  location: string;
  seniority: JobSeniority;
  description: string;
  language: Language;
  status: KanbanStatus;
  rejectReason?: string;
  matchScore: number;
  recruiterName: string;
  recruiterUrl: string;
  recruiterEmail: string;
  recruiterStatus: RecruiterStatus;
  appliedAt?: string;
  postedAt: string;
  createdAt: string;
}

export interface GupyKit {
  apresenteseText: string;
  profileSummaryToUpdate: string;
  experienceBlocksToUpdate: string[];
  skillsTagsToAdd: string[];
}

export interface ScoreBreakdown {
  /** Soma dos pesos das skills do perfil que casaram (solid 1, practical 0.8, evolving 0.5). */
  matchedWeight: number;
  /** Denominador: requisitos detectados na vaga (skills casadas + gaps do léxico). */
  requirementWeight: number;
  /** Ajuste de preferência (híbrido/presencial, pesos aprendidos), fora do matchScore. */
  preferenceAdjustment: number;
  basis: 'requirements' | 'insufficient-data';
}

export interface JobAnalysis {
  /** Cobertura ponderada dos requisitos detectados, 0–95. Zero match = 0. */
  matchScore: number;
  scoreBreakdown: ScoreBreakdown;
  highlightedHtml: string;
  strongMatches: string[];
  evolvingMatches: string[];
  missingKeywords: string[];
  preferenceAlerts: string[];
}

export interface TailoredProject extends PersonalProject {
  relevant: boolean;
}

export interface TailoredCv {
  language: Language;
  targetRoleTitle: string;
  summary: string;
  certifications: string[];
  educations: EducationItem[];
  /** Todos os projetos do perfil, relevantes primeiro. */
  projects: TailoredProject[];
  /** Subconjunto relevante (compatibilidade com UI/scraper). */
  relevantProjects: PersonalProject[];
  /** Todos os idiomas do perfil, já localizados. */
  languages: LanguageItem[];
  highlights: string[];
  /** Experiências separadas das skills. */
  experienceEntries: { header: string; description: string }[];
  /** Linhas de experiência (compatibilidade); não mistura skills. */
  experienceBullets: string[];
  orderedSkills: { name: string; category: string; level: SkillLevel; framing: string; matched: boolean }[];
  matchedSkills: string[];
  missingKeywords: string[];
  honestAdjustmentsMade: string[];
  gupyKit: GupyKit;
}

export interface RecruiterMessages {
  language: Language;
  inviteNote: string;
  inviteCharCount: number;
  postAcceptDm: string;
  emailSubject: string;
  emailBody: string;
  linkedinSearchUrl: string;
}
