import zlib from 'node:zlib';
import type {
  ExperienceItem,
  Job,
  JobAnalysis,
  Language,
  LanguageItem,
  PersonalProject,
  Profile,
  RecruiterMessages,
  Skill,
  SkillLevel,
  TailoredCv,
  TailoredProject
} from './types.ts';

/**
 * Princípio norteador: tudo que sai no CV/Gupy/recruiter/PDF rastreia para um
 * campo do Profile. Templates só contribuem com estrutura e conectivos,
 * nunca com fatos (cargo, certificação, ferramenta, senioridade).
 * Sem evidência no perfil, o texto omite — e a ausência vira
 * missingKeywords/alerta, não claim "transferível".
 */

export const ANTI_HALLUCINATION_SYSTEM_PROMPT = `
Você é o motor de adaptação de currículo e abordagem do CamaleãoATS.
REGRAS RÍGIDAS E IMUTÁVEIS ANTI-ALUCINAÇÃO:
1. É estritamente proibido inventar empresas, cargos, anos de experiência, certificações, ferramentas ou senioridade que não estejam no Perfil do candidato.
2. Descreva cada habilidade exatamente no nível e no enquadramento registrados no Perfil; habilidade em evolução é descrita como está no enquadramento, sem inflar para experiência avançada.
3. Requisito da vaga sem evidência no Perfil é um gap: omita do texto gerado e reporte como palavra-chave faltante. Nunca afirme adaptabilidade, equivalência ou experiência transferível com ferramenta não listada.
4. Toda frase gerada para o PDF ou para o campo "Apresente-se" da Gupy deve ser 100% defensável pelo candidato em uma entrevista técnica.
`.trim();

/** Prompt anti-alucinação com a lista fechada do que o perfil permite afirmar. */
export function buildAntiHallucinationPrompt(profile: Profile): string {
  const certs = formatCertifications(profile);
  const skills = profile.skills.map((s) => `${s.name} (${s.level})`);
  return [
    ANTI_HALLUCINATION_SYSTEM_PROMPT,
    '',
    `Certificações permitidas (somente estas): ${certs.length ? certs.join('; ') : 'nenhuma listada no perfil'}.`,
    `Habilidades permitidas (somente estas, nos níveis indicados): ${skills.length ? skills.join('; ') : 'nenhuma listada no perfil'}.`
  ].join('\n');
}

