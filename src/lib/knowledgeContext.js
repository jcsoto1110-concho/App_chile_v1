// Utilidad de recuperación de contexto relevante (RAG ligero en cliente)
// Evita exceder el límite de tokens de OpenAI cuando hay múltiples documentos grandes.

const STOPWORDS = new Set([
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'al', 'a',
  'en', 'y', 'o', 'u', 'e', 'que', 'con', 'por', 'para', 'sin', 'sobre', 'entre',
  'se', 'su', 'sus', 'es', 'son', 'ser', 'esta', 'estan', 'este', 'esta', 'estos',
  'estas', 'como', 'mas', 'pero', 'si', 'no', 'me', 'te', 'le', 'nos', 'les', 'lo',
  'mi', 'tu', 'muy', 'ya', 'hay', 'cual', 'cuales', 'quien', 'cuando', 'donde',
  'porque', 'como', 'que', 'todo', 'toda', 'todos', 'todas', 'uno', 'dos', 'tres',
  'hacer', 'hace', 'puede', 'puedo', 'debe', 'debo', 'tengo', 'tiene', 'tienen',
  'hola', 'gracias', 'favor', 'ayuda', 'necesito', 'quiero', 'saber', 'dime'
]);

function normalizeText(str = '') {
  return String(str)
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function cleanDocumentContent(content = '') {
  return String(content)
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractKeywords(query = '') {
  const normalized = normalizeText(query);
  const rawTokens = normalized.split(/[^a-z0-9]+/).filter(Boolean);
  const keywords = new Set();

  for (const token of rawTokens) {
    if (token.length < 3 || STOPWORDS.has(token)) continue;
    keywords.add(token);
    // Raíz simple para plurales en español (ej: ventas -> venta, cajas -> caja)
    if (token.length >= 5 && token.endsWith('es')) {
      keywords.add(token.slice(0, -2));
    } else if (token.length >= 4 && token.endsWith('s')) {
      keywords.add(token.slice(0, -1));
    }
  }

  return Array.from(keywords);
}

function splitIntoChunks(text, chunkSize = 1800, overlap = 200) {
  if (!text) return [];
  if (text.length <= chunkSize) return [text];

  const chunks = [];
  let start = 0;

  while (start < text.length) {
    let end = Math.min(start + chunkSize, text.length);

    if (end < text.length) {
      // Buscar un corte limpio (salto de línea o punto) cerca del final del fragmento
      const minCut = start + Math.floor(chunkSize * 0.65);
      const lastNewline = text.lastIndexOf('\n', end);
      const lastPeriod = text.lastIndexOf('. ', end);
      const bestCut = Math.max(lastNewline, lastPeriod);

      if (bestCut >= minCut) {
        end = bestCut + 1;
      }
    }

    const slice = text.slice(start, end).trim();
    if (slice) chunks.push(slice);

    if (end >= text.length) break;
    start = Math.max(end - overlap, start + 1);
  }

  return chunks;
}

function countOccurrences(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  let idx = 0;
  while ((idx = haystack.indexOf(needle, idx)) !== -1) {
    count++;
    idx += needle.length;
    if (count >= 6) break;
  }
  return count;
}

/**
 * Construye un contexto de Base de Conocimiento acotado en caracteres y priorizado
 * por relevancia respecto a `query`.
 */
export function buildKnowledgeContext(docs, query = '', options = {}) {
  const {
    maxChars = 36000,
    chunkSize = 1800,
    overlap = 200
  } = options;

  if (!Array.isArray(docs) || docs.length === 0) return '';

  const cleanedDocs = docs
    .map((doc, docIndex) => ({
      docIndex,
      title: doc.title || `Documento ${docIndex + 1}`,
      content: cleanDocumentContent(doc.content || '')
    }))
    .filter(doc => doc.content.length > 0);

  if (cleanedDocs.length === 0) return '';

  const titlesHeader =
    'DOCUMENTOS DISPONIBLES EN LA BASE DE CONOCIMIENTO:\n' +
    cleanedDocs.map(d => `- ${d.title}`).join('\n') +
    '\n\n';

  // Si toda la base de conocimiento cabe dentro del presupuesto, enviarla completa
  const totalContentChars = cleanedDocs.reduce((acc, d) => acc + d.title.length + d.content.length + 32, 0);
  if (titlesHeader.length + totalContentChars <= maxChars) {
    const full = cleanedDocs
      .map(d => `--- Documento: ${d.title} ---\n${d.content}`)
      .join('\n\n');
    return `${titlesHeader}${full}`.slice(0, maxChars);
  }

  // Cuando supera el presupuesto, fragmentar y rankear por relevancia
  const keywords = extractKeywords(query);
  const normalizedQuery = normalizeText(query).trim();
  const allChunks = [];

  for (const doc of cleanedDocs) {
    const normTitle = normalizeText(doc.title);
    let titleScore = 0;

    for (const kw of keywords) {
      if (normTitle.includes(kw)) {
        titleScore += 8;
      }
    }
    if (normalizedQuery.length >= 4 && normTitle.includes(normalizedQuery)) {
      titleScore += 14;
    }

    const chunks = splitIntoChunks(doc.content, chunkSize, overlap);
    chunks.forEach((text, chunkIndex) => {
      const normChunk = normalizeText(text);
      let bodyScore = 0;
      let distinctHits = 0;

      for (const kw of keywords) {
        const hits = countOccurrences(normChunk, kw);
        if (hits > 0) {
          distinctHits++;
          bodyScore += 4 + Math.min(hits, 5) * 0.8;
        }
      }

      if (normalizedQuery.length >= 4 && normChunk.includes(normalizedQuery)) {
        bodyScore += 12;
      }

      // Pequeño bonus a los primeros fragmentos del documento (introducción / índice)
      const positionBonus = chunkIndex === 0 ? 0.5 : 0;

      allChunks.push({
        docIndex: doc.docIndex,
        docTitle: doc.title,
        chunkIndex,
        text,
        score: titleScore + bodyScore + distinctHits * 1.5 + positionBonus,
        matched: titleScore > 0 || bodyScore > 0
      });
    });
  }

  const budget = Math.max(4000, maxChars - titlesHeader.length);
  const selected = [];
  let usedChars = 0;

  const matchedChunks = allChunks
    .filter(c => c.matched)
    .sort((a, b) => b.score - a.score || a.docIndex - b.docIndex || a.chunkIndex - b.chunkIndex);

  if (matchedChunks.length > 0) {
    for (const chunk of matchedChunks) {
      const entryLen = chunk.text.length + chunk.docTitle.length + 40;
      if (usedChars + entryLen > budget) {
        if (selected.length === 0) {
          selected.push({ ...chunk, text: chunk.text.slice(0, Math.max(500, budget - 80)) });
          usedChars = budget;
        }
        continue;
      }
      selected.push(chunk);
      usedChars += entryLen;
      if (usedChars >= budget * 0.95) break;
    }
  } else {
    // Sin coincidencias directas (ej. pregunta general): tomar fragmentos iniciales de cada documento en round-robin
    const maxChunkIdx = Math.max(...allChunks.map(c => c.chunkIndex));
    for (let idx = 0; idx <= maxChunkIdx && usedChars < budget * 0.95; idx++) {
      for (const chunk of allChunks.filter(c => c.chunkIndex === idx)) {
        const entryLen = chunk.text.length + chunk.docTitle.length + 40;
        if (usedChars + entryLen > budget) continue;
        selected.push(chunk);
        usedChars += entryLen;
      }
    }
  }

  // Reordenar los fragmentos elegidos por documento y orden natural de lectura
  selected.sort((a, b) => a.docIndex - b.docIndex || a.chunkIndex - b.chunkIndex);

  const grouped = new Map();
  for (const chunk of selected) {
    if (!grouped.has(chunk.docTitle)) {
      grouped.set(chunk.docTitle, []);
    }
    grouped.get(chunk.docTitle).push(chunk.text);
  }

  const sections = [];
  for (const [docTitle, texts] of grouped.entries()) {
    sections.push(`--- Documento: ${docTitle} (fragmentos relevantes) ---\n${texts.join('\n[...]\n')}`);
  }

  return `${titlesHeader}${sections.join('\n\n')}`.slice(0, maxChars);
}
