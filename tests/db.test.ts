import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AppDatabase } from '../src/db.ts';

test('seed is neutral by default: no author/demo skills, certifications or projects', () => {
  const db = new AppDatabase(':memory:');
  const profile = db.getProfile();
  assert.equal(profile.name, 'Seu Nome');
  assert.equal(profile.titlePt, '');
  assert.equal(profile.baseSummaryPt, '');
  assert.deepEqual(profile.skills, []);
  assert.deepEqual(profile.certificationItems, []);
  assert.deepEqual(profile.personalProjects, []);
  assert.deepEqual(profile.experiences, []);
  assert.deepEqual(profile.languages, []);
  assert.deepEqual(profile.educations, []);
});

test('demo seed only with CAMALEAO_SEED_DEMO=1 initializes bilingual DevOps profile', () => {
  process.env.CAMALEAO_SEED_DEMO = '1';
  try {
    const db = new AppDatabase(':memory:');
    const profile = db.getProfile();
  assert.ok(profile.certifications.includes('AWS Certified Solutions Architect - Associate (SAA-C03)'));
  const docker = profile.skills.find((s) => s.name === 'Docker');
  const k8s = profile.skills.find((s) => s.name === 'Kubernetes');
  assert.equal(docker?.level, 'solid');
  assert.equal(k8s?.level, 'evolving');
  assert.match(k8s?.honestFramingPt ?? '', /YAML/i);
    assert.match(k8s?.honestFramingEn ?? '', /YAML/i);
    // Keywords do demo sem ferramentas vizinhas (match falso).
    const gh = profile.skills.find((s) => s.name === 'Git & GitHub Actions');
    assert.ok(!gh?.keywords.includes('gitlab ci'));
    assert.ok(!k8s?.keywords.includes('eks'));
  } finally {
    delete process.env.CAMALEAO_SEED_DEMO;
  }
});

test('clearPlaceholder* removes only exact seed rows and preserves edited data', () => {
  process.env.CAMALEAO_SEED_DEMO = '1';
  try {
    const db = new AppDatabase(':memory:');
    const docker = db.getProfile().skills.find((s) => s.name === 'Docker')!;
    db.evolveSkill(docker.id, { honestFramingPt: 'Framing editado pelo usuário para Docker.' });
    db.clearPlaceholderSkills();
    db.clearPlaceholderCertifications();
    db.clearPlaceholderLanguages();
    db.clearPlaceholderProfileInfo();
    const profile = db.getProfile();
    assert.deepEqual(profile.skills.map((s) => s.name), ['Docker'], 'skill editada preservada, placeholders removidos');
    assert.equal(profile.certificationItems.length, 0);
    assert.equal(profile.languages.length, 0);
    assert.equal(profile.name, '');
    assert.equal(profile.titlePt, '');
    assert.equal(profile.baseSummaryPt, '');
  } finally {
    delete process.env.CAMALEAO_SEED_DEMO;
  }
});

test('evolving skills recalculates targetSeniority upward in PT-BR and EN (demo seed)', () => {
  process.env.CAMALEAO_SEED_DEMO = '1';
  try {
  const db = new AppDatabase(':memory:');
  const before = db.getProfile();
  assert.equal(before.targetSeniority, 'Júnior Avançado / Pleno');

  const k8s = before.skills.find((s) => s.name === 'Kubernetes')!;
  const terraform = before.skills.find((s) => s.name === 'Terraform')!;
  db.evolveSkill(k8s.id, {
    level: 'solid',
    honestFramingPt: 'Administração de clusters Kubernetes, Helm e GitOps com ArgoCD',
    honestFramingEn: 'Kubernetes cluster administration, Helm and GitOps with ArgoCD'
  });
  const after = db.evolveSkill(terraform.id, {
    level: 'solid',
    honestFramingPt: 'Módulos Terraform em produção multi-ambiente',
    honestFramingEn: 'Production multi-environment Terraform modules'
  });
  assert.equal(after.targetSeniority, 'Pleno / Sênior Inicial');
  assert.equal(after.targetSeniorityEn, 'Mid-Level / Early Senior');
  } finally {
    delete process.env.CAMALEAO_SEED_DEMO;
  }
});

test('test_upsert_job_deduplicates_and_preserves_kanban_status', () => {
  const db = new AppDatabase(':memory:');
  const created = db.upsertJob({
    title: 'DevOps Engineer Remoto',
    company: 'CloudCorp',
    url: 'https://empresa.inhire.app/vagas/123',
    platform: 'InHire',
    location: '100% Remoto',
    description: 'Vaga com AWS, Docker, ArgoCD e Kubernetes YAML.'
  });
  db.moveJob(created.id, 'em_processo');
  db.updateRecruiterTracker(created.id, { recruiterName: 'Ana RH', recruiterStatus: 'aguardando_aceite' });

  const duplicate = db.upsertJob({
    title: 'DevOps Engineer Remoto',
    company: 'CloudCorp',
    url: 'https://empresa.inhire.app/vagas/123',
    platform: 'InHire',
    location: '100% Remoto',
    description: 'Vaga atualizada com AWS, Docker, ArgoCD e Kubernetes YAML.'
  });

  assert.equal(duplicate.id, created.id);
  assert.equal(duplicate.status, 'em_processo');
  assert.equal(duplicate.recruiterStatus, 'aguardando_aceite');
  assert.equal(db.listJobs().length, 1);
  assert.equal(created.matchScore, 0, 'sem análise, score não é inventado');
});

