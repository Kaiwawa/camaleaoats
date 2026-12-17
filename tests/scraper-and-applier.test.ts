import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AppDatabase } from '../src/db.ts';
import {
  buildSearchQueryFromProfile,
  collectRemoteDevOpsJobs,
  detectExplicitSeniority,
  filterCandidates,
  inferModality,
  ingestJobFromUrlOrText,
  isLocationEligible,
  isTitleRelevant,
  parseLinkedInGuestSearchHtml,
  pickJobicyTag,
  resolveSearchFilters,
  runAutoApplication
} from '../src/scraper-and-applier.ts';

test('collectRemoteDevOpsJobs populates remote DevOps/SRE jobs in PT-BR and EN and scores them', async () => {
  const db = new AppDatabase(':memory:');
  const fakeFetch = async (url: string | URL) => {
    const u = String(url);
    if (u.includes('seeMoreJobPostings/search')) {
      return new Response(
        `<li>
          <div class="base-card" data-entity-urn="urn:li:jobPosting:991122">
            <a class="base-card__full-link" href="https://empresa.gupy.io/jobs/991122"></a>
            <h3 class="base-search-card__title">Engenheiro DevOps Pleno (Remoto)</h3>
            <h4 class="base-search-card__subtitle"><a>CloudBrasil Gupy</a></h4>
            <span class="job-search-card__location">Brasil (Remoto)</span>
          </div>
        </li>`,
        { status: 200, headers: { 'content-type': 'text/html' } }
      );
    }
    if (u.includes('jobPosting/991122')) {
      return new Response(
        `<div class="show-more-less-html__markup">Vaga 100% remota na Gupy para Engenheiro DevOps Pleno com AWS SAA-C03, Docker, GitHub Actions, ArgoCD, Kubernetes YAML e Grafana.</div>`,
        { status: 200, headers: { 'content-type': 'text/html' } }
      );
    }
    return new Response(
      JSON.stringify({
        jobs: [
          {
            title: 'Remote DevOps Engineer (AWS / Docker / ArgoCD)',
            company_name: 'NuvemTech Global',
            url: 'https://nuvemtech.inhire.app/vagas/devops-remoto',
            candidate_required_location: 'Remote - Worldwide',
            description:
              'We are looking for a mid-level Remote DevOps Engineer with strong experience in AWS SAA-C03, Docker, GitHub Actions, ArgoCD, and Kubernetes YAML.'
          }
        ]
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    );
  };

  // Worldwide só entra com locationFilter:'global' explícito (o default é Brasil).
  const result = await collectRemoteDevOpsJobs(db, fakeFetch as unknown as typeof fetch, {
    seniorityFilter: 'pleno',
    workMode: 'remoto_br',
    locationFilter: 'global'
  });
  assert.ok(result.total >= 2);
  const jobs = db.listJobs();
  assert.ok(jobs.some((j) => j.company === 'NuvemTech Global' && j.language === 'en'));
  assert.ok(jobs.some((j) => j.platform === 'Gupy'));
});

test('runAutoApplication handles Gupy mode (Apresente-se + Profile update script) vs InHire/Portal mode (PDF upload)', async () => {
  const db = new AppDatabase(':memory:');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'camaleao-apply-'));

  // 1. Gupy job
  const gupyJob = await ingestJobFromUrlOrText(db, {
    title: 'DevOps / SRE Pleno (100% Remoto)',
    company: 'TechBrasil',
    url: 'https://techbrasil.gupy.io/jobs/98765',
    rawText: 'Vaga 100% remota na Gupy. Requisitos: AWS SAA-C03, Docker, GitHub Actions, ArgoCD, Kubernetes YAML e Grafana.'
  });
  assert.equal(gupyJob.platform, 'Gupy');

  const gupyOutcome = await runAutoApplication(db, gupyJob.id, { dryRun: true, outputDir: tmpDir });
  assert.equal(gupyOutcome.mode, 'gupy_apresentese');
  assert.equal(gupyOutcome.movedTo, 'em_processo');
  const gupyScript = fs.readFileSync(gupyOutcome.playwrightScriptPath, 'utf8');
  assert.match(gupyScript, /Apresente-se/i);
  assert.ok(gupyOutcome.gupyKit.apresenteseText.length > 100);

  // 2. InHire job (PDF Upload mode)
  const inhireJob = await ingestJobFromUrlOrText(db, {
    title: 'Cloud & DevOps Engineer (Remoto)',
    company: 'ScaleCloud',
    url: 'https://scalecloud.inhire.app/vagas/555',
    rawText: 'Vaga 100% remota. Requisitos: AWS, Docker, GitHub Actions, ArgoCD e Terraform.'
  });
  assert.equal(inhireJob.platform, 'InHire');

  const inhireOutcome = await runAutoApplication(db, inhireJob.id, { dryRun: true, outputDir: tmpDir });
  assert.equal(inhireOutcome.mode, 'pdf_upload');
  assert.equal(inhireOutcome.movedTo, 'em_processo');
  assert.ok(fs.existsSync(inhireOutcome.pdfPath));
  const inhireScript = fs.readFileSync(inhireOutcome.playwrightScriptPath, 'utf8');
  assert.match(inhireScript, /setInputFiles/);
});

