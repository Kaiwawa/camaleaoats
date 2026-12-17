import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppDatabase } from '../src/db.ts';
import {
  analyzeAndHighlightJob,
  buildAntiHallucinationPrompt,
  detectJobLanguage,
  extractProfileFromCvText,
  generateHonestTailoredCv,
  generateRecruiterMessages,
  rewriteExperienceSummaryForJob,
  ANTI_HALLUCINATION_SYSTEM_PROMPT
} from '../src/ats-engine.ts';
import type { Profile } from '../src/types.ts';

// Perfis 100% fictícios: backend/dados/IA (sem certificação) e DevOps
// (regressão: para ele, SAA-C03/Docker/ArgoCD continuam aparecendo porque
// estão no perfil).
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
    baseSummaryPt:
      'Engenheira backend com foco em APIs Node.js e TypeScript, modelagem PostgreSQL e pipelines de dados para produtos de IA.',
    baseSummaryEn:
      'Backend engineer focused on Node.js and TypeScript APIs, PostgreSQL modeling, and data pipelines for AI products.',
    certifications: [],
    certificationItems: [],
    educations: [
      { id: 1, course: 'Ciência da Computação', institution: 'Universidade Exemplo', degree: 'Bacharelado', status: 'Concluído', year: '2020' }
    ],
    personalProjects: [
      {
        id: 1,
        name: 'API de Pedidos',
        techStack: ['Node.js', 'TypeScript', 'PostgreSQL'],
        descriptionPt: 'API REST de pedidos com autenticação e filas.',
        descriptionEn: 'Orders REST API with authentication and queues.',
        url: 'https://github.com/marina-exemplo/api-pedidos'
      },
      {
        id: 2,
        name: 'Classificador de Textos',
        techStack: ['Python', 'scikit-learn'],
        descriptionPt: 'Classificação de textos com aprendizado de máquina clássico.',
        descriptionEn: 'Text classification with classic machine learning.',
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
        descriptionPt: 'Desenvolvimento de APIs Node.js com TypeScript e PostgreSQL para plataforma de dados.',
        descriptionEn: 'Building Node.js APIs with TypeScript and PostgreSQL for a data platform.'
      },
      {
        id: 2,
        role: 'Analista de Dados',
        company: 'Relatórios Exemplo',
        period: '2019 - 2021',
        descriptionPt: 'Automação de relatórios e consultas SQL para áreas de negócio.',
        descriptionEn: 'Report automation and SQL queries for business teams.'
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
        keywords: ['node.js', 'nodejs', 'node'],
        honestFramingPt: 'APIs Node.js em produção com TypeScript.',
        honestFramingEn: 'Production Node.js APIs with TypeScript.'
      },
      {
        id: 2,
        name: 'TypeScript',
        category: 'Linguagens',
        level: 'solid',
        keywords: ['typescript'],
        honestFramingPt: 'TypeScript estrito em serviços backend.',
        honestFramingEn: 'Strict TypeScript in backend services.'
      },
      {
        id: 3,
        name: 'PostgreSQL',
        category: 'Dados',
        level: 'practical',
        keywords: ['postgresql', 'postgres'],
        honestFramingPt: 'Modelagem relacional e otimização de consultas PostgreSQL.',
        honestFramingEn: 'Relational modeling and PostgreSQL query optimization.'
      },
      {
        id: 4,
        name: 'Python',
        category: 'Dados',
        level: 'evolving',
        keywords: ['python'],
        honestFramingPt: 'Scripts Python para pipelines de dados.',
        honestFramingEn: 'Python scripts for data pipelines.'
      }
    ]
  };
}