export function detectJobLanguage(text: string): Language {
  const sample = ` ${text.toLowerCase()} `;
  const enWords = [' we ', ' are ', ' looking ', ' experience ', ' requirements ', ' with ', ' strong ', ' working ', ' remote ', ' years '];
  const ptWords = [' vaga ', ' experiência ', ' experiencia ', ' requisitos ', ' buscamos ', ' atuação ', ' atuacao ', ' para ', ' remoto ', ' anos '];

  let enScore = 0;
  let ptScore = 0;

  for (const w of enWords) if (sample.includes(w)) enScore++;
  for (const w of ptWords) if (sample.includes(w)) ptScore++;

  return enScore > ptScore ? 'en' : 'pt-BR';
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeRegex(term: string): string {
  return term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Minúsculas + remoção de acentos: um só caminho de matching para tudo. */
export function normalizeTerm(s: string): string {
  return (s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * O termo aparece no texto com fronteira de palavra (não-alfanumérico
 * adjacente)? "git" não casa "digital", "java" não casa "javascript",
 * "automação" casa a keyword "automacao" e vice-versa.
 */
export function termMatches(text: string, term: string): boolean {
  const normalizedText = normalizeTerm(text);
  const normalizedTerm = normalizeTerm(term);
  if (!normalizedText || !normalizedTerm) return false;
  const startsAlnum = /[a-z0-9]/.test(normalizedTerm[0]);
  const endsAlnum = /[a-z0-9]/.test(normalizedTerm[normalizedTerm.length - 1]);
  const prefix = startsAlnum ? '(?<![a-z0-9])' : '';
  const suffix = endsAlnum ? '(?![a-z0-9])' : '';
  return new RegExp(`${prefix}${escapeRegex(normalizedTerm)}${suffix}`).test(normalizedText);
}

interface LocalizedText {
  text: string;
  /** True quando o campo do idioma-alvo falta (ou é cópia do outro) e o original foi exibido. */
  untranslated: boolean;
}

/**
 * Escolhe o campo do idioma-alvo. Se faltar ou for idêntico ao outro campo,
 * devolve o original sinalizando untranslated — nunca "traduz" por dicionário.
 */
function pickLocalized(pt: string, en: string, lang: Language): LocalizedText {
  const ptText = (pt || '').trim();
  const enText = (en || '').trim();
  const target = lang === 'en' ? enText : ptText;
  const other = lang === 'en' ? ptText : enText;
  if (!target && !other) return { text: '', untranslated: false };
  if (!target) return { text: other, untranslated: true };
  if (other && target === other) return { text: target, untranslated: true };
  return { text: target, untranslated: false };
}

const LANGUAGE_NAMES: Array<{ pt: string; en: string }> = [
  { pt: 'Português', en: 'Portuguese' },
  { pt: 'Inglês', en: 'English' },
  { pt: 'Espanhol', en: 'Spanish' },
  { pt: 'Francês', en: 'French' },
  { pt: 'Alemão', en: 'German' },
  { pt: 'Italiano', en: 'Italian' },
  { pt: 'Japonês', en: 'Japanese' },
  { pt: 'Chinês', en: 'Chinese' }
];

const PROFICIENCY_PARTS: Array<{ pt: string; en: string }> = [
  { pt: 'Nativo', en: 'Native' },
  { pt: 'Fluente', en: 'Fluent' },
  { pt: 'Avançado', en: 'Advanced' },
  { pt: 'Intermediário', en: 'Intermediate' },
  { pt: 'Básico', en: 'Basic' },
  { pt: 'Leitura Técnica', en: 'Technical reading' },
  { pt: 'Técnico', en: 'Technical' }
];

function localizeLanguages(languages: LanguageItem[], lang: Language): LanguageItem[] {
  return (languages || []).map((item) => {
    const nameEntry = LANGUAGE_NAMES.find(
      (e) => normalizeTerm(e.pt) === normalizeTerm(item.language) || normalizeTerm(e.en) === normalizeTerm(item.language)
    );
    const language = nameEntry ? (lang === 'en' ? nameEntry.en : nameEntry.pt) : item.language;
    const proficiency = (item.proficiency || '')
      .split('/')
      .map((part) => {
        const trimmed = part.trim();
        const entry = PROFICIENCY_PARTS.find(
          (e) => normalizeTerm(e.pt) === normalizeTerm(trimmed) || normalizeTerm(e.en) === normalizeTerm(trimmed)
        );
        return entry ? (lang === 'en' ? entry.en : entry.pt) : trimmed;
      })
      .filter(Boolean)
      .join(' / ');
    return { ...item, language, proficiency };
  });
}

function localizePeriod(period: string, lang: Language): string {
  if (!period) return '';
  return lang === 'en'
    ? period.replace(/\b(atual|presente|momento)\b/gi, 'Present')
    : period.replace(/\b(present|current)\b/gi, 'Atual');
}

/** Certificações reais do perfil, formatadas; lista vazia = nenhuma menção. */
function formatCertifications(profile: Profile): string[] {
  const items = profile.certificationItems || [];
  if (items.length > 0) {
    return items.map((c) => {
      const codePart = c.code && !c.name.toUpperCase().includes(c.code.toUpperCase()) ? ` (${c.code})` : '';
      const issuerPart = c.issuer ? ` - ${c.issuer}` : '';
      const yearPart = c.year ? ` (${c.year})` : '';
      return `${c.name}${codePart}${issuerPart}${yearPart}`;
    });
  }
  return [...(profile.certifications || [])];
}

interface Strings {
  adherence: (jobTitle: string, company: string, skills: string) => string;
  experienceAlignment: (company: string, skills: string) => string;
  gupyGreeting: (company: string, jobTitle: string) => string;
  gupyEvidenceIntro: string;
  certificationsLine: (certs: string) => string;
  relevantProjectLine: (name: string, stack: string, description: string) => string;
  languagesLine: (languages: string) => string;
  locationLine: (location: string) => string;
  gupyClosing: (company: string) => string;
  adjustmentMatched: (skills: string) => string;
  adjustmentNoMatch: string;
  adjustmentMissing: (keywords: string) => string;
  adjustmentExperiences: (count: number) => string;
  adjustmentUntranslated: (count: number) => string;
  adjustmentProjects: (total: number, relevant: number) => string;
  recruiterGreeting: (firstName: string) => string;
  recruiterInvite: (greeting: string, role: string, company: string, presentation: string) => string;
  recruiterWorksAs: (title: string, stack: string) => string;
  recruiterWorksWith: (stack: string) => string;
  dmThanks: (firstName: string) => string;
  dmApplied: (jobTitle: string, company: string) => string;
  dmClosing: string;
  emailSubject: (jobTitle: string, name: string, stack: string) => string;
  signOff: string;
  highlightStrong: (label: string) => string;
  highlightEvolving: (label: string) => string;
  hybridAlert: string;
  companyAlert: (company: string) => string;
  learnedFilterAlert: (term: string) => string;
}

const STRINGS: Record<Language, Strings> = {
  'pt-BR': {
    adherence: (jobTitle, company, skills) =>
      `Para a vaga de ${jobTitle} na ${company}, aderência direta em ${skills}.`,
    experienceAlignment: (company, skills) =>
      ` — atuação alinhada aos requisitos da vaga na ${company} em ${skills}.`,
    gupyGreeting: (company, jobTitle) =>
      `Olá, time da ${company}! Tenho interesse na oportunidade de ${jobTitle}.`,
    gupyEvidenceIntro: 'Evidências do meu perfil relacionadas à vaga:',
    certificationsLine: (certs) => `Certificação(ões): ${certs}.`,
    relevantProjectLine: (name, stack, description) =>
      `Projeto pessoal relacionado: ${name}${stack ? ` (${stack})` : ''}${description ? ` — ${description}` : ''}`,
    languagesLine: (languages) => `Idiomas: ${languages}.`,
    locationLine: (location) => `Localização: ${location}.`,
    gupyClosing: (company) => `Fico à disposição para conversar sobre como posso contribuir com o time da ${company}.`,
    adjustmentMatched: (skills) => `Priorizou as habilidades do perfil que casam com a vaga (${skills}).`,
    adjustmentNoMatch: 'Nenhuma habilidade do perfil casou com os requisitos detectados; o texto usa apenas título e resumo do perfil, sem inventar aderência.',
    adjustmentMissing: (keywords) =>
      `A vaga pede ${keywords}, sem evidência no perfil — nada foi afirmado sobre isso no CV.`,
    adjustmentExperiences: (count) =>
      `Experiências (${count}) mantidas como registradas no perfil; sufixo de alinhamento só onde a própria experiência cita a habilidade.`,
    adjustmentUntranslated: (count) =>
      `${count} campo(s) sem versão em português exibidos no original — traduza no perfil para um CV 100% em português.`,
    adjustmentProjects: (total, relevant) =>
      `Projetos pessoais: todos os ${total} listados, ${relevant} relevante(s) para a vaga primeiro.`,
    recruiterGreeting: (firstName) => (firstName ? `Oi ${firstName}, tudo bem?` : 'Olá, tudo bem?'),
    recruiterInvite: (greeting, role, company, presentation) =>
      `${greeting} Vi a vaga de ${role} na ${company}.${presentation ? ` ${presentation}` : ''} Adoraria me conectar!`,
    recruiterWorksAs: (title, stack) => `Atuo como ${title}${stack ? ` (${stack})` : ''}.`,
    recruiterWorksWith: (stack) => `Atuo com ${stack}.`,
    dmThanks: (firstName) => (firstName ? `Oi ${firstName}, obrigado por aceitar a conexão!` : 'Olá, obrigado por aceitar a conexão!'),
    dmApplied: (jobTitle, company) =>
      `Me candidatei à vaga de ${jobTitle} na ${company} e quis me apresentar diretamente.`,
    dmClosing: 'Posso enviar meu CV atualizado por aqui, se fizer sentido. Obrigado pela atenção!',
    emailSubject: (jobTitle, name, stack) =>
      `Candidatura: ${jobTitle} — ${name}${stack ? ` (${stack})` : ''}`,
    signOff: 'Atenciosamente,',
    highlightStrong: (label) => `Ponto Forte no seu CV (${label})`,
    highlightEvolving: (label) => `Em Evolução no seu CV (${label})`,
    hybridAlert: 'Alerta: A vaga menciona modelo híbrido ou presencial.',
    companyAlert: (company) => `Alerta: Você possui vaga(s) da empresa "${company}" na coluna Vagas Ruins.`,
    learnedFilterAlert: (term) => `Filtro aprendido: contém condição penalizada em Vagas Ruins ("${term}").`
  },
  en: {
    adherence: (jobTitle, company, skills) =>
      `For the ${jobTitle} role at ${company}, direct match in ${skills}.`,
    experienceAlignment: (company, skills) =>
      ` — work aligned with ${company}'s requirements in ${skills}.`,
    gupyGreeting: (company, jobTitle) => `Hello ${company} team! I am applying for the ${jobTitle} role.`,
    gupyEvidenceIntro: 'Evidence from my profile related to this role:',
    certificationsLine: (certs) => `Certification(s): ${certs}.`,
    relevantProjectLine: (name, stack, description) =>
      `Related personal project: ${name}${stack ? ` (${stack})` : ''}${description ? ` — ${description}` : ''}`,
    languagesLine: (languages) => `Languages: ${languages}.`,
    locationLine: (location) => `Location: ${location}.`,
    gupyClosing: (company) => `I would be glad to discuss how I can contribute to the ${company} team.`,
    adjustmentMatched: (skills) => `Prioritized the profile skills that match the job (${skills}).`,
    adjustmentNoMatch: 'No profile skill matched the detected requirements; the text uses only the profile title and summary, without inventing a match.',
    adjustmentMissing: (keywords) =>
      `The job asks for ${keywords}, with no evidence in the profile — nothing was claimed about it in the CV.`,
    adjustmentExperiences: (count) =>
      `Experiences (${count}) kept as recorded in the profile; alignment suffix only where the experience itself mentions the skill.`,
    adjustmentUntranslated: (count) =>
      `${count} field(s) without an English version shown in the original — translate them in the profile for a fully English CV.`,
    adjustmentProjects: (total, relevant) =>
      `Personal projects: all ${total} listed, ${relevant} relevant to the job first.`,
    recruiterGreeting: (firstName) => (firstName ? `Hi ${firstName}!` : 'Hi there!'),
    recruiterInvite: (greeting, role, company, presentation) =>
      `${greeting} I applied for ${role} at ${company}.${presentation ? ` ${presentation}` : ''} Would love to connect!`,
    recruiterWorksAs: (title, stack) => `I work as a ${title}${stack ? ` (${stack})` : ''}.`,
    recruiterWorksWith: (stack) => `I work with ${stack}.`,
    dmThanks: (firstName) => (firstName ? `Hi ${firstName}, thanks for accepting my connection!` : 'Hi there, thanks for accepting my connection!'),
    dmApplied: (jobTitle, company) =>
      `I recently applied for the ${jobTitle} position at ${company} and wanted to introduce myself directly.`,
    dmClosing: 'I would be happy to share my updated CV here if that helps. Thanks for your time!',
    emailSubject: (jobTitle, name, stack) =>
      `Application: ${jobTitle} — ${name}${stack ? ` (${stack})` : ''}`,
    signOff: 'Best regards,',
    highlightStrong: (label) => `Strong point in your CV (${label})`,
    highlightEvolving: (label) => `Evolving in your CV (${label})`,
    hybridAlert: 'Alert: This job mentions a hybrid or on-site model.',
    companyAlert: (company) => `Alert: You have job(s) from "${company}" in the Bad Jobs column.`,
    learnedFilterAlert: (term) => `Learned filter: contains a condition penalized in Bad Jobs ("${term}").`
  }
};

/**
 * Léxico de requisitos: só detecta gaps (denominador do score e
 * missingKeywords), nunca gera claim. Grupos canônicos com aliases,
 * multi-área e extensível — adicione termos aqui, não nos templates.
 */
export const REQUIREMENT_LEXICON: Array<{ canonical: string; category: string; aliases: string[] }> = [
  // Linguagens
  { canonical: 'JavaScript', category: 'Linguagens', aliases: ['javascript'] },
  { canonical: 'TypeScript', category: 'Linguagens', aliases: ['typescript'] },
  { canonical: 'Python', category: 'Linguagens', aliases: ['python'] },
  { canonical: 'Java', category: 'Linguagens', aliases: ['java'] },
  { canonical: 'Go', category: 'Linguagens', aliases: ['golang'] },
  { canonical: 'Rust', category: 'Linguagens', aliases: ['rust'] },
  { canonical: 'C#', category: 'Linguagens', aliases: ['c#', 'csharp'] },
  { canonical: 'C++', category: 'Linguagens', aliases: ['c++'] },
  { canonical: 'PHP', category: 'Linguagens', aliases: ['php'] },
  { canonical: 'Ruby', category: 'Linguagens', aliases: ['ruby'] },
  { canonical: 'Kotlin', category: 'Linguagens', aliases: ['kotlin'] },
  { canonical: 'Swift', category: 'Linguagens', aliases: ['swift'] },
  { canonical: 'Scala', category: 'Linguagens', aliases: ['scala'] },
  { canonical: 'SQL', category: 'Dados', aliases: ['sql'] },
  // Backend
  { canonical: 'Node.js', category: 'Backend', aliases: ['node.js', 'nodejs', 'node'] },
  { canonical: 'Express', category: 'Backend', aliases: ['express.js', 'expressjs', 'express'] },
  { canonical: 'NestJS', category: 'Backend', aliases: ['nestjs', 'nest.js'] },
  { canonical: 'Django', category: 'Backend', aliases: ['django'] },
  { canonical: 'Flask', category: 'Backend', aliases: ['flask'] },
  { canonical: 'FastAPI', category: 'Backend', aliases: ['fastapi'] },
  { canonical: 'Spring', category: 'Backend', aliases: ['spring boot', 'spring'] },
  { canonical: '.NET', category: 'Backend', aliases: ['.net', 'asp.net', 'dotnet'] },
  { canonical: 'Laravel', category: 'Backend', aliases: ['laravel'] },
  { canonical: 'Ruby on Rails', category: 'Backend', aliases: ['ruby on rails', 'rails'] },
  { canonical: 'GraphQL', category: 'Backend', aliases: ['graphql'] },
  { canonical: 'REST API', category: 'Backend', aliases: ['rest api', 'restful', 'apis rest'] },
  { canonical: 'Microsserviços', category: 'Backend', aliases: ['microsservicos', 'microservices', 'microservicos'] },
  // Frontend / mobile
  { canonical: 'React', category: 'Frontend', aliases: ['react.js', 'reactjs', 'react'] },
  { canonical: 'React Native', category: 'Mobile', aliases: ['react native'] },
  { canonical: 'Angular', category: 'Frontend', aliases: ['angular'] },
  { canonical: 'Vue.js', category: 'Frontend', aliases: ['vue.js', 'vuejs', 'vue'] },
  { canonical: 'Next.js', category: 'Frontend', aliases: ['next.js', 'nextjs'] },
  { canonical: 'Nuxt', category: 'Frontend', aliases: ['nuxt'] },
  { canonical: 'Svelte', category: 'Frontend', aliases: ['svelte'] },
  { canonical: 'HTML', category: 'Frontend', aliases: ['html5', 'html'] },
  { canonical: 'CSS', category: 'Frontend', aliases: ['css3', 'css'] },
  { canonical: 'Tailwind CSS', category: 'Frontend', aliases: ['tailwind'] },
  { canonical: 'Flutter', category: 'Mobile', aliases: ['flutter'] },
  { canonical: 'Android', category: 'Mobile', aliases: ['android'] },
  { canonical: 'iOS', category: 'Mobile', aliases: ['ios'] },
  // Dados / IA
  { canonical: 'PostgreSQL', category: 'Dados', aliases: ['postgresql', 'postgres'] },
  { canonical: 'MySQL', category: 'Dados', aliases: ['mysql'] },
  { canonical: 'MongoDB', category: 'Dados', aliases: ['mongodb', 'mongo'] },
  { canonical: 'Redis', category: 'Dados', aliases: ['redis'] },
  { canonical: 'Elasticsearch', category: 'Dados', aliases: ['elasticsearch', 'elastic search'] },
  { canonical: 'Kafka', category: 'Dados', aliases: ['kafka'] },
  { canonical: 'RabbitMQ', category: 'Dados', aliases: ['rabbitmq'] },
  { canonical: 'Apache Spark', category: 'Dados', aliases: ['apache spark', 'pyspark', 'spark'] },
  { canonical: 'Airflow', category: 'Dados', aliases: ['airflow'] },
  { canonical: 'dbt', category: 'Dados', aliases: ['dbt'] },
  { canonical: 'Snowflake', category: 'Dados', aliases: ['snowflake'] },
  { canonical: 'BigQuery', category: 'Dados', aliases: ['bigquery'] },
  { canonical: 'Pandas', category: 'Dados', aliases: ['pandas'] },
  { canonical: 'TensorFlow', category: 'IA', aliases: ['tensorflow'] },
  { canonical: 'PyTorch', category: 'IA', aliases: ['pytorch'] },
  { canonical: 'scikit-learn', category: 'IA', aliases: ['scikit-learn', 'sklearn'] },
  { canonical: 'Machine Learning', category: 'IA', aliases: ['machine learning', 'aprendizado de maquina'] },
  { canonical: 'LLM', category: 'IA', aliases: ['llm', 'llms', 'large language model', 'large language models'] },
  { canonical: 'Power BI', category: 'Dados', aliases: ['power bi', 'powerbi'] },
  // Cloud / DevOps
  { canonical: 'AWS', category: 'Cloud', aliases: ['aws', 'amazon web services'] },
  // Código de certificação é requisito próprio: sem evidência no perfil vira
  // gap (denominador do score), nunca claim. Com a cert no perfil, a
  // evidência (nome/código) suprime o gap.
  { canonical: 'SAA-C03', category: 'Certificações', aliases: ['saa-c03'] },
  { canonical: 'GCP', category: 'Cloud', aliases: ['gcp', 'google cloud'] },
  { canonical: 'Azure', category: 'Cloud', aliases: ['microsoft azure', 'azure'] },
  { canonical: 'OCI', category: 'Cloud', aliases: ['oci', 'oracle cloud'] },
  { canonical: 'Docker', category: 'DevOps', aliases: ['docker'] },
  { canonical: 'Kubernetes', category: 'DevOps', aliases: ['kubernetes', 'k8s'] },
  { canonical: 'Terraform', category: 'DevOps', aliases: ['terraform'] },
  { canonical: 'Ansible', category: 'DevOps', aliases: ['ansible'] },
  { canonical: 'ArgoCD', category: 'DevOps', aliases: ['argocd', 'argo cd'] },
  { canonical: 'GitHub Actions', category: 'DevOps', aliases: ['github actions'] },
  { canonical: 'GitLab CI', category: 'DevOps', aliases: ['gitlab ci', 'gitlab-ci', 'gitlab'] },
  { canonical: 'Jenkins', category: 'DevOps', aliases: ['jenkins'] },
  { canonical: 'Azure DevOps', category: 'DevOps', aliases: ['azure devops'] },
  { canonical: 'Helm', category: 'DevOps', aliases: ['helm'] },
  { canonical: 'Prometheus', category: 'DevOps', aliases: ['prometheus'] },
  { canonical: 'Grafana', category: 'DevOps', aliases: ['grafana'] },
  { canonical: 'Linux', category: 'DevOps', aliases: ['linux'] },
  { canonical: 'CI/CD', category: 'DevOps', aliases: ['ci/cd', 'cicd'] },
  { canonical: 'Git', category: 'Ferramentas', aliases: ['git'] },
  // QA / produto / outros
  { canonical: 'Selenium', category: 'QA', aliases: ['selenium'] },
  { canonical: 'Cypress', category: 'QA', aliases: ['cypress'] },
  { canonical: 'Playwright', category: 'QA', aliases: ['playwright'] },
  { canonical: 'Jest', category: 'QA', aliases: ['jest'] },
  { canonical: 'Pytest', category: 'QA', aliases: ['pytest'] },
  { canonical: 'Figma', category: 'Produto', aliases: ['figma'] },
  { canonical: 'Jira', category: 'Produto', aliases: ['jira'] },
  { canonical: 'Salesforce', category: 'Produto', aliases: ['salesforce'] },
  { canonical: 'SAP', category: 'Produto', aliases: ['sap'] }
];

const SKILL_WEIGHT: Record<SkillLevel, number> = { solid: 1, practical: 0.8, evolving: 0.5 };

function skillTerms(skill: Skill): string[] {
  return [skill.name, ...(skill.keywords || [])].filter(Boolean);
}

function skillMatchesText(skill: Skill, text: string): boolean {
  return skillTerms(skill).some((term) => termMatches(text, term));
}

/** Termos evidenciados no perfil: skills, stack de projetos, certificações. */
function profileEvidenceText(profile: Profile): string {
  const parts: string[] = [];
  for (const skill of profile.skills || []) parts.push(...skillTerms(skill));
  for (const proj of profile.personalProjects || []) parts.push(...(proj.techStack || []));
  for (const cert of profile.certificationItems || []) parts.push(cert.name, cert.code);
  parts.push(...(profile.certifications || []));
  return parts.filter(Boolean).join(' | ');
}

/** Regex de highlight tolerante a acentos sobre o texto original (escapado). */
function accentInsensitivePattern(term: string): string {
  const classes: Record<string, string> = {
    a: '[aáàâãä]', e: '[eéèêë]', i: '[iíìîï]', o: '[oóòôõö]', u: '[uúùûü]', c: '[cç]', n: '[nñ]'
  };
  return normalizeTerm(term)
    .split('')
    .map((ch) => classes[ch] ?? escapeRegex(ch))
    .join('');
}

export function analyzeAndHighlightJob(
  job: Pick<Job, 'title' | 'company' | 'location' | 'description'>,
  profile: Profile,
  weights: Record<string, number> = {}
): JobAnalysis {
  const jobText = `${job.title} ${job.location || ''} ${job.description}`;
  const lang = detectJobLanguage(`${job.title} ${job.description}`);
  const strings = STRINGS[lang];

  const matchedSkills = (profile.skills || []).filter((skill) => skillMatchesText(skill, jobText));
  const strongMatches = matchedSkills.filter((s) => s.level !== 'evolving').map((s) => s.name);
  const evolvingMatches = matchedSkills.filter((s) => s.level === 'evolving').map((s) => s.name);

  // Gaps: termos do léxico presentes na vaga e ausentes de qualquer evidência
  // do perfil. Termo sem skill não é match nem "transferível": é gap.
  const evidence = profileEvidenceText(profile);
  const normalizedJob = normalizeTerm(jobText);
  const missingWithPos: Array<{ canonical: string; pos: number }> = [];
  for (const entry of REQUIREMENT_LEXICON) {
    const presentAlias = entry.aliases.find((alias) => termMatches(jobText, alias));
    if (!presentAlias) continue;
    const evidenced = entry.aliases.some((alias) => termMatches(evidence, alias));
    if (evidenced) continue;
    missingWithPos.push({ canonical: entry.canonical, pos: normalizedJob.indexOf(normalizeTerm(presentAlias)) });
  }
  missingWithPos.sort((a, b) => a.pos - b.pos);
  const missingKeywords = missingWithPos.map((m) => m.canonical);

  // Score honesto: cobertura ponderada dos requisitos detectados.
  // Sem base fixa, sem bônus de remoto; teto 95; zero match = 0.
  const matchedWeight = matchedSkills.reduce((sum, s) => sum + SKILL_WEIGHT[s.level], 0);
  const requirementWeight = matchedSkills.length + missingKeywords.length;
  const matchScore =
    requirementWeight === 0 ? 0 : Math.min(95, Math.round((100 * matchedWeight) / requirementWeight));

  // Preferências (modelo de trabalho, pesos aprendidos) fora do matchScore.
  const preferenceAlerts: string[] = [];
  let preferenceAdjustment = 0;
  if (/h[íi]brido|presencial|on-site|onsite|hybrid/i.test(jobText)) {
    preferenceAdjustment -= 15;
    preferenceAlerts.push(strings.hybridAlert);
  }
  for (const [term, w] of Object.entries(weights)) {
    if (term.startsWith('company:')) {
      const compToken = term.slice('company:'.length);
      if (compToken && normalizeTerm(job.company).includes(normalizeTerm(compToken)) && w < 0) {
        preferenceAdjustment += Math.max(-15, w);
        preferenceAlerts.push(strings.companyAlert(job.company));
      }
    } else if (termMatches(jobText, term)) {
      preferenceAdjustment += Math.max(-15, Math.min(15, w));
      if (w < 0) preferenceAlerts.push(strings.learnedFilterAlert(term));
    }
  }
  preferenceAdjustment = Math.max(-15, Math.min(15, preferenceAdjustment));

  // Highlight somente de skills reais do perfil (forte vence em evolução).
  const keywordMap = new Map<string, { cls: 'match-strong' | 'match-evolving'; label: string }>();
  for (const skill of profile.skills || []) {
    const cls = skill.level === 'evolving' ? 'match-evolving' : 'match-strong';
    for (const term of skillTerms(skill)) {
      const key = normalizeTerm(term);
      if (key.length < 2) continue;
      const existing = keywordMap.get(key);
      if (!existing || (existing.cls === 'match-evolving' && cls === 'match-strong')) {
        keywordMap.set(key, { cls, label: skill.name });
      }
    }
  }

  let highlightedHtml = escapeHtml(job.description);
  const placeholders: { token: string; html: string }[] = [];
  let tokenIdx = 0;
  const sortedKeywords = Array.from(keywordMap.entries()).sort((a, b) => b[0].length - a[0].length);
  for (const [kw, item] of sortedKeywords) {
    const rx = new RegExp(
      `(^|[^a-zA-Z0-9_&à-ÿÀ-Ÿ])(${accentInsensitivePattern(kw)})(?=[^a-zA-Z0-9_à-ÿÀ-Ÿ]|$)`,
      'gi'
    );
    highlightedHtml = highlightedHtml.replace(rx, (_full, prefix: string, matchedText: string) => {
      const token = `__CAMALEAO_MARK_${tokenIdx++}__`;
      const badgeTitle = item.cls === 'match-strong' ? strings.highlightStrong(item.label) : strings.highlightEvolving(item.label);
      placeholders.push({
        token,
        html: `<mark class="${item.cls}" title="${escapeHtml(badgeTitle)}">${matchedText}</mark>`
      });
      return `${prefix}${token}`;
    });
  }
  for (const p of placeholders) {
    highlightedHtml = highlightedHtml.replace(p.token, p.html);
  }
  highlightedHtml = highlightedHtml.replace(/\n/g, '<br/>');

  return {
    matchScore,
    scoreBreakdown: {
      matchedWeight: Math.round(matchedWeight * 100) / 100,
      requirementWeight,
      preferenceAdjustment,
      basis: requirementWeight === 0 ? 'insufficient-data' : 'requirements'
    },
    highlightedHtml,
    strongMatches,
    evolvingMatches,
    missingKeywords,
    preferenceAlerts
  };
}

/**
 * @deprecated Dicionário de frases mantido só por compatibilidade com o
 * servidor (que ainda sintetiza o campo do outro idioma ao salvar).
 * A geração de CV/Gupy/recruiter e a importação NÃO usam mais esta função:
 * campo sem tradução é exibido no original, com aviso (pickLocalized).
 * Follow-up: servidor parar de sintetizar o outro idioma ao salvar.
 */
export function translateCvText(text: string, targetLang: Language): string {
  const raw = (text || '').trim();
  if (!raw) return '';

  const ptToEnPairs: Array<[RegExp, string]> = [
    [/\bForte experi[êe]ncia na cria[çc][ãa]o e otimiza[çc][ãa]o de imagens\b/gi, 'Strong hands-on experience building and optimizing images'],
    [/\bExperi[êe]ncia pr[áa]tica com\b/gi, 'Hands-on experience with'],
    [/\bViv[êe]ncia pr[áa]tica com\b/gi, 'Hands-on experience with'],
    [/\bForte experi[êe]ncia com\b/gi, 'Strong experience with'],
    [/\bAtua[çc][ãa]o com\b/gi, 'Working with'],
    [/\bAutoma[çc][ãa]o de esteiras CI\/CD\b/gi, 'CI/CD pipeline automation'],
    [/\bAutoma[çc][ãa]o de pipelines CI\/CD\b/gi, 'CI/CD pipeline automation'],
    [/\bConstru[çc][ãa]o e manuten[çc][ãa]o de pipelines\b/gi, 'Building and maintaining pipelines'],
    [/\bEscrita e manuten[çc][ãa]o de manifestos YAML\b/gi, 'Authoring and maintaining YAML manifests'],
    [/\bProvisionamento de cluster\b/gi, 'Cluster provisioning'],
    [/\bProvisionamento declarativo de recursos em nuvem\b/gi, 'Declarative cloud resource provisioning'],
    [/\bProvisionamento de infraestrutura\b/gi, 'Infrastructure provisioning'],
    [/\bInfraestrutura como C[óo]digo\b/gi, 'Infrastructure as Code'],
    [/\bEntrega cont[íi]nua\b/gi, 'Continuous delivery'],
    [/\bIntegra[çc][ãa]o cont[íi]nua\b/gi, 'Continuous integration'],
    [/\bContaineriza[çc][ãa]o de aplica[çc][õo]es\b/gi, 'Application containerization'],
    [/\bambientes em nuvem\b/gi, 'cloud environments'],
    [/\bambientes containerizados\b/gi, 'containerized environments'],
    [/\bpadroniza[çc][ãa]o de ambientes\b/gi, 'environment standardization'],
    [/\bmonitoramento e observabilidade\b/gi, 'monitoring and observability'],
    [/\bgerenciada pelo\b/gi, 'managed by'],
    [/\butilizando\b/gi, 'using'],
    [/\bintegrado ao?\b/gi, 'integrated with'],
    [/\bintegrados a\b/gi, 'integrated with'],
    [/\bpara aplica[çc][õo]es\b/gi, 'for applications'],
    [/\bconfigura[çc][ãa]o declarativa de\b/gi, 'declarative configuration of'],
    [/\bconfigura[çc][ãa]o de\b/gi, 'configuring'],
    [/\badministra[çc][ãa]o de\b/gi, 'administration of'],
    [/\bdesenvolvimento de scripts de automa[çc][ãa]o\b/gi, 'developing automation scripts'],
    [/\bgerenciamento de\b/gi, 'managing'],
    [/\bimplanta[çc][ãa]o de\b/gi, 'deploying'],
    [/\botimiza[çc][ãa]o de custos\b/gi, 'cost optimization'],
    [/\balta disponibilidade\b/gi, 'high availability'],
    [/\bseguran[çc]a em nuvem\b/gi, 'cloud security'],
    [/\bservidores Linux\b/gi, 'Linux servers'],
    [/\bcom foco em\b/gi, 'focused on'],
    [/\be opera[çc][ãa]o de\b/gi, 'and operating'],
    [/\bem produ[çc][ãa]o\b/gi, 'in production'],
    [/\bAtual\b/g, 'Present']
  ];

  const enToPtPairs: Array<[RegExp, string]> = [
    [/\bStrong hands-on experience building and optimizing images\b/gi, 'Forte experiência na criação e otimização de imagens'],
    [/\bHands-on experience with\b/gi, 'Vivência prática com'],
    [/\bStrong experience with\b/gi, 'Forte experiência com'],
    [/\bWorking with\b/gi, 'Atuação com'],
    [/\bCI\/CD pipeline automation\b/gi, 'Automação de pipelines CI/CD'],
    [/\bBuilding and maintaining pipelines\b/gi, 'Construção e manutenção de pipelines'],
    [/\bAuthoring and maintaining YAML manifests\b/gi, 'Escrita e manutenção de manifestos YAML'],
    [/\bCluster provisioning\b/gi, 'Provisionamento de cluster'],
    [/\bDeclarative cloud resource provisioning\b/gi, 'Provisionamento declarativo de recursos em nuvem'],
    [/\bInfrastructure provisioning\b/gi, 'Provisionamento de infraestrutura'],
    [/\bInfrastructure as Code\b/gi, 'Infraestrutura como Código'],
    [/\bContinuous delivery\b/gi, 'Entrega contínua'],
    [/\bContinuous integration\b/gi, 'Integração contínua'],
    [/\bApplication containerization\b/gi, 'Containerização de aplicações'],
    [/\bcloud environments\b/gi, 'ambientes em nuvem'],
    [/\bcontainerized environments\b/gi, 'ambientes containerizados'],
    [/\benvironment standardization\b/gi, 'padronização de ambientes'],
    [/\bmonitoring and observability\b/gi, 'monitoramento e observabilidade'],
    [/\bmanaged by\b/gi, 'gerenciado por'],
    [/\busing\b/gi, 'utilizando'],
    [/\bintegrated with\b/gi, 'integrado a'],
    [/\bfor applications\b/gi, 'para aplicações'],
    [/\bdeclarative configuration of\b/gi, 'configuração declarativa de'],
    [/\bconfiguring\b/gi, 'configuração de'],
    [/\badministration of\b/gi, 'administração de'],
    [/\bdeveloping automation scripts\b/gi, 'desenvolvimento de scripts de automação'],
    [/\bmanaging\b/gi, 'gerenciamento de'],
    [/\bdeploying\b/gi, 'implantação de'],
    [/\bcost optimization\b/gi, 'otimização de custos'],
    [/\bhigh availability\b/gi, 'alta disponibilidade'],
    [/\bcloud security\b/gi, 'segurança em nuvem'],
    [/\bLinux servers\b/gi, 'servidores Linux'],
    [/\bfocused on\b/gi, 'com foco em'],
    [/\band operating\b/gi, 'e operação de'],
    [/\bin production\b/gi, 'em produção'],
    [/\bPresent\b/g, 'Atual']
  ];

  let out = raw;
  const pairs = targetLang === 'en' ? ptToEnPairs : enToPtPairs;
  for (const [rx, replacement] of pairs) {
    out = out.replace(rx, replacement);
  }
  return out;
}

interface RewrittenExperience {
  text: string;
  untranslated: boolean;
}

/**
 * Alinhamento só com evidência naquela experiência: a skill precisa ser
 * citada (nome ou keyword inteira) no cargo/descrição dela. Sem evidência,
 * devolve só a descrição localizada, sem sufixo — nada de fallback.
 */
function rewriteExperienceInternal(
  exp: ExperienceItem,
  job: Pick<Job, 'title' | 'company' | 'description'>,
  alignedCandidates: Array<{ label: string; terms: string[] }>,
  targetLang: Language
): RewrittenExperience {
  const base = pickLocalized(exp.descriptionPt, exp.descriptionEn, targetLang);
  if (!base.text) return { text: '', untranslated: base.untranslated };
  const expText = `${exp.role} ${exp.descriptionPt} ${exp.descriptionEn}`;
  const aligned = alignedCandidates
    .filter((candidate) => candidate.terms.some((term) => termMatches(expText, term)))
    .map((candidate) => candidate.label)
    .slice(0, 3);
  const cleanBase = base.text.replace(/\.+\s*$/, '');
  if (aligned.length === 0) return { text: `${cleanBase}.`, untranslated: base.untranslated };
  return {
    text: `${cleanBase}${STRINGS[targetLang].experienceAlignment(job.company, aligned.join(', '))}`,
    untranslated: base.untranslated
  };
}

export function rewriteExperienceSummaryForJob(
  exp: ExperienceItem,
  job: Pick<Job, 'title' | 'company' | 'description'>,
  matchedKeywords: string[],
  targetLang: Language
): string {
  return rewriteExperienceInternal(
    exp,
    job,
    matchedKeywords.map((kw) => ({ label: kw, terms: [kw] })),
    targetLang
  ).text;
}

export function generateHonestTailoredCv(
  job: Pick<Job, 'title' | 'company' | 'description'>,
  profile: Profile,
  lang?: Language
): TailoredCv {
  const targetLang: Language = lang ?? detectJobLanguage(`${job.title} ${job.description}`);
  const strings = STRINGS[targetLang];
  const analysis = analyzeAndHighlightJob(
    { title: job.title, company: job.company, location: '', description: job.description },
    profile
  );
  const jobText = `${job.title} ${job.description}`;
  let untranslatedCount = 0;
  const track = (localized: LocalizedText): string => {
    if (localized.untranslated) untranslatedCount++;
    return localized.text;
  };

  const title = track(pickLocalized(profile.titlePt, profile.titleEn, targetLang));
  const baseSummary = track(pickLocalized(profile.baseSummaryPt, profile.baseSummaryEn, targetLang));
  const location = pickLocalized(profile.locationPt, profile.locationEn, targetLang).text;
  const certifications = formatCertifications(profile);
  const languages = localizeLanguages(profile.languages || [], targetLang);

  // Skills: casadas primeiro (nível desc), depois as demais (nível desc).
  const levelRank: Record<SkillLevel, number> = { solid: 3, practical: 2, evolving: 1 };
  const scoredSkills = (profile.skills || []).map((skill, index) => ({
    skill,
    index,
    matched: skillMatchesText(skill, jobText)
  }));
  scoredSkills.sort(
    (a, b) =>
      Number(b.matched) - Number(a.matched) ||
      levelRank[b.skill.level] - levelRank[a.skill.level] ||
      a.index - b.index
  );
  const matchedSkillObjects = scoredSkills.filter((s) => s.matched).map((s) => s.skill);
  const matchedSkills = matchedSkillObjects.map((s) => s.name);

  const orderedSkills = scoredSkills.map(({ skill, matched }) => ({
    name: skill.name,
    category: skill.category,
    level: skill.level,
    framing: track(pickLocalized(skill.honestFramingPt, skill.honestFramingEn, targetLang)),
    matched
  }));

  const highlights = orderedSkills
    .filter((s) => s.matched)
    .slice(0, 5)
    .map((s) => (s.framing ? `${s.name}: ${s.framing}` : s.name));

  // Resumo = baseSummary localizado (+ 1 frase de aderência se houver match).
  // Sem baseSummary, compõe só de fatos: título + aderência. Sem fallback de stack.
  const adherenceSentence = matchedSkills.length
    ? strings.adherence(job.title, job.company, matchedSkills.slice(0, 5).join(', '))
    : '';
  const summaryParts: string[] = [];
  if (baseSummary) summaryParts.push(baseSummary);
  else if (title) summaryParts.push(title.endsWith('.') ? title : `${title}.`);
  if (adherenceSentence) summaryParts.push(adherenceSentence);
  const summary = summaryParts.join(' ');

  // Experiências separadas das skills.
  const alignedCandidates = matchedSkillObjects.map((skill) => ({ label: skill.name, terms: skillTerms(skill) }));
  const experienceEntries = (profile.experiences || []).map((exp) => {
    const period = localizePeriod(exp.period || '', targetLang);
    const header = [exp.role, exp.company, period ? `(${period})` : ''].filter(Boolean).join(' — ');
    const rewritten = rewriteExperienceInternal(exp, job, alignedCandidates, targetLang);
    if (rewritten.untranslated) untranslatedCount++;
    return { header, description: rewritten.text };
  });
  const experienceBullets = experienceEntries.map((entry) =>
    entry.header && entry.description
      ? `${entry.header}: ${entry.description}`
      : entry.header || entry.description
  );

  // Projetos: todos, relevantes primeiro, URL preservada, descrição localizada.
  const projects: TailoredProject[] = (profile.personalProjects || []).map((proj) => {
    const relevant =
      (proj.techStack || []).some((tech) => termMatches(jobText, tech)) ||
      matchedSkillObjects.some((skill) =>
        skillTerms(skill).some((term) =>
          termMatches(`${proj.name} ${proj.descriptionPt} ${proj.descriptionEn}`, term)
        )
      );
    const description = track(pickLocalized(proj.descriptionPt, proj.descriptionEn, targetLang));
    return {
      ...proj,
      descriptionPt: targetLang === 'pt-BR' ? description : proj.descriptionPt,
      descriptionEn: targetLang === 'en' ? description : proj.descriptionEn,
      relevant
    };
  });
  projects.sort((a, b) => Number(b.relevant) - Number(a.relevant));
  const relevantProjects: PersonalProject[] = projects
    .filter((p) => p.relevant)
    .map(({ relevant: _relevant, ...proj }) => proj);

  // Gupy: estrutura única, fatos só do perfil.
  const gupyParts: string[] = [strings.gupyGreeting(job.company, job.title)];
  const presentationParts: string[] = [];
  if (title) presentationParts.push(title.endsWith('.') ? title : `${title}.`);
  if (baseSummary) presentationParts.push(baseSummary);
  else if (adherenceSentence) presentationParts.push(adherenceSentence);
  if (presentationParts.length) gupyParts.push(presentationParts.join(' '));

  const evidenceLines = orderedSkills
    .filter((s) => s.matched)
    .slice(0, 3)
    .map((s) => (s.framing ? `- ${s.name}: ${s.framing}` : `- ${s.name}`));
  if (evidenceLines.length) {
    gupyParts.push([strings.gupyEvidenceIntro, ...evidenceLines].join('\n'));
  }
  if (certifications.length) {
    gupyParts.push(strings.certificationsLine(certifications.join('; ')));
  }
  const firstRelevantProject = projects.find((p) => p.relevant);
  if (firstRelevantProject) {
    const projDesc =
      targetLang === 'en' ? firstRelevantProject.descriptionEn : firstRelevantProject.descriptionPt;
    gupyParts.push(
      strings.relevantProjectLine(
        firstRelevantProject.name,
        (firstRelevantProject.techStack || []).join(', '),
        projDesc
      )
    );
  }
  const closingFacts: string[] = [];
  if (languages.length) {
    closingFacts.push(
      strings.languagesLine(
        languages.map((l) => (l.proficiency ? `${l.language} (${l.proficiency})` : l.language)).join(', ')
      )
    );
  }
  if (location) closingFacts.push(strings.locationLine(location));
  closingFacts.push(strings.gupyClosing(job.company));
  gupyParts.push(closingFacts.join(' '));

  const honestAdjustmentsMade: string[] = [];
  if (matchedSkills.length) honestAdjustmentsMade.push(strings.adjustmentMatched(matchedSkills.join(', ')));
  else honestAdjustmentsMade.push(strings.adjustmentNoMatch);
  if (analysis.missingKeywords.length) {
    honestAdjustmentsMade.push(strings.adjustmentMissing(analysis.missingKeywords.join(', ')));
  }
  if (experienceEntries.length) {
    honestAdjustmentsMade.push(strings.adjustmentExperiences(experienceEntries.length));
  }
  if (projects.length) {
    honestAdjustmentsMade.push(strings.adjustmentProjects(projects.length, relevantProjects.length));
  }
  if (untranslatedCount > 0) {
    honestAdjustmentsMade.push(strings.adjustmentUntranslated(untranslatedCount));
  }

  return {
    language: targetLang,
    targetRoleTitle: title ? `${job.title} — ${title}` : job.title,
    summary,
    certifications,
    educations: profile.educations || [],
    projects,
    relevantProjects,
    languages,
    highlights,
    experienceEntries,
    experienceBullets,
    orderedSkills,
    matchedSkills,
    missingKeywords: analysis.missingKeywords,
    honestAdjustmentsMade,
    gupyKit: {
      apresenteseText: gupyParts.join('\n\n'),
      profileSummaryToUpdate: summary,
      experienceBlocksToUpdate: experienceEntries.map((e) => e.description).filter(Boolean),
      skillsTagsToAdd: [...matchedSkills]
    }
  };
}

function truncateText(str: string, maxLen: number): string {
  const clean = str.trim();
  if (clean.length <= maxLen) return clean;
  return clean.slice(0, Math.max(1, maxLen - 1)).trimEnd() + '…';
}

export function generateRecruiterMessages(
  job: Pick<Job, 'title' | 'company' | 'recruiterName'>,
  profile: Profile,
  strongMatches: string[],
  lang?: Language
): RecruiterMessages {
  const targetLang: Language = lang ?? detectJobLanguage(job.title);
  const strings = STRINGS[targetLang];
  const firstName = (job.recruiterName || '').trim().split(/\s+/)[0] || '';
  const title = pickLocalized(profile.titlePt, profile.titleEn, targetLang).text;
  const baseSummary = pickLocalized(profile.baseSummaryPt, profile.baseSummaryEn, targetLang).text;
  const certifications = formatCertifications(profile);
  const languages = localizeLanguages(profile.languages || [], targetLang);
  const stack = strongMatches.slice(0, 3);

  const searchQuery = encodeURIComponent(`Tech Recruiter ${job.company}`);
  const linkedinSearchUrl = `https://www.linkedin.com/search/results/people/?keywords=${searchQuery}`;

  // Convite ≤200 caracteres, encurtando título/stack/vaga/empresa conforme preciso.
  let inviteNote = '';
  for (const [roleLen, companyLen, titleLen, stackLen] of [
    [40, 30, 60, 60],
    [32, 24, 44, 44],
    [26, 20, 32, 32],
    [20, 16, 24, 24],
    [14, 12, 0, 16]
  ] as const) {
    const stackText = stackLen ? truncateText(stack.join(', '), stackLen) : '';
    const titleText = titleLen ? truncateText(title, titleLen) : '';
    const presentation = titleText
      ? strings.recruiterWorksAs(titleText, stackText)
      : stackText
        ? strings.recruiterWorksWith(stackText)
        : '';
    inviteNote = strings.recruiterInvite(
      strings.recruiterGreeting(truncateText(firstName, 14)),
      truncateText(job.title, roleLen),
      truncateText(job.company, companyLen),
      presentation
    );
    if (inviteNote.length <= 200) break;
  }
  if (inviteNote.length > 200) {
    inviteNote = inviteNote.slice(0, 199).trimEnd() + '…';
  }

  const dmParts: string[] = [strings.dmThanks(firstName), strings.dmApplied(job.title, job.company)];
  const presentationParts: string[] = [];
  if (title) presentationParts.push(title.endsWith('.') ? title : `${title}.`);
  if (baseSummary) presentationParts.push(baseSummary);
  else if (stack.length) presentationParts.push(strings.recruiterWorksWith(stack.join(', ')));
  if (presentationParts.length) dmParts.push(presentationParts.join(' '));
  if (certifications.length) dmParts.push(strings.certificationsLine(certifications.join('; ')));
  if (languages.length) {
    dmParts.push(
      strings.languagesLine(
        languages.map((l) => (l.proficiency ? `${l.language} (${l.proficiency})` : l.language)).join(', ')
      )
    );
  }
  dmParts.push(strings.dmClosing);
  const postAcceptDm = dmParts.join('\n\n');

  const contactLine = [profile.email, profile.linkedin].filter(Boolean).join(' | ');
  const emailBody = [postAcceptDm, `${strings.signOff}\n${profile.name}${contactLine ? `\n${contactLine}` : ''}`].join('\n\n');

  return {
    language: targetLang,
    inviteNote,
    inviteCharCount: inviteNote.length,
    postAcceptDm,
    emailSubject: strings.emailSubject(job.title, profile.name, stack.join(' | ')),
    emailBody,
    linkedinSearchUrl
  };
}
function decodePdfLiteralString(s: string): string {
  return s
    .replace(/\\(\d{3})/g, (_m, oct: string) => String.fromCharCode(parseInt(oct, 8)))
    .replace(/\\n/g, '\n')
    .replace(/\\r/g, '\r')
    .replace(/\\t/g, ' ')
    .replace(/\\\(/g, '(')
    .replace(/\\\)/g, ')')
    .replace(/\\\\/g, '\\');
}

export function extractTextFromPdfBuffer(pdfBuffer: Buffer): string {
  const raw = pdfBuffer.toString('latin1');
  if (!raw.startsWith('%PDF')) {
    return pdfBuffer.toString('utf8');
  }

  const chunks: string[] = [];
  const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;

  while ((match = streamRegex.exec(raw)) !== null) {
    const streamBody = Buffer.from(match[1], 'latin1');
    let decodedStream = match[1];
    try {
      decodedStream = zlib.inflateSync(streamBody).toString('latin1');
    } catch {
      try {
        decodedStream = zlib.inflateRawSync(streamBody).toString('latin1');
      } catch {
        // Uncompressed stream
      }
    }

    // Extract text from (literal) Tj and [(literal) -10 (literal)] TJ operators
    const textOps = decodedStream.match(/\((?:\\.|[^\\()])*\)\s*Tj|\[(?:\s*\((?:\\.|[^\\()])*\)|\s*-?\d+(?:\.\d+)?\s*)+\]\s*TJ/g);
    if (textOps) {
      const lineParts: string[] = [];
      for (const op of textOps) {
        const literals = op.match(/\((?:\\.|[^\\()])*\)/g) || [];
        const lineText = literals.map((lit) => decodePdfLiteralString(lit.slice(1, -1))).join('');
        if (lineText.trim()) lineParts.push(lineText);
      }
      if (lineParts.length) chunks.push(lineParts.join('\n'));
    }
  }

  return chunks.join('\n').trim() || raw.replace(/[^\x20-\x7E\xA0-\xFF\n]/g, ' ');
}

export function formatPhoneMask(rawPhone: string): string {
  const digits = rawPhone.replace(/\D/g, '');
  if (!digits) return '';
  let normalized = digits;
  if (normalized.length === 10 || normalized.length === 11) {
    normalized = '55' + normalized;
  }
  if (normalized.length >= 12 && normalized.startsWith('55')) {
    const ddd = normalized.slice(2, 4);
    const rest = normalized.slice(4, 13);
    if (rest.length === 9) {
      return `+55 (${ddd}) ${rest.slice(0, 5)}-${rest.slice(5)}`;
    }
    if (rest.length === 8) {
      return `+55 (${ddd}) ${rest.slice(0, 4)}-${rest.slice(4)}`;
    }
  }
  return rawPhone.trim();
}

export interface CvImportDatabase {
  updateProfileInfo: (info: Record<string, unknown>) => Profile;
  addCertification: (cert: { name: string; code?: string; issuer?: string; year?: string }) => Profile;
  addEducation: (edu: { course: string; institution: string; degree: string; status?: string; year?: string }) => Profile;
  clearPlaceholderEducations?: () => void;
  clearPlaceholderExperiences?: () => void;
  clearPlaceholderProjects?: () => void;
  clearPlaceholderSkills?: () => void;
  clearPlaceholderCertifications?: () => void;
  clearPlaceholderLanguages?: () => void;
  clearPlaceholderProfileInfo?: () => void;
  addPersonalProject: (proj: { name: string; techStack: string[]; descriptionPt: string; descriptionEn?: string; url?: string }) => Profile;
  addLanguage?: (item: { language: string; proficiency: string }) => Profile;
  addExperience?: (exp: { role: string; company: string; period?: string; descriptionPt: string; descriptionEn?: string }) => Profile;
  upsertSkill: (skill: { name: string; category: string; level: SkillLevel; keywords: string[]; honestFramingPt: string; honestFramingEn: string }) => Profile;
  getProfile: () => Profile;
}

/**
 * Importação de CV: limpa placeholders do seed (skills, certificações,
 * idiomas, título/resumo inclusive) antes de extrair, para o perfil importado
 * nunca herdar dados do autor/demo. Campos textuais são gravados só no idioma
 * de origem do CV; o outro idioma fica vazio (sem tradução por dicionário).
 */
export function extractProfileFromCvText(rawText: string, db: CvImportDatabase): Profile {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const cvLang = detectJobLanguage(rawText);

  const curProfile = db.getProfile();
  const infoPatch: Record<string, string> = {};

  const ignoredHeaderRx = /^(curr[íi]culo|curriculum vitae|cv|resumo|summary|perfil|contato|contact|dados pessoais)$/i;
  const isContactLine = (line: string): boolean =>
    line.includes('@') ||
    /https?:\/\/|linkedin\.com|github\.com/i.test(line) ||
    /^\+?\d[\d\s()-]{7,}$/.test(line) ||
    /^(e-?mail|telefone|celular|phone|whatsapp|linkedin|github)\s*:/i.test(line);

  let nameLineIndex = -1;
  for (let i = 0; i < Math.min(lines.length, 6); i++) {
    const clean = lines[i].replace(/^#+\s*/, '').replace(/^(nome|name)\s*:\s*/i, '').trim();
    if (clean.length >= 4 && clean.length <= 60 && !ignoredHeaderRx.test(clean) && !isContactLine(clean)) {
      infoPatch.name = clean;
      nameLineIndex = i;
      break;
    }
  }
  if (!infoPatch.name && /Seu Nome/i.test(curProfile.name || '')) {
    infoPatch.name = '';
  }

  // Título: linha logo abaixo do nome (ou "Cargo:/Title:" explícito).
  const explicitTitle = lines
    .map((l) => l.match(/^(cargo|t[íi]tulo|title|headline)\s*:\s*(.+)$/i)?.[2]?.trim())
    .find(Boolean);
  let extractedTitle = explicitTitle || '';
  if (!extractedTitle && nameLineIndex >= 0) {
    for (let i = nameLineIndex + 1; i < Math.min(lines.length, nameLineIndex + 4); i++) {
      const candidate = lines[i].replace(/^#+\s*/, '').trim();
      if (isContactLine(candidate) || ignoredHeaderRx.test(candidate)) continue;
      if (/^(resumo|summary|forma[çc][ãa]o|education|experi[êe]ncia|experience|habilidades|skills|certifica|projetos|projects|idiomas|languages)\b/i.test(candidate)) break;
      if (candidate.length >= 3 && candidate.length <= 90 && !candidate.includes(':')) {
        extractedTitle = candidate;
      }
      break;
    }
  }
  if (extractedTitle) {
    if (cvLang === 'en') infoPatch.titleEn = extractedTitle;
    else infoPatch.titlePt = extractedTitle;
  }

  const emailMatch = rawText.match(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/);
  if (emailMatch && !/seu\.email@exemplo\.com/i.test(emailMatch[0])) {
    infoPatch.email = emailMatch[0].toLowerCase();
  } else if (/seu\.email@exemplo\.com/i.test(curProfile.email || '')) {
    infoPatch.email = '';
  }

  const phoneMatch = rawText.match(/(?:(?:\+|00)?55[\s-]?)?\(?\d{2}\)?[\s-]?\d{4,5}[\s-]?\d{4}/);
  if (phoneMatch && !/99999-9999/.test(phoneMatch[0])) {
    infoPatch.phone = formatPhoneMask(phoneMatch[0]);
  } else if (/99999-9999/.test(curProfile.phone || '')) {
    infoPatch.phone = '';
  }

  const linkedinMatch = rawText.match(/(?:https?:\/\/)?(?:www\.|[a-z]{2}\.)?linkedin\.com\/in\/[a-zA-Z0-9_-]+/i);
  if (linkedinMatch && !/seu-perfil/i.test(linkedinMatch[0])) {
    infoPatch.linkedin = linkedinMatch[0].startsWith('http') ? linkedinMatch[0] : `https://${linkedinMatch[0]}`;
  } else if (/seu-perfil/i.test(curProfile.linkedin || '')) {
    infoPatch.linkedin = '';
  }

  const githubMatch = rawText.match(/(?:https?:\/\/)?(?:www\.)?github\.com\/[a-zA-Z0-9_-]+/i);
  if (githubMatch && !/seu-usuario/i.test(githubMatch[0])) {
    infoPatch.github = githubMatch[0].startsWith('http') ? githubMatch[0] : `https://${githubMatch[0]}`;
  } else if (/seu-usuario/i.test(curProfile.github || '')) {
    infoPatch.github = '';
  }

  // Limpa TODOS os placeholders do seed antes de importar: importar um CV de
  // backend num banco novo/demo não pode manter skills/certificação/idiomas/
  // título/resumo semeados fundidos ao perfil real.
  db.clearPlaceholderProjects?.();
  db.clearPlaceholderEducations?.();
  db.clearPlaceholderExperiences?.();
  db.clearPlaceholderSkills?.();
  db.clearPlaceholderCertifications?.();
  db.clearPlaceholderLanguages?.();
  db.clearPlaceholderProfileInfo?.();

  // Section-aware parsing
  type SectionType = 'header' | 'summary' | 'education' | 'certifications' | 'skills' | 'projects' | 'experience' | 'languages';
  let currentSection: SectionType = 'header';
  const sections: Record<SectionType, string[]> = {
    header: [],
    summary: [],
    education: [],
    certifications: [],
    skills: [],
    projects: [],
    experience: [],
    languages: []
  };

  for (const line of lines) {
    const headerCheck = line.replace(/^#+\s*/, '').replace(/:$/, '').trim();
    if (/^(resumo( profissional)?|professional summary|summary|sobre mim|perfil profissional|objetivo)$/i.test(headerCheck)) {
      currentSection = 'summary';
      continue;
    }
    if (/^(forma[çc][ãa]o( acad[êe]mica)?|educa[çc][ãa]o|escolaridade|gradua[çc][ãa]o|academic|education|cursos complementares)$/i.test(headerCheck)) {
      currentSection = 'education';
      continue;
    }
    if (/^(certifica[çc][õo]es|certifications|cursos e certifica[çc][õo]es|credentials)$/i.test(headerCheck)) {
      currentSection = 'certifications';
      continue;
    }
    if (/^(habilidades( t[ée]cnicas)?|compet[êe]ncias|skills|technical skills|tecnologias|stack|ferramentas)$/i.test(headerCheck)) {
      currentSection = 'skills';
      continue;
    }
    if (/^(projetos( pessoais)?|personal projects|projects|portf[óo]lio|homelab)$/i.test(headerCheck)) {
      currentSection = 'projects';
      continue;
    }
    if (/^(experi[êe]ncia( profissional)?|experi[êe]ncias( profissionais)?|work experience|experience|hist[óo]rico profissional|atua[çc][ãa]o profissional)$/i.test(headerCheck)) {
      currentSection = 'experience';
      continue;
    }
    if (/^(idiomas|l[íi]nguas|languages)$/i.test(headerCheck)) {
      currentSection = 'languages';
      continue;
    }

    sections[currentSection].push(line);
  }

  if (sections.summary.length > 0) {
    const joinedSummary = sections.summary.join(' ').trim();
    if (joinedSummary.length >= 25) {
      if (cvLang === 'en') infoPatch.baseSummaryEn = joinedSummary;
      else infoPatch.baseSummaryPt = joinedSummary;
    }
  }

  if (Object.keys(infoPatch).length > 0) {
    db.updateProfileInfo(infoPatch);
  }

  // --- Skills: parse genérico da seção + termos do léxico citados no CV.
  // Nível conservador 'evolving' e framing vazio: o usuário ajusta depois.
  // Nada de presumir 'practical' nem inventar framing de catálogo.
  const extractedSkillNames = new Map<string, string>(); // normalizado -> nome
  const addExtractedSkill = (rawName: string) => {
    const name = rawName.replace(/\s*\([^)]*\)\s*$/, '').replace(/^[-•*]\s*/, '').replace(/\.$/, '').trim();
    if (!name || name.length > 40 || name.split(/\s+/).length > 4) return;
    if (name.includes('@') || /^\d+$/.test(name)) return;
    const key = normalizeTerm(name);
    if (extractedSkillNames.has(key)) return;
    extractedSkillNames.set(key, name);
    const lexiconEntry = REQUIREMENT_LEXICON.find(
      (entry) =>
        normalizeTerm(entry.canonical) === key ||
        entry.aliases.some((alias) => normalizeTerm(alias) === key)
    );
    const keywords = Array.from(
      new Set([key, ...(lexiconEntry ? lexiconEntry.aliases.map((a) => normalizeTerm(a)) : [])])
    );
    db.upsertSkill({
      name: lexiconEntry && normalizeTerm(lexiconEntry.canonical) !== key && name.length <= 3 ? lexiconEntry.canonical : name,
      category: lexiconEntry?.category ?? 'Geral',
      level: 'evolving',
      keywords,
      honestFramingPt: '',
      honestFramingEn: ''
    });
  };

  const skillLines = [
    ...sections.skills,
    ...lines
      .map((l) => l.match(/^(habilidades( t[ée]cnicas)?|compet[êe]ncias|skills|technical skills|tecnologias|stack|ferramentas)\s*:\s*(.+)$/i)?.[3])
      .filter((v): v is string => Boolean(v))
  ];
  for (const line of skillLines) {
    for (const item of line.split(/[,|•;]/)) {
      addExtractedSkill(item);
    }
  }
  // Termos do léxico citados em qualquer parte do CV (experiência, projeto,
  // resumo) são evidência de uso; entram como 'evolving' sem framing.
  for (const entry of REQUIREMENT_LEXICON) {
    if (entry.aliases.some((alias) => termMatches(rawText, alias))) {
      addExtractedSkill(entry.canonical);
    }
  }

  // Extract Educations (from education section + inline degree lines)
  const eduLines = [
    ...sections.education,
    ...lines.filter((l) =>
      /\b(bacharelado|tecn[óo]logo|licenciatura|gradua[çc][ãa]o|p[óo]s-gradua[çc][ãa]o|mba|mestrado|engenharia|ci[êe]ncia da computa[çc][ãa]o|sistemas de informa[çc][ãa]o|an[áa]lise e desenvolvimento|redes de computadores|fatec|fiap|usp|puc|unip|est[áa]cio|senac|senai|unicamp|ufmg|ufrj)\b/i.test(
        l
      )
    )
  ];

  const uniqueEduLines = Array.from(new Set(eduLines.map((l) => l.replace(/^[-•*]\s*/, '').replace(/^(forma[çc][ãa]o|educa[çc][ãa]o|ensino)\s*:\s*/i, '').trim()))).filter(
    (l) => l.length > 8
  );

  for (const line of uniqueEduLines) {
    const yearMatch = line.match(/\b(20\d{2}|19\d{2})\b/);
    const withoutYear = line.replace(/\([^)]*\d{4}[^)]*\)/g, '').trim();
    const parts = withoutYear.split(/\s+[-–—|•]\s+/);
    const course = (parts[0] || withoutYear).trim();
    const institution = (parts[1] || '').trim();
    const degree = /p[óo]s|mba|especializa[çc][ãa]o/i.test(line)
      ? 'Pós-Graduação / MBA'
      : /tecn[óo]logo/i.test(line)
      ? 'Tecnólogo'
      : /mestrado|doutorado/i.test(line)
      ? 'Mestrado / Doutorado'
      : /t[ée]cnico/i.test(line)
      ? 'Ensino Técnico'
      : 'Bacharelado / Graduação';
    const status = /cursando|andamento|em curso|presente/i.test(line) ? 'Cursando' : 'Concluído';

    db.addEducation({
      course,
      institution,
      degree,
      status,
      year: yearMatch ? yearMatch[1] : ''
    });
  }

  // Extract Certifications (from certifications section + known patterns).
  // Código só é registrado se estiver escrito no CV — nunca presumido.
  const addedCertNames = new Set<string>();
  for (const certLine of sections.certifications) {
    const clean = certLine.replace(/^[-•*]\s*/, '').trim();
    if (clean.length < 4) continue;
    const yearMatch = clean.match(/\b(20\d{2})\b/);
    const codeMatch = clean.match(/\b([A-Z]{2,4}-[A-Z0-9]{2,4}|CKA|CKAD|CKS|KCNA|LPIC-\d)\b/i);
    const withoutYear = clean
      .replace(/\(\s*20\d{2}\s*\)/g, '')
      .replace(/\(([A-Z]{2,4}-[A-Z0-9]{2,4}|CKA|CKAD|CKS|KCNA|LPIC-\d)\)/i, '')
      .trim();
    const parts = withoutYear.split(/\s+[-–—|]\s+/).map((p) => p.trim()).filter(Boolean);
    let name = parts[0] || clean;
    let issuer = '';
    if (parts.length > 1) {
      if (/^(associate|professional|specialty|fundamentals|expert|practitioner)$/i.test(parts[1])) {
        name = `${name} - ${parts[1]}`;
        issuer = parts[2] || '';
      } else {
        issuer = parts[1];
      }
    }
    addedCertNames.add(normalizeTerm(name));
    db.addCertification({
      name,
      code: codeMatch ? codeMatch[1].toUpperCase() : '',
      issuer,
      year: yearMatch ? yearMatch[1] : ''
    });
  }

  const knownCerts = [
    { rx: /AWS.*Solutions Architect.*Associate|SAA-C03/i, name: 'AWS Certified Solutions Architect - Associate', code: 'SAA-C03', issuer: 'AWS' },
    { rx: /AWS.*Cloud Practitioner|CLF-C0[12]/i, name: 'AWS Certified Cloud Practitioner', code: 'CLF-C02', issuer: 'AWS' },
    { rx: /Terraform Associate/i, name: 'HashiCorp Certified: Terraform Associate', code: 'TA-003', issuer: 'HashiCorp' },
    { rx: /\bCKA\b|Certified Kubernetes Administrator/i, name: 'Certified Kubernetes Administrator', code: 'CKA', issuer: 'CNCF' },
    { rx: /\bCKAD\b|Certified Kubernetes Application Developer/i, name: 'Certified Kubernetes Application Developer', code: 'CKAD', issuer: 'CNCF' },
    { rx: /AZ-104|Azure Administrator/i, name: 'Microsoft Certified: Azure Administrator Associate', code: 'AZ-104', issuer: 'Microsoft' },
    { rx: /AZ-900|Azure Fundamentals/i, name: 'Microsoft Certified: Azure Fundamentals', code: 'AZ-900', issuer: 'Microsoft' },
    { rx: /GitHub Actions Certified/i, name: 'GitHub Actions Certified', code: 'GH-200', issuer: 'GitHub' }
  ];

  for (const kc of knownCerts) {
    if (kc.rx.test(rawText) && !addedCertNames.has(normalizeTerm(kc.name))) {
      const codeInText = new RegExp(`\\b${escapeRegex(kc.code)}\\b`, 'i').test(rawText);
      db.addCertification({ name: kc.name, code: codeInText ? kc.code : '', issuer: kc.issuer, year: '' });
    }
  }

  // Extract Personal Projects (including optional URL / Link).
  // Sem stack detectada, techStack fica [] — nunca um fallback inventado.
  const projLines = Array.from(
    new Set([
      ...sections.projects,
      ...lines.filter((l) => /^(projeto|project|homelab)\s*[:\-]/i.test(l) || /projeto pessoal\s*:/i.test(l))
    ])
  );
  for (const pLine of projLines) {
    const cleaned = pLine.replace(/^[-•*]\s*/, '').replace(/^projeto( pessoal)?\s*:\s*/i, '').trim();
    if (cleaned.length < 8) continue;
    const urlMatch = cleaned.match(/https?:\/\/[^\s)]+|github\.com\/[^\s)]+/i);
    const rawUrl = urlMatch ? (urlMatch[0].startsWith('http') ? urlMatch[0] : `https://${urlMatch[0]}`) : '';
    const extractedUrl = /seu-usuario/i.test(rawUrl) ? '' : rawUrl;
    const withoutUrl = cleaned.replace(/https?:\/\/[^\s)]+|github\.com\/[^\s)]+/gi, '').trim();
    const [rawName, ...rest] = withoutUrl.split(/\s*:\s*/);
    const projName = (rest.length > 0 ? rawName : withoutUrl.slice(0, 55)).trim();
    const projDesc = (rest.length > 0 ? rest.join(': ') : withoutUrl).trim();
    const detectedStack = Array.from(extractedSkillNames.values()).filter((skillName) =>
      termMatches(cleaned, skillName)
    );
    db.addPersonalProject({
      name: projName,
      techStack: detectedStack,
      descriptionPt: cvLang === 'pt-BR' ? projDesc : '',
      descriptionEn: cvLang === 'en' ? projDesc : '',
      url: extractedUrl
    });
  }

  // Extract Professional Experience (from experience section)
  if (sections.experience.length > 0 && db.addExperience) {
    let currentRole = '';
    let currentCompany = '';
    let currentPeriod = '';
    let currentDescLines: string[] = [];

    const flushExp = () => {
      if (currentRole || currentDescLines.length > 0) {
        const desc = currentDescLines.join(' ').trim() || currentRole;
        db.addExperience!({
          role: currentRole,
          company: currentCompany,
          period: currentPeriod,
          descriptionPt: cvLang === 'pt-BR' ? desc : '',
          descriptionEn: cvLang === 'en' ? desc : ''
        });
      }
      currentRole = '';
      currentCompany = '';
      currentPeriod = '';
      currentDescLines = [];
    };

    for (const expLine of sections.experience) {
      const cleanLine = expLine.replace(/^[-•*]\s*/, '').trim();
      const hasHeaderSep = /\s+[-–—|@]\s+/.test(cleanLine) && !expLine.startsWith('-') && !expLine.startsWith('•');
      const periodMatch = cleanLine.match(/\b((?:19|20)\d{2}\s*[-–—a]\s*(?:(?:19|20)\d{2}|atual|presente|present|momento)|\b(?:19|20)\d{2}\b)/i);

      if (hasHeaderSep && cleanLine.length <= 110) {
        flushExp();
        const withoutPeriod = periodMatch ? cleanLine.replace(periodMatch[0], '').replace(/\(\s*\)/g, '').trim() : cleanLine;
        const parts = withoutPeriod.split(/\s+[-–—|@]\s+/).map((p) => p.trim()).filter(Boolean);
        currentRole = parts[0] || '';
        currentCompany = parts[1] || '';
        currentPeriod = periodMatch ? periodMatch[1] : (parts[2] || '');
      } else {
        currentDescLines.push(cleanLine);
      }
    }
    flushExp();
  }

  // Extract Languages (from languages section + inline patterns),
  // preservando a proficiência como escrita, sem inflar.
  if (db.addLanguage) {
    const langLines = [
      ...sections.languages,
      ...lines.filter((l) => /\b(portugu[êe]s|ingl[êe]s|english|espanhol|spanish|franc[êe]s|french|alem[ãa]o|german)\s*[:\-–(]/i.test(l))
    ];
    const knownLangs = [
      { rx: /\b(portugu[êe]s|portuguese)\b/i, name: 'Português' },
      { rx: /\b(ingl[êe]s|english)\b/i, name: 'Inglês' },
      { rx: /\b(espanhol|spanish)\b/i, name: 'Espanhol' },
      { rx: /\b(franc[êe]s|french)\b/i, name: 'Francês' },
      { rx: /\b(alem[ãa]o|german)\b/i, name: 'Alemão' }
    ];
    for (const ll of langLines) {
      for (const kl of knownLangs) {
        if (kl.rx.test(ll)) {
          const prof = /nativo|native/i.test(ll)
            ? 'Nativo'
            : /fluente|fluent|c1|c2/i.test(ll)
            ? 'Fluente'
            : /avan[çc]ado|advanced|b2/i.test(ll)
            ? 'Avançado'
            : /leitura|reading/i.test(ll)
            ? 'Leitura Técnica'
            : /b[áa]sico|basic|a1|a2/i.test(ll)
            ? 'Básico'
            : /intermedi[áa]rio|intermediate|b1/i.test(ll)
            ? 'Intermediário'
            : 'Intermediário';
          db.addLanguage({ language: kl.name, proficiency: prof });
        }
      }
    }
  }

  return db.getProfile();
}