test('parseLinkedInGuestSearchHtml extracts live job cards and buildSearchQueryFromProfile uses profile skills and seniority', () => {
  const db = new AppDatabase(':memory:');
  const profile = db.getProfile();
  const query = buildSearchQueryFromProfile(profile, 'pleno', 'remoto_br');
  assert.match(query.keywords, /DevOps/i);
  assert.equal(query.location, 'Brazil');
  assert.equal(query.remoteFilter, '2');

  const sampleLinkedInHtml = `
    <li>
      <div class="base-card" data-entity-urn="urn:li:jobPosting:4472438911">
        <a class="base-card__full-link" href="https://br.linkedin.com/jobs/view/devops-pleno-at-serasa-experian-4472438911?position=1"></a>
        <h3 class="base-search-card__title">DevOps Pleno (AWS / Docker)</h3>
        <h4 class="base-search-card__subtitle"><a>Serasa Experian</a></h4>
        <span class="job-search-card__location">São Paulo, Brasil (Remoto)</span>
      </div>
    </li>
  `;

  const parsed = parseLinkedInGuestSearchHtml(sampleLinkedInHtml);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].jobId, '4472438911');
  assert.equal(parsed[0].title, 'DevOps Pleno (AWS / Docker)');
  assert.equal(parsed[0].company, 'Serasa Experian');

  // Verify customQueryTitle directs the search independently of profile.titlePt, and locationFilter 'br' never fetches Worldwide boards
  const updatedProfile = db.updateProfileInfo({ titlePt: 'Site Reliability Engineer | Cloud' });
  const customQuery = buildSearchQueryFromProfile(updatedProfile, 'all', 'remoto_br', {
    customQueryTitle: 'Cloud Architect AWS',
    seniorities: ['junior', 'pleno'],
    locationFilter: 'global',
    workModes: ['remoto', 'hibrido'],
    datePosted: '7d'
  });
  assert.equal(customQuery.roleTitle, 'Cloud Architect AWS');
  assert.match(customQuery.keywords, /^Cloud Architect AWS Junior Pleno$/);
  assert.equal(customQuery.location, 'Worldwide');
  assert.equal(customQuery.remoteFilter, '2,3');
  assert.equal(customQuery.timePostedParam, 'r604800');
});