function devopsProfile(): Profile {
  const base = backendProfile();
  return {
    ...base,
    name: 'Rafael Exemplo',
    titlePt: 'Engenheiro DevOps',
    titleEn: 'DevOps Engineer',
    baseSummaryPt: 'Engenheiro DevOps com certificação AWS SAA-C03 e prática em Docker e ArgoCD.',
    baseSummaryEn: 'DevOps engineer holding the AWS SAA-C03 certification, with Docker and ArgoCD practice.',
    certifications: ['AWS Certified Solutions Architect - Associate (SAA-C03)'],
    certificationItems: [
      { id: 1, name: 'AWS Certified Solutions Architect - Associate', code: 'SAA-C03', issuer: 'Amazon Web Services (AWS)', year: '2028' }
    ],
    personalProjects: [
      {
        id: 1,
        name: 'Homelab Exemplo',
        techStack: ['Kubernetes', 'ArgoCD', 'Docker'],
        descriptionPt: 'Cluster local com manifestos YAML e entrega contínua.',
        descriptionEn: 'Local cluster with YAML manifests and continuous delivery.',
        url: ''
      }
    ],
    experiences: [
      {
        id: 1,
        role: 'Engenheiro DevOps',
        company: 'Nuvem Exemplo',
        period: '2022 - Atual',
        descriptionPt: 'Automação de pipelines CI/CD com GitHub Actions e containers Docker na AWS.',
        descriptionEn: 'CI/CD pipeline automation with GitHub Actions and Docker containers on AWS.'
      }
    ],
    skills: [
      {
        id: 1,
        name: 'Docker',
        category: 'Containers',
        level: 'solid',
        keywords: ['docker', 'dockerfile'],
        honestFramingPt: 'Imagens Docker multi-stage em produção.',
        honestFramingEn: 'Multi-stage Docker images in production.'
      },
      {
        id: 2,
        name: 'AWS (SAA-C03)',
        category: 'Cloud',
        level: 'solid',
        keywords: ['aws', 'amazon web services', 'saa-c03'],
        honestFramingPt: 'Arquitetura AWS certificada SAA-C03.',
        honestFramingEn: 'AWS architecture certified SAA-C03.'
      },
      {
        id: 3,
        name: 'GitHub Actions',
        category: 'CI/CD',
        level: 'practical',
        keywords: ['github actions', 'ci/cd'],
        honestFramingPt: 'Pipelines de CI/CD com GitHub Actions.',
        honestFramingEn: 'CI/CD pipelines with GitHub Actions.'
      },
      {
        id: 4,
        name: 'ArgoCD',
        category: 'GitOps',
        level: 'practical',
        keywords: ['argocd', 'gitops'],
        honestFramingPt: 'Entrega contínua GitOps com ArgoCD.',
        honestFramingEn: 'GitOps continuous delivery with ArgoCD.'
      },
      {
        id: 5,
        name: 'Kubernetes',
        category: 'Orquestração',
        level: 'evolving',
        keywords: ['kubernetes', 'k8s', 'yaml'],
        honestFramingPt: 'Escrita de manifestos YAML para Kubernetes.',
        honestFramingEn: 'Authoring Kubernetes YAML manifests.'
      }
    ]
  };
}

test('detectJobLanguage identifies pt-BR and en job descriptions accurately', () => {
  assert.equal(
    detectJobLanguage('We are looking for a Remote Backend Engineer with strong experience in Node.js and PostgreSQL.'),
    'en'
  );
  assert.equal(
    detectJobLanguage('Buscamos pessoa engenheira backend para vaga remota com experiência em Node.js e PostgreSQL.'),
    'pt-BR'
  );
});

test('test_highlight_escapes_html_before_marking', () => {
  const analysis = analyzeAndHighlightJob(
    {
      title: 'DevOps AWS',
      company: 'Acme',
      location: 'Remoto',
      description: '<script>alert(1)</script> Experiência sólida em Docker, AWS, ArgoCD e manifestos Kubernetes YAML.'
    },
    devopsProfile()
  );

  assert.ok(!analysis.highlightedHtml.includes('<script>'));
  assert.ok(analysis.highlightedHtml.includes('&lt;script&gt;'));
  assert.ok(analysis.highlightedHtml.includes('class="match-strong"'));
  assert.ok(analysis.highlightedHtml.includes('class="match-evolving"'));
  assert.ok(analysis.strongMatches.includes('Docker'));
  assert.ok(analysis.evolvingMatches.includes('Kubernetes'));
});

