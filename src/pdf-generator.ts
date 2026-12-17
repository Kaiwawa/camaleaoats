import type { Profile, TailoredCv } from './types.ts';

function encodePdfWinAnsiString(input: string): string {
  const sanitized = input
    .replace(/[—–]/g, '-')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/•/g, '-');

  let out = '';
  for (let i = 0; i < sanitized.length; i++) {
    const code = sanitized.charCodeAt(i);
    if (code === 0x28 || code === 0x29 || code === 0x5c) {
      out += '\\' + sanitized[i];
    } else if (code >= 32 && code <= 126) {
      out += sanitized[i];
    } else if (code >= 160 && code <= 255) {
      out += '\\' + code.toString(8).padStart(3, '0');
    } else {
      out += ' ';
    }
  }
  return out;
}

function wrapText(text: string, maxChars = 88): string[] {
  const words = text
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((w) => {
      // Palavra maior que a linha é quebrada, nunca cortada.
      if (w.length <= maxChars) return [w];
      const chunks: string[] = [];
      for (let i = 0; i < w.length; i += maxChars) chunks.push(w.slice(i, i + maxChars));
      return chunks;
    });
  const lines: string[] = [];
  let current = '';

  for (const w of words) {
    if (!current) {
      current = w;
    } else if (current.length + 1 + w.length <= maxChars) {
      current += ' ' + w;
    } else {
      lines.push(current);
      current = w;
    }
  }
  if (current) lines.push(current);
  return lines;
}

interface PdfLine {
  text: string;
  font: 'F1' | 'F2';
  size: number;
  spacingBefore?: number;
}

const HEADINGS = {
  'pt-BR': {
    summary: 'RESUMO PROFISSIONAL',
    experience: 'EXPERIÊNCIA PROFISSIONAL',
    skills: 'COMPETÊNCIAS TÉCNICAS',
    projects: 'PROJETOS',
    certifications: 'CERTIFICAÇÕES',
    education: 'FORMAÇÃO ACADÊMICA',
    languages: 'IDIOMAS',
    keywords: 'PALAVRAS-CHAVE'
  },
  en: {
    summary: 'PROFESSIONAL SUMMARY',
    experience: 'PROFESSIONAL EXPERIENCE',
    skills: 'TECHNICAL SKILLS',
    projects: 'PROJECTS',
    certifications: 'CERTIFICATIONS',
    education: 'EDUCATION',
    languages: 'LANGUAGES',
    keywords: 'KEYWORDS'
  }
} as const;

