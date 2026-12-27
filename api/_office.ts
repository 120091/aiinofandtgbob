export interface SlideSpec {
  title: string;
  bullets: string[];
  notes?: string;
}

function decodeXmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, dec) => String.fromCharCode(Number(dec)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function sortSlidePaths(paths: string[]): string[] {
  return [...paths].sort((a, b) => {
    const numA = Number(a.match(/slide(\d+)\.xml$/i)?.[1] ?? 0);
    const numB = Number(b.match(/slide(\d+)\.xml$/i)?.[1] ?? 0);
    return numA - numB;
  });
}

export function extractTextFromXmlRuns(xml: string, tagName: 'a:t' | 'w:t'): string {
  const regex = new RegExp(`<${tagName}[^>]*>([\\s\\S]*?)</${tagName}>`, 'g');
  const parts: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(xml)) !== null) {
    const cleaned = decodeXmlEntities(match[1]).trim();
    if (cleaned) parts.push(cleaned);
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

async function loadJSZip() {
  const mod = await import('jszip');
  return (mod.default ?? mod) as typeof import('jszip');
}

async function loadPptxGenJS() {
  const mod = await import('pptxgenjs');
  return (mod.default ?? mod) as unknown as new () => InstanceType<typeof import('pptxgenjs').default>;
}

export async function extractTextFromPptx(buffer: Buffer): Promise<string> {
  const JSZip = await loadJSZip();
  const zip = await JSZip.loadAsync(buffer);
  const slidePaths = sortSlidePaths(
    Object.keys(zip.files).filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name)),
  );
  if (slidePaths.length === 0) {
    throw new Error('Внутри PPTX не найдены слайды.');
  }

  const sections: string[] = [];
  for (let i = 0; i < slidePaths.length; i += 1) {
    const xml = await zip.files[slidePaths[i]].async('string');
    const text = extractTextFromXmlRuns(xml, 'a:t');
    if (text) {
      sections.push(`Слайд ${i + 1}: ${text}`);
    }
  }
  return sections.join('\n\n').slice(0, 16000);
}

export async function extractTextFromDocx(buffer: Buffer): Promise<string> {
  const JSZip = await loadJSZip();
  const zip = await JSZip.loadAsync(buffer);
  const docFile = zip.files['word/document.xml'];
  if (!docFile) {
    throw new Error('Внутри DOCX не найден основной текст.');
  }
  const xml = await docFile.async('string');
  const paragraphs = xml.split(/<\/w:p>/i);
  const lines: string[] = [];
  for (const para of paragraphs) {
    const text = extractTextFromXmlRuns(para, 'w:t');
    if (text) lines.push(text);
  }
  return lines.join('\n').slice(0, 16000);
}

export function parseSlideOutline(rawText: string, fallbackTitle: string): SlideSpec[] {
  const trimmed = rawText.trim();
  const jsonStart = trimmed.indexOf('{');
  const jsonEnd = trimmed.lastIndexOf('}');
  if (jsonStart >= 0 && jsonEnd > jsonStart) {
    try {
      const parsed = JSON.parse(trimmed.slice(jsonStart, jsonEnd + 1)) as {
        slides?: Array<{ title?: string; bullets?: unknown; notes?: string }>;
      };
      if (Array.isArray(parsed.slides) && parsed.slides.length > 0) {
        const cleanSlides = parsed.slides
          .slice(0, 10)
          .map((slide, idx) => ({
            title: String(slide.title || `Слайд ${idx + 1}`).trim().slice(0, 90),
            bullets: Array.isArray(slide.bullets)
              ? slide.bullets
                  .map((b) => String(b).trim().slice(0, 180))
                  .filter(Boolean)
                  .slice(0, 6)
              : [],
            notes: slide.notes ? String(slide.notes).trim().slice(0, 400) : undefined,
          }))
          .filter((s) => s.title.length > 0);
        if (cleanSlides.length > 0) return cleanSlides;
      }
    } catch {
      // Fallback to text parsing below
    }
  }

  const blocks = trimmed
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean)
    .slice(0, 8);

  if (blocks.length === 0) {
    return [{ title: fallbackTitle.slice(0, 80), bullets: ['Сводка сформирована советом моделей'] }];
  }

  return blocks.map((block, idx) => {
    const lines = block
      .split('\n')
      .map((l) => l.replace(/^#+\s*/, '').replace(/^[-*•\d.)]+\s*/, '').trim())
      .filter(Boolean);
    return {
      title: (lines[0] || `Пункт ${idx + 1}`).slice(0, 90),
      bullets: lines.slice(1, 6).map((l) => l.slice(0, 180)),
    };
  });
}

export async function buildPptxBuffer(deckTitle: string, slides: SlideSpec[]): Promise<Buffer> {
  const PptxGenJS = await loadPptxGenJS();
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.author = 'Консилиум AI';
  pptx.title = deckTitle.slice(0, 120);

  // Title slide
  const cover = pptx.addSlide();
  cover.background = { color: '0F172A' };
  cover.addShape(pptx.ShapeType.rect, {
    x: 0.8,
    y: 1.9,
    w: 1.4,
    h: 0.08,
    fill: { color: '38BDF8' },
  });
  cover.addText(deckTitle.slice(0, 100), {
    x: 0.8,
    y: 2.2,
    w: 11.4,
    h: 1.8,
    fontFace: 'Arial',
    fontSize: 38,
    bold: true,
    color: 'FFFFFF',
    valign: 'top',
  });
  cover.addText('Собрано консилиумом моделей: Gemini · Groq · Mistral · NVIDIA', {
    x: 0.8,
    y: 4.5,
    w: 11.0,
    h: 0.6,
    fontFace: 'Arial',
    fontSize: 16,
    color: '94A3B8',
  });

  // Content slides
  slides.slice(0, 10).forEach((spec, idx) => {
    const slide = pptx.addSlide();
    slide.background = { color: 'F8FAFC' };
    slide.addShape(pptx.ShapeType.rect, {
      x: 0,
      y: 0,
      w: 13.333,
      h: 0.12,
      fill: { color: '0F4C81' },
    });
    slide.addText(`${String(idx + 1).padStart(2, '0')}  ·  ${spec.title}`, {
      x: 0.8,
      y: 0.65,
      w: 11.7,
      h: 0.85,
      fontFace: 'Arial',
      fontSize: 24,
      bold: true,
      color: '0F172A',
    });

    const items =
      spec.bullets.length > 0 ? spec.bullets : ['Ключевой тезис раскрыт в заметках спикера.'];
    slide.addText(
      items.map((text) => ({
        text,
        options: {
          bullet: { code: '2022', color: '0F4C81' },
          breakLine: true,
          fontSize: 18,
          color: '1E293B',
          paraSpaceAfter: 12,
        },
      })),
      {
        x: 0.9,
        y: 1.75,
        w: 11.4,
        h: 4.8,
        fontFace: 'Arial',
        valign: 'top',
      },
    );

    if (spec.notes) {
      slide.addNotes(spec.notes);
    }
  });

  const output = (await pptx.write({ outputType: 'nodebuffer' })) as Buffer;
  return Buffer.from(output);
}