test('anti-claim: backend profile never gains DevOps/SAA-C03/ArgoCD claims in PT or EN', () => {
  const profile = backendProfile();
  const jobPt = {
    title: 'Engenheiro de Plataforma',
    company: 'Nuvem Exemplo',
    description: 'Requisitos: GCP, Kubernetes, Terraform, Ansible, Grafana e experiência com nuvem.'
  };
  const cvPt = generateHonestTailoredCv(jobPt, profile, 'pt-BR');
  const textPt = [cvPt.summary, ...cvPt.highlights, ...cvPt.experienceBullets, cvPt.gupyKit.apresenteseText].join(' ');
  assert.doesNotMatch(textPt, /DevOps|SAA-C03|ArgoCD|Kubernetes|Multi-Cloud|Terraform|Ansible|Grafana/i);
  assert.doesNotMatch(textPt, /certifica/i);
  assert.match(cvPt.summary, /Engenheira backend com foco em APIs Node\.js/);
  assert.equal(cvPt.highlights.length, 0);
  assert.equal(cvPt.matchedSkills.length, 0);
  assert.ok(cvPt.missingKeywords.includes('GCP'));
  assert.ok(cvPt.missingKeywords.includes('Kubernetes'));
  assert.deepEqual(cvPt.gupyKit.skillsTagsToAdd, []);
  assert.equal(cvPt.certifications.length, 0);
  // Todos os projetos e idiomas presentes, mesmo sem match.
  assert.equal(cvPt.projects.length, 2);
  assert.equal(cvPt.languages.length, 2);

  const cvEn = generateHonestTailoredCv(
    {
      title: 'Platform Engineer',
      company: 'Example Cloud',
      description: 'Requirements: GCP, Kubernetes, Terraform, Ansible, Grafana and cloud experience.'
    },
    profile,
    'en'
  );
  const textEn = [cvEn.summary, ...cvEn.highlights, ...cvEn.experienceBullets, cvEn.gupyKit.apresenteseText].join(' ');
  assert.doesNotMatch(textEn, /DevOps|SAA-C03|ArgoCD|Kubernetes|Multi-Cloud|Terraform|Ansible|Grafana/i);
  assert.doesNotMatch(textEn, /certification/i);
  assert.match(cvEn.summary, /Backend engineer focused on Node\.js/);
  assert.ok(cvEn.languages.some((l) => l.language === 'English' && l.proficiency === 'Advanced'));
  assert.ok(cvEn.languages.some((l) => l.language === 'Portuguese' && l.proficiency === 'Native'));
});

test('summary is baseSummary plus one adherence sentence; projects relevant first', () => {
  const profile = backendProfile();
  const cv = generateHonestTailoredCv(
    {
      title: 'Engenheira Backend',
      company: 'Produto Exemplo',
      description: 'Buscamos Node.js, TypeScript e PostgreSQL para APIs.'
    },
    profile,
    'pt-BR'
  );
  assert.ok(cv.summary.startsWith(profile.baseSummaryPt));
  assert.match(cv.summary, /aderência direta em Node\.js, TypeScript, PostgreSQL/);
  assert.deepEqual(cv.matchedSkills, ['Node.js', 'TypeScript', 'PostgreSQL']);
  assert.deepEqual(cv.gupyKit.skillsTagsToAdd, ['Node.js', 'TypeScript', 'PostgreSQL']);
  assert.equal(cv.projects[0].name, 'API de Pedidos');
  assert.equal(cv.projects[0].relevant, true);
  assert.equal(cv.projects.length, 2);
  assert.equal(cv.relevantProjects.length, 1);
  // Skills não se misturam aos bullets de experiência.
  assert.ok(!cv.experienceBullets.some((b) => b.startsWith('Node.js:')));
  assert.equal(cv.experienceEntries.length, 2);
});

test('devops profile regression: real certification and stack still appear, without inventing CKA/years', () => {
  const profile = devopsProfile();
  const cvPt = generateHonestTailoredCv(
    {
      title: 'Engenheiro SRE Sênior',
      company: 'MegaCloud',
      description: 'Exige 7 anos de experiência como Administrador Sênior de Cluster Kubernetes em produção, certificação CKA, GCP, Docker, AWS e ArgoCD.'
    },
    profile,
    'pt-BR'
  );
  const fullTextPt = [cvPt.summary, ...cvPt.highlights, ...cvPt.experienceBullets, cvPt.gupyKit.apresenteseText].join(' ');
  assert.match(fullTextPt, /SAA-C03/);
  assert.match(fullTextPt, /Docker/);
  assert.match(fullTextPt, /ArgoCD/);
  assert.match(fullTextPt, /YAML/);
  assert.doesNotMatch(fullTextPt, /7 anos.*Kubernetes/i);
  assert.doesNotMatch(fullTextPt, /certifica[çc][ãa]o CKA/i);
  assert.doesNotMatch(fullTextPt, /Multi-Cloud|transfer[íi]vel/i);
  assert.ok(cvPt.missingKeywords.includes('GCP'));
  assert.ok(cvPt.gupyKit.apresenteseText.length > 120);
  assert.ok(cvPt.gupyKit.skillsTagsToAdd.includes('Docker'));

  const cvEn = generateHonestTailoredCv(
    {
      title: 'Senior DevOps / SRE Engineer',
      company: 'GlobalTech',
      description: 'Requires 7+ years of production Kubernetes cluster administration, CKA certification, Azure, Docker, AWS and ArgoCD.'
    },
    profile,
    'en'
  );
  const fullTextEn = [cvEn.summary, ...cvEn.highlights, ...cvEn.experienceBullets, cvEn.gupyKit.apresenteseText].join(' ');
  assert.equal(cvEn.language, 'en');
  assert.match(fullTextEn, /SAA-C03/);
  assert.match(fullTextEn, /YAML/);
  assert.doesNotMatch(fullTextEn, /7\+ years.*Kubernetes/i);
  assert.doesNotMatch(fullTextEn, /transferable|Multi-Cloud/i);
  assert.match(ANTI_HALLUCINATION_SYSTEM_PROMPT, /proibido inventar/i);
  assert.match(buildAntiHallucinationPrompt(profile), /SAA-C03/);
  assert.match(buildAntiHallucinationPrompt(backendProfile()), /nenhuma listada/);
});