test('moving job to ruins never penalizes tech stack and moving out of ruins clears penalties', () => {
  const db = new AppDatabase(':memory:');
  const job = db.upsertJob({
    title: 'Especialista DevOps Sênior Presencial (AWS / Docker / Kubernetes)',
    company: 'LegacyBank',
    url: 'https://gupy.io/job/999',
    platform: 'Gupy',
    location: 'Híbrido São Paulo',
    description: 'Trabalho híbrido presencial exigindo AWS, Docker, Kubernetes, Java legado e Windows Server.'
  });
  db.moveJob(job.id, 'ruins', 'Híbrido / Presencial');
  const weights = db.getPreferenceWeights();
  assert.ok((weights['hibrido'] ?? 0) < 0 || (weights['presencial'] ?? 0) < 0);
  // Tech stack must NEVER be penalized when a job is moved to Vagas Ruins
  assert.equal(weights['aws'], undefined);
  assert.equal(weights['docker'], undefined);
  assert.equal(weights['kubernetes'], undefined);

  // Removing the job from Vagas Ruins (moving back to abertas) clears the penalty completely
  db.moveJob(job.id, 'abertas', '');
  const clearedWeights = db.getPreferenceWeights();
  assert.equal(Object.keys(clearedWeights).length, 0);
});

test('separates certifications (without seniority level), educations, personal projects, settings and agent MDs', () => {
  process.env.CAMALEAO_SEED_DEMO = '1';
  try {
  const db = new AppDatabase(':memory:');
  db.addCertification({
    name: 'HashiCorp Certified: Terraform Associate',
    code: 'TA-003',
    issuer: 'HashiCorp',
    year: 'Vence em 2028'
  });
  db.addEducation({
    course: 'Análise e Desenvolvimento de Sistemas',
    institution: 'FIAP',
    degree: 'Tecnólogo (Graduação)',
    status: 'Concluído',
    year: '2024'
  });
  db.addPersonalProject({
    name: 'Homelab GitOps Cluster',
    techStack: ['Kubernetes', 'Kind', 'ArgoCD', 'Docker'],
    descriptionPt: 'Cluster Kubernetes local provisionado com Kind e entrega contínua via ArgoCD.',
    descriptionEn: 'Local Kubernetes cluster provisioned with Kind and GitOps continuous delivery via ArgoCD.'
  });

  const profile = db.getProfile();
  const tfCert = profile.certificationItems.find((c) => c.name.includes('Terraform Associate'));
  assert.ok(tfCert);
  assert.equal(tfCert.code, 'TA-003');
  assert.equal(tfCert.year, '2028');
  assert.equal('level' in (tfCert as unknown as Record<string, unknown>), false);

  const dockerSkill = profile.skills.find((s) => s.name === 'Docker')!;
  const afterSkillEdit = db.evolveSkill(dockerSkill.id, {
    name: 'Docker & Containerd',
    category: 'Containers & Runtime',
    level: 'solid',
    honestFramingPt: 'Criação de imagens Docker multi-stage e runtime Containerd.'
  });
  const editedSkill = afterSkillEdit.skills.find((s) => s.id === dockerSkill.id);
  assert.equal(editedSkill?.name, 'Docker & Containerd');
  assert.equal(editedSkill?.category, 'Containers & Runtime');
  assert.ok(profile.educations.some((e) => e.institution === 'FIAP'));
  assert.ok(profile.personalProjects.some((p) => p.name === 'Homelab GitOps Cluster'));

  const agents = db.listAgentPrompts();
  assert.ok(agents.some((a) => a.slug === 'cv-adapter.md'));
  db.updateAgentPrompt('cv-adapter.md', '# Custom Agent Rule\nNever hallucinate.');
  assert.equal(
    db.listAgentPrompts().find((a) => a.slug === 'cv-adapter.md')?.content,
    '# Custom Agent Rule\nNever hallucinate.'
  );

  const settings = db.updateSettings({ aiProvider: 'openai', apiKey: 'sk-test-123', theme: 'light' });
  assert.equal(settings.aiProvider, 'openai');
  assert.equal(settings.theme, 'light');
  } finally {
    delete process.env.CAMALEAO_SEED_DEMO;
  }
});