test('collectRemoteDevOpsJobs with locationFilter=br excludes Worldwide boards (Jobicy/Remotive) and uses customQueryTitle', async () => {
  const db = new AppDatabase(':memory:');
  const requestedUrls: string[] = [];
  const fakeBrFetch = async (url: string | URL) => {
    const u = String(url);
    requestedUrls.push(u);
    if (u.includes('seeMoreJobPostings/search')) {
      return new Response(
        `<li>
          <div class="base-card" data-entity-urn="urn:li:jobPosting:778899">
            <a class="base-card__full-link" href="https://br.linkedin.com/jobs/view/778899"></a>
            <h3 class="base-search-card__title">Analista Cloud AWS Pleno</h3>
            <h4 class="base-search-card__subtitle"><a>Empresa Paulista</a></h4>
            <span class="job-search-card__location">São Paulo, Brasil</span>
          </div>
        </li>`,
        { status: 200, headers: { 'content-type': 'text/html' } }
      );
    }
    if (u.includes('jobPosting/778899')) {
      return new Response(
        `<div class="show-more-less-html__markup">Vaga no Brasil com AWS, Docker, Terraform e Kubernetes.</div>`,
        { status: 200, headers: { 'content-type': 'text/html' } }
      );
    }
    if (u.includes('portal.api.gupy.io')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              name: 'Engenheiro Cloud AWS',
              companyName: 'BrasilCloud S.A.',
              jobUrl: 'https://brasilcloud.gupy.io/jobs/1234',
              city: 'São Paulo',
              state: 'SP',
              country: 'Brasil',
              workplaceType: 'remote',
              description: 'Atuação no Brasil com AWS, Docker, GitHub Actions e Kubernetes.'
            }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    throw new Error(`Unexpected Worldwide URL called during Brazil search: ${u}`);
  };

  const res = await collectRemoteDevOpsJobs(db, fakeBrFetch as unknown as typeof fetch, {
    customQueryTitle: 'Cloud AWS',
    locationFilter: 'br',
    workModes: ['remoto']
  });
  assert.equal(res.roleTitleUsed, 'Cloud AWS');
  assert.ok(res.added >= 1);
  assert.equal(requestedUrls.some((u) => u.includes('jobicy.com') || u.includes('remotive.com')), false);
  assert.equal(db.listJobs().some((j) => /worldwide/i.test(j.location)), false);
});



test('post-filter senior/remote/BR: only the relevant senior BR job is stored, filteredOut counts by reason, location is not fabricated', async () => {
  const db = new AppDatabase(':memory:');
  const card = (id: number, title: string, company: string, location: string) => `
    <li>
      <div class="base-card" data-entity-urn="urn:li:jobPosting:${id}">
        <a class="base-card__full-link" href="https://br.linkedin.com/jobs/view/${id}"></a>
        <h3 class="base-search-card__title">${title}</h3>
        <h4 class="base-search-card__subtitle"><a>${company}</a></h4>
        <span class="job-search-card__location">${location}</span>
      </div>
    </li>`;
  const descriptions: Record<string, string> = {
    '101': 'Vaga remota para atuar com APIs e microsserviços.',
    '102': 'Remote role building APIs.',
    '103': 'Vaga remota para atuar com APIs.',
    '104': 'Vaga remota para atuar com APIs.',
    '105': 'Vaga remota para atuar com APIs.'
  };
  const fakeFetch = async (url: string | URL) => {
    const u = String(url);
    if (u.includes('seeMoreJobPostings/search')) {
      return new Response(
        [
          card(101, 'Account Executive', 'VendasCorp', 'São Paulo, Brasil'),
          card(102, 'Senior Backend Developer', 'TorontoCorp', 'Toronto, ON'),
          card(103, 'Senior Backend Developer', 'BoaCorp', 'Brasil'),
          card(104, 'Desenvolvedor Backend Pleno', 'PlenoCorp', 'Remoto, Brasil'),
          card(105, 'Backend Developer', 'SemNivelCorp', 'Remoto, Brasil')
        ].join('\n'),
        { status: 200, headers: { 'content-type': 'text/html' } }
      );
    }
    const detail = u.match(/jobPosting\/(\d+)/);
    if (detail) {
      return new Response(`<div class="show-more-less-html__markup">${descriptions[detail[1]]}</div>`, {
        status: 200,
        headers: { 'content-type': 'text/html' }
      });
    }
    if (u.includes('portal.api.gupy.io')) {
      return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`Unexpected URL: ${u}`);
  };

  const result = await collectRemoteDevOpsJobs(db, fakeFetch as unknown as typeof fetch, {
    customQueryTitle: 'Backend Developer',
    seniorities: ['senior'],
    workModes: ['remoto'],
    locationFilter: 'br'
  });

  const jobs = db.listJobs();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].company, 'BoaCorp');
  // Location gravado exatamente como veio do card — sem "(Remoto)" fabricado.
  assert.equal(jobs[0].location, 'Brasil');
  assert.equal(result.added, 1);
  assert.equal(result.filteredOut.byReason.title, 1); // Account Executive
  assert.equal(result.filteredOut.byReason.location, 1); // Toronto, ON
  assert.equal(result.filteredOut.byReason.seniority, 2); // Pleno + sem marcador
  assert.equal(result.filteredOut.total, 4);
});