test('honest score: zero match is 0 even remote; coverage has a denominator and a 95 cap', () => {
  const profile = devopsProfile();
  const zero = analyzeAndHighlightJob(
    { title: 'Backend', company: 'X', location: '100% Remoto', description: 'Vaga remota com Ruby on Rails e MySQL.' },
    profile
  );
  assert.equal(zero.matchScore, 0);
  assert.ok(zero.missingKeywords.includes('Ruby on Rails'));

  const noRequirements = analyzeAndHighlightJob(
    { title: 'Pessoa Engenheira', company: 'X', location: 'Remoto', description: 'Venha trabalhar conosco em um time colaborativo.' },
    profile
  );
  assert.equal(noRequirements.matchScore, 0);
  assert.equal(noRequirements.scoreBreakdown.basis, 'insufficient-data');

  const onlyDocker = analyzeAndHighlightJob(
    { title: 'Containers', company: 'X', location: 'Remoto', description: 'Requisito: Docker.' },
    profile
  );
  assert.equal(onlyDocker.matchScore, 95);

  // Docker solid (1) + Kubernetes evolving (0.5) pedidos com GCP (gap): 1.5/3 = 50.
  const partial = analyzeAndHighlightJob(
    { title: 'Plataforma', company: 'X', location: 'Remoto', description: 'Requisitos: Docker, Kubernetes e GCP.' },
    profile
  );
  assert.equal(partial.matchScore, 50);
  assert.deepEqual(partial.missingKeywords, ['GCP']);
  assert.equal(partial.scoreBreakdown.requirementWeight, 3);
  assert.equal(partial.scoreBreakdown.matchedWeight, 1.5);

  // Remoto não soma; híbrido não muda o matchScore, vira alerta + ajuste separado.
  const hybrid = analyzeAndHighlightJob(
    { title: 'Containers', company: 'X', location: 'Híbrido São Paulo', description: 'Requisito: Docker. Modelo híbrido.' },
    profile
  );
  assert.equal(hybrid.matchScore, 95);
  assert.ok(hybrid.scoreBreakdown.preferenceAdjustment < 0);
  assert.ok(hybrid.preferenceAlerts.length > 0);

  // Termo "transferível" sem skill não soma: GCP é gap, não match.
  const backend = analyzeAndHighlightJob(
    { title: 'Backend', company: 'X', location: 'Remoto', description: 'Requisitos: Node.js e GCP.' },
    backendProfile()
  );
  assert.equal(backend.matchScore, 50);
  assert.deepEqual(backend.missingKeywords, ['GCP']);
  assert.ok(!backend.evolvingMatches.some((m) => /GCP/i.test(m)));
});

