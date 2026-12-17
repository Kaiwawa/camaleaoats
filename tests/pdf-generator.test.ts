import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractTextFromPdfBuffer, generateHonestTailoredCv } from '../src/ats-engine.ts';
import { generateAtsPdfBuffer } from '../src/pdf-generator.ts';
import type { Profile } from '../src/types.ts';

// Perfil fictício backend/dados, sem certificação.
function backendProfile(): Profile {
  return {
    id: 1,
    name: 'Marina Exemplo',
    titlePt: 'Engenheira de Software Backend',
    titleEn: 'Backend Software Engineer',
    email: 'marina@exemplo.dev',
    phone: '+55 (11) 90000-0000',
    linkedin: 'https://www.linkedin.com/in/marina-exemplo',
    github: 'https://github.com/marina-exemplo',
    locationPt: 'São Paulo, Brasil',
    locationEn: 'Sao Paulo, Brazil',
    baseSummaryPt: 'Engenheira backend com APIs Node.js, TypeScript e PostgreSQL.',
    baseSummaryEn: 'Backend engineer with Node.js, TypeScript, and PostgreSQL APIs.',
    certifications: [],
    certificationItems: [],
    educations: [
      { id: 1, course: 'Ciência da Computação', institution: 'Universidade Exemplo', degree: 'Bacharelado', status: 'Concluído', year: '2020' }
    ],
    personalProjects: [
      {
        id: 1,
        name: 'API de Pedidos',
        techStack: ['Node.js', 'PostgreSQL'],
        descriptionPt: 'API REST de pedidos com autenticação.',
        descriptionEn: 'Orders REST API with authentication.',
        url: 'https://github.com/marina-exemplo/api-pedidos'
      },
      {
        id: 2,
        name: 'Classificador de Textos',
        techStack: ['Python', 'scikit-learn'],
        descriptionPt: 'Classificação de textos com aprendizado de máquina.',
        descriptionEn: 'Text classification with machine learning.',
        url: 'https://github.com/marina-exemplo/classificador'
      }
    ],
    languages: [
      { id: 1, language: 'Português', proficiency: 'Nativo' },
      { id: 2, language: 'Inglês', proficiency: 'Avançado' }
    ],
    experiences: [
      {
        id: 1,
        role: 'Engenheira Backend',
        company: 'Dados Exemplo SA',
        period: '2021 - Atual',
        descriptionPt: 'Desenvolvimento de APIs Node.js com PostgreSQL.',
        descriptionEn: 'Building Node.js APIs with PostgreSQL.'
      }
    ],
    targetSeniority: '',
    targetSeniorityEn: '',
    skills: [
      {
        id: 1,
        name: 'Node.js',
        category: 'Backend',
        level: 'solid',
        keywords: ['node.js', 'nodejs'],
        honestFramingPt: 'APIs Node.js em produção.',
        honestFramingEn: 'Production Node.js APIs.'
      },
      {
        id: 2,
        name: 'PostgreSQL',
        category: 'Dados',
        level: 'practical',
        keywords: ['postgresql', 'postgres'],
        honestFramingPt: 'Modelagem e consultas PostgreSQL.',
        honestFramingEn: 'PostgreSQL modeling and queries.'
      }
    ]
  };
}

test('PDF PT: projetos todos com URL, idiomas, headings genéricos acentuados, sem claims DevOps', () => {
  const profile = backendProfile();
  const cv = generateHonestTailoredCv(
    {
      title: 'Engenheira Backend',
      company: 'Produto Exemplo',
      description: 'Buscamos Node.js e PostgreSQL para APIs de dados.'
    },
    profile,
    'pt-BR'
  );
  const pdfBuffer = generateAtsPdfBuffer(cv, profile);
  const raw = pdfBuffer.toString('latin1');
  const text = extractTextFromPdfBuffer(pdfBuffer);

  assert.ok(raw.startsWith('%PDF-1.4'));
  assert.ok(raw.includes('/WinAnsiEncoding'));
  assert.ok(raw.includes('%%EOF'));
  assert.match(text, /RESUMO PROFISSIONAL/);
  assert.match(text, /EXPERIÊNCIA PROFISSIONAL/);
  assert.match(text, /COMPETÊNCIAS TÉCNICAS/);
  assert.match(text, /PROJETOS/);
  assert.match(text, /API de Pedidos/);
  assert.match(text, /Classificador de Textos/, 'projeto não relevante também aparece');
  assert.match(text, /github\.com\/marina-exemplo\/api-pedidos/);
  assert.match(text, /IDIOMAS/);
  assert.match(text, /Português: Nativo/);
  assert.match(text, /Inglês: Avançado/);
  assert.match(text, /FORMAÇÃO ACADÊMICA/);
  assert.doesNotMatch(text, /DEVOPS|SAA-C03|ArgoCD/i);
  assert.doesNotMatch(text, /CERTIFICAÇÕES/, 'sem certificação no perfil, sem título vazio');
});