test('post-filter Gupy: on-site/mid-level job is discarded by modality in a remote/senior search', async () => {
  const db = new AppDatabase(':memory:');
  const fakeFetch = async (url: string | URL) => {
    const u = String(url);
    if (u.includes('seeMoreJobPostings/search')) {
      return new Response('<html><body>sem cards</body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
    }
    if (u.includes('portal.api.gupy.io')) {
      return new Response(
        JSON.stringify({
          data: [
            {
              name: 'Desenvolvedor Backend Pleno',
              careerPageName: 'PresencialCorp',
              jobUrl: 'https://presencial.gupy.io/jobs/1',
              city: 'São Paulo',
              state: 'SP',
              country: 'Brasil',
              workplaceType: 'on-site',
              isRemoteWork: false,
              description: 'Atuação presencial com APIs.'
            },
            {
              name: 'Desenvolvedor Backend Sênior',
              careerPageName: 'RemotaCorp',
              jobUrl: 'https://remota.gupy.io/jobs/2',
              city: 'Fortaleza',
              state: 'CE',
              country: 'Brasil',
              workplaceType: 'remote',
              isRemoteWork: true,
              description: 'Atuação remota com APIs.'
            },
            {
              name: 'Desenvolvedor Backend Sênior',
              careerPageName: 'EstrangeiraCorp',
              jobUrl: 'https://estrangeira.gupy.io/jobs/3',
              city: 'Toronto',
              state: 'ON',
              country: 'Canada',
              workplaceType: 'remote',
              isRemoteWork: true,
              description: 'Remote role building APIs.'
            }
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    throw new Error(`Unexpected URL: ${u}`);
  };

  const result = await collectRemoteDevOpsJobs(db, fakeFetch as unknown as typeof fetch, {
    customQueryTitle: 'Backend Developer',
    seniorities: ['senior'],
    workModes: ['remoto'],
    locationFilter: 'br'
  });

  const jobs = db.listJobs();
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].company, 'RemotaCorp');
  assert.equal(result.filteredOut.byReason.modality, 1); // presencial estruturado
  assert.equal(result.filteredOut.byReason.location, 1); // country Canada conferido
});

test('default location (no locationFilter) is BR: worldwide boards are not called and no fictional fallback is injected', async () => {
  const db = new AppDatabase(':memory:');
  const requestedUrls: string[] = [];
  const fakeFetch = async (url: string | URL) => {
    const u = String(url);
    requestedUrls.push(u);
    if (u.includes('seeMoreJobPostings/search')) {
      return new Response('<html><body>sem cards</body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
    }
    if (u.includes('portal.api.gupy.io')) {
      return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    throw new Error(`Unexpected worldwide URL in default BR search: ${u}`);
  };

  const result = await collectRemoteDevOpsJobs(db, fakeFetch as unknown as typeof fetch, {
    customQueryTitle: 'Backend Developer',
    workMode: 'remoto_br',
    datePosted: '7d'
  });

  assert.equal(requestedUrls.some((u) => u.includes('jobicy.com') || u.includes('remotive.com')), false);
  assert.ok(requestedUrls.some((u) => u.includes('portal.api.gupy.io')));
  // datePosted repassado ao LinkedIn como f_TPR.
  assert.ok(requestedUrls.some((u) => u.includes('f_TPR=r604800')));
  assert.ok(requestedUrls.some((u) => u.includes('geoId=106057199')));
  // Sem fallback fictício: nada encontrado = nada gravado.
  assert.equal(result.added, 0);
  assert.equal(result.total, 0);
  assert.equal(db.listJobs().length, 0);
  assert.ok(result.sourceSummary.some((line) => /Nenhuma vaga/.test(line)));
});

test('global search rejects single-foreign-country jobs (Canada/USA only) and keeps LatAm/Worldwide', async () => {
  const db = new AppDatabase(':memory:');
  const fakeFetch = async (url: string | URL) => {
    const u = String(url);
    if (u.includes('seeMoreJobPostings/search')) {
      return new Response('<html><body>sem cards</body></html>', { status: 200, headers: { 'content-type': 'text/html' } });
    }
    if (u.includes('jobicy.com')) {
      return new Response(JSON.stringify({ jobs: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (u.includes('remotive.com')) {
      const job = (title: string, company: string, location: string) => ({
        title,
        company_name: company,
        url: `https://example.com/jobs/${company}`,
        candidate_required_location: location,
        description: 'Remote backend role.'
      });
      return new Response(
        JSON.stringify({
          jobs: [
            job('Backend Developer', 'CanadaCorp', 'Canada only'),
            job('Backend Developer', 'UsaCorp', 'USA only'),
            job('Backend Developer', 'LatamCorp', 'Latin America'),
            job('Backend Developer', 'WorldCorp', 'Worldwide')
          ]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    }
    throw new Error(`Unexpected URL: ${u}`);
  };

  const result = await collectRemoteDevOpsJobs(db, fakeFetch as unknown as typeof fetch, {
    customQueryTitle: 'Backend Developer',
    workModes: ['remoto'],
    locationFilter: 'global'
  });

  const companies = db.listJobs().map((j) => j.company).sort();
  assert.deepEqual(companies, ['LatamCorp', 'WorldCorp']);
  assert.equal(result.filteredOut.byReason.location, 2);
});

test('filter predicates: seniority detection, synonyms, deny-list, modality and location evidence', () => {
  // Senioridade: sem marcador = desconhecido (null), nunca "pleno" inventado.
  assert.equal(detectExplicitSeniority('Backend Developer', 'Build APIs with the team.'), null);
  assert.equal(detectExplicitSeniority('Desenvolvedor Backend Sênior'), 'senior');
  assert.equal(detectExplicitSeniority('Backend Developer', 'Buscamos profissional pleno para APIs.'), 'pleno');
  // Título manda sobre a descrição.
  assert.equal(detectExplicitSeniority('Backend Developer Pleno', 'Trabalhe com engenheiros sênior.'), 'pleno');

  // resolveSearchFilters: default BR, worldwide só explícito, junior_pleno expandido.
  assert.equal(resolveSearchFilters({}).locationScope, 'br');
  assert.equal(resolveSearchFilters({ workMode: 'remoto_br' }).locationScope, 'br');
  assert.equal(resolveSearchFilters({ workMode: 'remoto_global' }).locationScope, 'global');
  assert.equal(resolveSearchFilters({ locationFilter: 'br', workMode: 'remoto_global' }).locationScope, 'br');
  assert.deepEqual([...resolveSearchFilters({ seniorities: ['junior_pleno'] }).seniorities].sort(), ['junior', 'pleno']);
  assert.equal(resolveSearchFilters({ seniorities: ['estagio', 'junior', 'pleno', 'senior', 'especialista'] }).seniorities.size, 0);
  assert.equal(resolveSearchFilters({ workModes: [] }).workModes.size, 0);
  assert.deepEqual([...resolveSearchFilters({ workMode: 'hibrido_sp' }).workModes], ['hibrido']);

  // Especialista não conta como sênior.
  const seniorOnly = { ...resolveSearchFilters({ seniorities: ['senior'], workModes: [] }), roleTitle: 'Backend Developer' };
  const { kept, filteredOut } = filterCandidates(
    [
      { title: 'Staff Backend Developer', company: 'A', url: 'https://example.com/1', location: 'Brasil', description: 'Remoto.' },
      { title: 'Senior Backend Developer', company: 'B', url: 'https://example.com/2', location: 'Brasil', description: 'Remoto.' }
    ],
    seniorOnly
  );
  assert.deepEqual(kept.map((c) => c.company), ['B']);
  assert.equal(filteredOut.byReason.seniority, 1);

  // Relevância de título com sinônimos PT↔EN e deny-list não-engenharia.
  assert.equal(isTitleRelevant('Engenheiro de Software', 'Software Engineer'), true);
  assert.equal(isTitleRelevant('Analista de Dados', 'Data Analyst'), true);
  assert.equal(isTitleRelevant('Account Executive', 'Backend Developer'), false);
  assert.equal(isTitleRelevant('Customer Service Representative', 'Backend Developer'), false);
  assert.equal(isTitleRelevant('Sales Engineer', 'Sales Engineer'), true); // função buscada é a própria
  assert.equal(isTitleRelevant('Backend Developer', 'Frontend Developer'), true); // metade dos tokens-núcleo
  assert.equal(isTitleRelevant('Product Manager', 'Backend Developer'), false);

  // Modalidade: estruturada > texto > evidência fraca > unknown.
  assert.equal(inferModality({ title: 'Dev', location: 'São Paulo', description: '', structuredModality: 'presencial' }), 'presencial');
  assert.equal(inferModality({ title: 'Dev (Híbrido)', location: 'São Paulo, Brasil', description: '' }), 'hibrido');
  assert.equal(inferModality({ title: 'Dev', location: 'Brasil', description: '', weakModality: 'remoto' }), 'remoto');
  assert.equal(inferModality({ title: 'Dev', location: 'Brasil', description: 'Atuação com APIs.' }), 'unknown');

  // Localização: desconhecido só com evidência da fonte; país-único estrangeiro fora do global.
  assert.equal(isLocationEligible('Remoto', 'br'), false);
  assert.equal(isLocationEligible('Remoto', 'br', { source: 'gupy', country: 'Brasil' }), true);
  assert.equal(isLocationEligible('Remoto', 'br', { source: 'gupy', country: 'Canada' }), false);
  assert.equal(isLocationEligible('Remoto', 'br', { source: 'linkedin', brGeoFiltered: true }), true);
  assert.equal(isLocationEligible('Austin, Texas', 'br'), false);
  assert.equal(isLocationEligible('São Paulo, SP', 'br'), true);
  assert.equal(isLocationEligible('Worldwide', 'br'), false);
  assert.equal(isLocationEligible('Europe only', 'global'), false);
  assert.equal(isLocationEligible('Latin America', 'global'), true);
  assert.equal(isLocationEligible('100% Remote (USA)', 'global'), false);
  assert.equal(isLocationEligible('100% Remote', 'global'), true);

  // Tag do Jobicy: token distintivo, não a primeira palavra.
  assert.equal(pickJobicyTag('Tech Lead Backend'), 'backend');
  assert.equal(pickJobicyTag('Analista Cloud'), 'cloud');
});