test('matching uses word boundaries and accent normalization', () => {
  const profile = backendProfile();
  profile.skills = [
    { id: 1, name: 'Git', category: 'Ferramentas', level: 'solid', keywords: ['git'], honestFramingPt: 'Git no dia a dia.', honestFramingEn: 'Daily Git.' },
    { id: 2, name: 'Java', category: 'Linguagens', level: 'solid', keywords: ['java'], honestFramingPt: 'Serviços Java.', honestFramingEn: 'Java services.' },
    { id: 3, name: 'Automação', category: 'Backend', level: 'practical', keywords: ['automacao'], honestFramingPt: 'Automação de rotinas.', honestFramingEn: 'Routine automation.' }
  ];
  const analysis = analyzeAndHighlightJob(
    {
      title: 'Produto Digital',
      company: 'X',
      location: 'Remoto',
      description: 'Produto digital com JavaScript e automação de processos.'
    },
    profile
  );
  assert.ok(!analysis.strongMatches.includes('Git'), '"digital" não casa Git');
  assert.ok(!analysis.strongMatches.includes('Java'), '"JavaScript" não casa Java');
  assert.ok(analysis.strongMatches.includes('Automação'), '"automação" casa keyword "automacao"');
  assert.ok(analysis.missingKeywords.includes('JavaScript'));
});

test('experience alignment only with evidence inside that experience', () => {
  const profile = backendProfile();
  const cv = generateHonestTailoredCv(
    { title: 'Backend', company: 'Produto Exemplo', description: 'Requisitos: Node.js e PostgreSQL.' },
    profile,
    'pt-BR'
  );
  // 1ª experiência cita Node.js/PostgreSQL; 2ª não cita nenhuma das duas.
  assert.match(cv.experienceEntries[0].description, /alinhada aos requisitos da vaga na Produto Exemplo em Node\.js, PostgreSQL/);
  assert.doesNotMatch(cv.experienceEntries[1].description, /alinhada/);

  const rewritten = rewriteExperienceSummaryForJob(
    profile.experiences[1],
    { title: 'Backend', company: 'Produto Exemplo', description: 'Node.js' },
    ['Node.js'],
    'pt-BR'
  );
  assert.doesNotMatch(rewritten, /alinhada/);
});