test('PDF EN: localized headings and languages', () => {
  const profile = backendProfile();
  const cv = generateHonestTailoredCv(
    {
      title: 'Backend Engineer',
      company: 'Example Product',
      description: 'Looking for Node.js and PostgreSQL for data APIs.'
    },
    profile,
    'en'
  );
  const pdfBuffer = generateAtsPdfBuffer(cv, profile);
  const text = extractTextFromPdfBuffer(pdfBuffer);

  assert.ok(pdfBuffer.toString('latin1').startsWith('%PDF-1.4'));
  assert.match(text, /PROFESSIONAL SUMMARY/);
  assert.match(text, /TECHNICAL SKILLS/);
  assert.match(text, /PROJECTS/);
  assert.match(text, /LANGUAGES/);
  assert.match(text, /Portuguese: Native/);
  assert.match(text, /English: Advanced/);
  assert.doesNotMatch(text, /CERTIFICATIONS/);
});

test('PDF with real certification shows CERTIFICAÇÕES section', () => {
  const profile = backendProfile();
  profile.certificationItems = [
    { id: 1, name: 'AWS Certified Solutions Architect - Associate', code: 'SAA-C03', issuer: 'Amazon Web Services (AWS)', year: '2028' }
  ];
  profile.certifications = ['AWS Certified Solutions Architect - Associate (SAA-C03)'];
  const cv = generateHonestTailoredCv(
    { title: 'Engenheiro Cloud', company: 'Nuvem Exemplo', description: 'Buscamos AWS e Node.js.' },
    profile,
    'pt-BR'
  );
  const text = extractTextFromPdfBuffer(generateAtsPdfBuffer(cv, profile));
  assert.match(text, /CERTIFICAÇÕES/);
  assert.match(text, /SAA-C03/);
});

test('long profile paginates without silently truncating the last sections', () => {
  const profile = backendProfile();
  profile.experiences = Array.from({ length: 12 }, (_, i) => ({
    id: i + 1,
    role: `Engenheira Backend ${i + 1}`,
    company: `Empresa Exemplo ${i + 1}`,
    period: '2020 - 2021',
    descriptionPt: `Desenvolvimento de APIs Node.js com PostgreSQL, filas, cache e observabilidade em serviços de dados numero ${i + 1}, com entregas continuas e revisao de codigo.`,
    descriptionEn: `Building Node.js APIs with PostgreSQL, queues, cache, and observability in data services number ${i + 1}.`
  }));
  profile.personalProjects = Array.from({ length: 8 }, (_, i) => ({
    id: i + 1,
    name: `Projeto Exemplo ${i + 1}`,
    techStack: ['Node.js'],
    descriptionPt: `Projeto pessoal numero ${i + 1} com API Node.js e testes automatizados.`,
    descriptionEn: `Personal project number ${i + 1} with a Node.js API and automated tests.`,
    url: `https://github.com/marina-exemplo/projeto-${i + 1}`
  }));
  const cv = generateHonestTailoredCv(
    { title: 'Engenheira Backend', company: 'Produto Exemplo', description: 'Buscamos Node.js e PostgreSQL.' },
    profile,
    'pt-BR'
  );
  const pdfBuffer = generateAtsPdfBuffer(cv, profile);
  const raw = pdfBuffer.toString('latin1');
  const text = extractTextFromPdfBuffer(pdfBuffer);

  const countMatch = raw.match(/\/Count (\d+)/);
  assert.ok(countMatch);
  assert.ok(Number(countMatch[1]) >= 2, `esperava >=2 páginas, Count=${countMatch[1]}`);
  assert.ok(raw.startsWith('%PDF-1.4'));
  assert.ok(raw.includes('%%EOF'));
  // Últimas seções presentes: nada truncado.
  assert.match(text, /Projeto Exemplo 8/);
  assert.match(text, /IDIOMAS/);
  assert.match(text, /Inglês: Avançado/);
  assert.match(text, /PALAVRAS-CHAVE/);
});