export function generateAtsPdfBuffer(cv: TailoredCv, profile: Profile): Buffer {
  const isEn = cv.language === 'en';
  const headings = HEADINGS[cv.language];
  const lines: PdfLine[] = [];

  const pushWrapped = (text: string, font: 'F1' | 'F2', size: number, spacingBefore: number) => {
    wrapText(text, 90).forEach((lineText, idx) => {
      lines.push({
        text: idx === 0 ? lineText : `  ${lineText}`,
        font,
        size,
        spacingBefore: idx === 0 ? spacingBefore : 1.5
      });
    });
  };
  const pushHeading = (text: string) => {
    lines.push({ text, font: 'F2', size: 11, spacingBefore: 12 });
  };

  // Cabeçalho: só partes presentes, sem "|" pendurado nem placeholder.
  if (profile.name?.trim()) {
    lines.push({ text: profile.name.trim().toUpperCase(), font: 'F2', size: 15, spacingBefore: 0 });
  }
  const title = (isEn ? profile.titleEn || profile.titlePt : profile.titlePt || profile.titleEn)?.trim();
  if (title) {
    lines.push({ text: title, font: 'F2', size: 11, spacingBefore: 4 });
  }
  const location = (isEn ? profile.locationEn || profile.locationPt : profile.locationPt || profile.locationEn)?.trim();
  const contactParts = [location, profile.email?.trim(), profile.phone?.trim()].filter(Boolean);
  if (contactParts.length) {
    lines.push({ text: contactParts.join(' | '), font: 'F1', size: 9, spacingBefore: 3 });
  }
  const linkParts = [profile.linkedin?.trim(), profile.github?.trim()].filter(Boolean);
  if (linkParts.length) {
    lines.push({ text: linkParts.join(' | '), font: 'F1', size: 9, spacingBefore: 2 });
  }

  if (cv.summary?.trim()) {
    pushHeading(headings.summary);
    pushWrapped(cv.summary, 'F1', 9.5, 2);
  }

  // Experiência e skills em seções separadas.
  const experienceEntries =
    cv.experienceEntries && cv.experienceEntries.length > 0
      ? cv.experienceEntries
      : (cv.experienceBullets || []).map((bullet) => ({ header: '', description: bullet }));
  if (experienceEntries.length > 0) {
    pushHeading(headings.experience);
    for (const entry of experienceEntries) {
      if (entry.header) pushWrapped(entry.header, 'F2', 9.5, 5);
      if (entry.description) pushWrapped(entry.description, 'F1', 9.5, entry.header ? 1.5 : 4);
    }
  }

  if (cv.orderedSkills && cv.orderedSkills.length > 0) {
    pushHeading(headings.skills);
    for (const skill of cv.orderedSkills) {
      pushWrapped(skill.framing ? `- ${skill.name}: ${skill.framing}` : `- ${skill.name}`, 'F1', 9.5, 3);
    }
  }

  // Todos os projetos (relevantes primeiro, ordem do motor), com URL.
  const projects = cv.projects && cv.projects.length > 0 ? cv.projects : cv.relevantProjects || [];
  if (projects.length > 0) {
    pushHeading(headings.projects);
    for (const proj of projects) {
      const projDesc = (isEn ? proj.descriptionEn || proj.descriptionPt : proj.descriptionPt || proj.descriptionEn) || '';
      const stackPart = proj.techStack && proj.techStack.length ? ` (${proj.techStack.join(', ')})` : '';
      pushWrapped(`- ${proj.name}${stackPart}${projDesc ? `: ${projDesc}` : ''}`, 'F1', 9.5, 4);
      if (proj.url?.trim()) {
        pushWrapped(proj.url.trim(), 'F1', 9, 1.5);
      }
    }
  }

  // Seções condicionais ao conteúdo: sem certificação, sem título vazio.
  if (cv.certifications && cv.certifications.length > 0) {
    pushHeading(headings.certifications);
    for (const cert of cv.certifications) {
      pushWrapped(`- ${cert}`, 'F2', 9.5, 2);
    }
  }

  if (cv.educations && cv.educations.length > 0) {
    pushHeading(headings.education);
    for (const edu of cv.educations) {
      const main = [edu.degree, edu.course].filter(Boolean).join(': ');
      const eduText = `- ${[main, edu.institution].filter(Boolean).join(' - ')}${edu.year ? ` (${edu.year})` : ''}${edu.status ? ` [${edu.status}]` : ''}`;
      pushWrapped(eduText, 'F1', 9.5, 2);
    }
  }

  const languages = cv.languages && cv.languages.length > 0 ? cv.languages : profile.languages || [];
  if (languages.length > 0) {
    pushHeading(headings.languages);
    for (const item of languages) {
      pushWrapped(item.proficiency ? `- ${item.language}: ${item.proficiency}` : `- ${item.language}`, 'F1', 9.5, 2);
    }
  }

  // Keywords finais: só skills que casaram com a vaga.
  const keywords = cv.matchedSkills ?? cv.gupyKit?.skillsTagsToAdd ?? [];
  if (keywords.length > 0) {
    pushHeading(headings.keywords);
    pushWrapped(keywords.join(' | '), 'F1', 9, 2);
  }

  // Paginação real: nenhuma linha é truncada silenciosamente.
  const PAGE_TOP = 795;
  const PAGE_BOTTOM = 45;
  const pages: PdfLine[][] = [[]];
  let y = PAGE_TOP;
  for (const line of lines) {
    const delta = (line.spacingBefore ?? 2) + line.size + 2;
    if (y - delta < PAGE_BOTTOM && pages[pages.length - 1].length > 0) {
      pages.push([]);
      y = PAGE_TOP;
    }
    pages[pages.length - 1].push(line);
    y -= delta;
  }

  const pageStreams = pages.map((pageLines) => {
    const ops: string[] = ['BT'];
    let pageY = PAGE_TOP;
    for (const line of pageLines) {
      pageY -= (line.spacingBefore ?? 2) + line.size + 2;
      const encoded = encodePdfWinAnsiString(line.text);
      ops.push(`/${line.font} ${line.size} Tf`);
      ops.push(`1 0 0 1 45 ${pageY.toFixed(1)} Tm`);
      ops.push(`(${encoded}) Tj`);
    }
    ops.push('ET');
    return ops.join('\n');
  });

  // Objetos: 1 catálogo, 2 páginas, 3/4 fontes, depois página+conteúdo por página.
  const pageObjectIds = pages.map((_, i) => 5 + i * 2);
  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj',
    `2 0 obj\n<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>\nendobj`,
    '3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj'
  ];
  pages.forEach((_, i) => {
    const pageId = pageObjectIds[i];
    const contentId = pageId + 1;
    const streamContent = pageStreams[i];
    objects.push(
      `${pageId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >>\nendobj`
    );
    objects.push(
      `${contentId} 0 obj\n<< /Length ${Buffer.byteLength(streamContent, 'latin1')} >>\nstream\n${streamContent}\nendstream\nendobj`
    );
  });

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];

  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'latin1'));
    pdf += obj + '\n';
  }

  const xrefStart = Buffer.byteLength(pdf, 'latin1');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }

  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  return Buffer.from(pdf, 'latin1');
}