test('gupy and recruiter are generic from the profile; invite never exceeds 200 chars', () => {
  const profile = backendProfile();
  const msgsPt = generateRecruiterMessages(
    {
      title: 'Engenheira Backend Sênior para Plataforma de Dados e Inteligência Artificial',
      company: 'Consultoria Exemplo de Tecnologia e Soluções Digitais S/A',
      recruiterName: 'Fernanda Exemplo'
    },
    profile,
    ['Node.js', 'TypeScript', 'PostgreSQL'],
    'pt-BR'
  );
  assert.ok(msgsPt.inviteNote.length <= 200, `PT expected <= 200, got ${msgsPt.inviteNote.length}`);
  assert.equal(msgsPt.inviteCharCount, msgsPt.inviteNote.length);
  assert.match(msgsPt.inviteNote, /Engenheira de Software Backend/);
  assert.doesNotMatch(msgsPt.postAcceptDm, /DevOps|SAA-C03|ArgoCD|100% remoto/i);
  assert.match(msgsPt.postAcceptDm, /Node\.js/);
  assert.match(msgsPt.emailSubject, /\(Node\.js \| TypeScript \| PostgreSQL\)/);

  const noMatch = generateRecruiterMessages(
    { title: 'Platform Engineer', company: 'Example Cloud', recruiterName: 'Chris Example' },
    profile,
    [],
    'en'
  );
  assert.ok(noMatch.inviteNote.length <= 200);
  assert.match(noMatch.inviteNote, /Backend Software Engineer/);
  assert.doesNotMatch(noMatch.emailSubject, /\(/);
  assert.doesNotMatch(noMatch.postAcceptDm, /DevOps|SAA-C03|ArgoCD/i);
});

test('i18n: untranslated field is shown in the original with a warning, template stays in target language', () => {
  const profile = backendProfile();
  profile.skills[0].honestFramingEn = '';
  profile.experiences[0].descriptionEn = '';
  const cvEn = generateHonestTailoredCv(
    { title: 'Backend Engineer', company: 'Example Product', description: 'Requirements: Node.js and PostgreSQL.' },
    profile,
    'en'
  );
  const nodeSkill = cvEn.orderedSkills.find((s) => s.name === 'Node.js');
  assert.equal(nodeSkill?.framing, 'APIs Node.js em produção com TypeScript.');
  assert.ok(cvEn.honestAdjustmentsMade.some((a) => /without an English version/.test(a)));
  assert.match(cvEn.gupyKit.apresenteseText, /Hello Example Product team/);
  assert.doesNotMatch(cvEn.gupyKit.apresenteseText, /Olá|Evidências/);
});

test('gupy reflects evolved skill framing from the profile', () => {
  const profile = devopsProfile();
  const k8s = profile.skills.find((s) => s.name === 'Kubernetes')!;
  k8s.level = 'solid';
  k8s.honestFramingPt = 'Administração avançada de clusters Kubernetes multi-node e operadores GitOps';
  const cvPt = generateHonestTailoredCv(
    { title: 'Engenheiro SRE', company: 'GupyTech', description: 'Vaga para Kubernetes, Docker e AWS.' },
    profile,
    'pt-BR'
  );
  assert.match(cvPt.gupyKit.apresenteseText, /Administração avançada de clusters Kubernetes multi-node/);
});

test('CV import does not inherit demo seed and parses generic backend skills', () => {
  process.env.CAMALEAO_SEED_DEMO = '1';
  try {
    const db = new AppDatabase(':memory:');
    const before = db.getProfile();
    assert.ok(before.skills.some((s) => s.name === 'ArgoCD'), 'demo seed presente antes da importação');

    const profile = extractProfileFromCvText(
      `
      Marina Exemplo
      Engenheira de Software Backend
      marina@exemplo.dev | +55 11 90000-0000

      RESUMO PROFISSIONAL
      Engenheira backend com APIs Node.js, TypeScript e PostgreSQL para produtos de dados.

      HABILIDADES TÉCNICAS
      Node.js, TypeScript, PostgreSQL, Redis

      EXPERIÊNCIA PROFISSIONAL
      Engenheira Backend - Dados Exemplo SA (2021 - Atual)
      Desenvolvimento de APIs Node.js com PostgreSQL.

      PROJETOS PESSOAIS
      - Painel Interno: ferramenta interna de relatórios sem stack pública conhecida

      IDIOMAS
      - Português: Nativo
      - Inglês: Avançado
      `,
      db
    );

    assert.equal(profile.name, 'Marina Exemplo');
    assert.equal(profile.titlePt, 'Engenheira de Software Backend');
    assert.equal(profile.titleEn, '');
    assert.match(profile.baseSummaryPt, /APIs Node\.js/);
    assert.equal(profile.baseSummaryEn, '');
    // Nada do seed demo sobrevive à importação.
    assert.ok(!profile.skills.some((s) => /ArgoCD|Docker|Kubernetes|Terraform|Ansible|Grafana/i.test(s.name)));
    assert.equal(profile.certificationItems.length, 0);
    assert.ok(!profile.languages.some((l) => l.proficiency === 'Intermediário / Leitura Técnica'));
    assert.ok(!profile.experiences.some((e) => e.company === 'Experiência Prática / Projetos Cloud'));
    // Skills genéricas da seção, nível conservador, sem framing inventado.
    for (const name of ['Node.js', 'TypeScript', 'PostgreSQL', 'Redis']) {
      const skill = profile.skills.find((s) => s.name === name);
      assert.ok(skill, `skill ${name} importada`);
      assert.equal(skill.level, 'evolving');
      assert.equal(skill.honestFramingPt, '');
    }
    // Projeto sem stack conhecida fica com techStack vazio.
    const project = profile.personalProjects.find((p) => p.name.includes('Painel Interno'));
    assert.ok(project);
    assert.deepEqual(project.techStack, []);
    assert.equal(project.descriptionEn, '');
  } finally {
    delete process.env.CAMALEAO_SEED_DEMO;
  }
});

test('extractProfileFromCvText parses multi-section CVs and replaces placeholders', () => {
  const db = new AppDatabase(':memory:');
  const profile = extractProfileFromCvText(
    `
    CURRÍCULO
    Rafael Exemplo Costa
    Engenheiro DevOps & Cloud
    E-mail: rafael@exemplo.dev
    Telefone: 11987654321
    LinkedIn: linkedin.com/in/rafael-exemplo
    GitHub: github.com/rafaelexemplo

    RESUMO PROFISSIONAL
    Atuação focada em automação de infraestrutura Cloud AWS, containers Docker, pipelines GitHub Actions e GitOps com ArgoCD.

    FORMAÇÃO ACADÊMICA
    Tecnólogo em Redes de Computadores - FATEC Exemplo (2023)
    Pós-Graduação em Arquitetura Cloud - Instituto Exemplo (Cursando - 2026)

    CERTIFICAÇÕES
    - AWS Certified Solutions Architect - Associate (SAA-C03) - Amazon Web Services (2025)
    - GitHub Actions Certified - GitHub (2024)

    HABILIDADES TÉCNICAS
    Docker (Avançado), AWS (Avançado), GitHub Actions, ArgoCD, Kubernetes (Iniciante - YAML), Terraform, Ansible, Grafana, Linux, Python

    EXPERIÊNCIA PROFISSIONAL
    Engenheiro DevOps Júnior - Nuvem Exemplo (2023 - Atual)
    Automação de pipelines CI/CD com GitHub Actions, containers Docker e deploys GitOps com ArgoCD na AWS.

    PROJETOS PESSOAIS
    - Homelab Observability Stack: Monitoramento de containers Docker e Kubernetes com Grafana e Prometheus https://github.com/rafaelexemplo/homelab-obs

    IDIOMAS
    - Português: Nativo
    - Inglês: Avançado
    - Espanhol: Básico
    `,
    db
  );

  assert.equal(profile.name, 'Rafael Exemplo Costa');
  assert.equal(profile.titlePt, 'Engenheiro DevOps & Cloud');
  assert.equal(profile.email, 'rafael@exemplo.dev');
  assert.equal(profile.phone, '+55 (11) 98765-4321');
  assert.equal(profile.linkedin, 'https://linkedin.com/in/rafael-exemplo');
  assert.equal(profile.github, 'https://github.com/rafaelexemplo');
  assert.ok(profile.educations.some((e) => e.course.includes('Redes de Computadores')));
  assert.ok(profile.certificationItems.some((c) => c.code === 'SAA-C03'));
  const ghCert = profile.certificationItems.find((c) => c.name.includes('GitHub Actions'));
  assert.ok(ghCert);
  assert.equal(ghCert.code, '', 'código não escrito no CV não é presumido');
  assert.ok(profile.skills.some((s) => s.name === 'Python'));
  assert.ok(profile.skills.some((s) => s.name === 'Linux'));
  assert.ok(profile.experiences.some((ex) => ex.role.includes('Engenheiro DevOps') && ex.company.includes('Nuvem Exemplo')));
  assert.ok(profile.languages.some((lg) => lg.language === 'Espanhol' && lg.proficiency === 'Básico'));
  const obsProj = profile.personalProjects.find((p) => p.name.includes('Homelab Observability Stack'));
  assert.ok(obsProj);
  assert.equal(obsProj.url, 'https://github.com/rafaelexemplo/homelab-obs');
  assert.ok(obsProj.techStack.includes('Docker'));

  const cv = generateHonestTailoredCv(
    { title: 'SRE Observability Engineer', company: 'MetricsCorp', description: 'Buscamos SRE com Docker, Grafana e Prometheus.' },
    profile,
    'pt-BR'
  );
  assert.ok(cv.relevantProjects.length >= 1);
});

test('CV import leaves missing fields blank and does not dictionary-translate experience', () => {
  const db = new AppDatabase(':memory:');
  const profile = extractProfileFromCvText(
    `
    Lucas Exemplo
    lucas@exemplo.dev
    EXPERIÊNCIA PROFISSIONAL
    DevOps Engineer - Nimbus Exemplo (2024 - Atual)
    Automação de pipelines CI/CD com GitHub Actions e containerização de aplicações com Docker em ambientes em nuvem.
    PROJETOS PESSOAIS
    - Pipeline GitOps Local: Entrega contínua utilizando ArgoCD e Kubernetes.
    `,
    db
  );
  assert.equal(profile.name, 'Lucas Exemplo');
  assert.equal(profile.phone, '');
  assert.equal(profile.linkedin, '');
  assert.equal(profile.github, '');
  assert.equal(profile.personalProjects.length, 1);
  assert.equal(profile.personalProjects[0].url, '');
  assert.equal(profile.experiences[0].descriptionEn, '');

  // CV em inglês a partir de perfil só em PT: original + aviso, sem mistura silenciosa.
  const tailoredEn = generateHonestTailoredCv(
    { title: 'DevOps Engineer', company: 'GlobalScale', description: 'Looking for Docker, GitHub Actions, and ArgoCD.' },
    profile,
    'en'
  );
  assert.ok(tailoredEn.experienceBullets.some((b) => b.includes('Automação de pipelines CI/CD')));
  assert.ok(tailoredEn.honestAdjustmentsMade.some((a) => /without an English version/.test(a)));
  assert.equal(tailoredEn.projects[0].descriptionEn, 'Entrega contínua utilizando ArgoCD e Kubernetes.');
});
