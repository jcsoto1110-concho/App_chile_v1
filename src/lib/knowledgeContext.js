// Utilidad de recuperación de contexto relevante (BM25 + sinónimos + stemming en español)
// Permite responder preguntas naturales (no literales) sin exceder el límite de tokens de OpenAI.

const STOPWORDS = new Set([
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'al', 'a',
  'en', 'y', 'o', 'u', 'e', 'que', 'con', 'por', 'para', 'sin', 'sobre', 'entre',
  'se', 'su', 'sus', 'es', 'son', 'ser', 'fue', 'era', 'esta', 'estan', 'este',
  'estos', 'estas', 'eso', 'esa', 'ese', 'esos', 'esas', 'como', 'mas', 'pero',
  'si', 'no', 'me', 'te', 'le', 'nos', 'les', 'lo', 'mi', 'tu', 'muy', 'ya',
  'hay', 'cual', 'cuales', 'quien', 'quienes', 'cuando', 'donde', 'porque',
  'todo', 'toda', 'todos', 'todas', 'uno', 'dos', 'tres', 'algo', 'algun',
  'alguna', 'algunos', 'algunas', 'cada', 'otro', 'otra', 'otros', 'otras',
  'hacer', 'hace', 'hacen', 'hago', 'puede', 'puedo', 'pueden', 'debe', 'debo',
  'deben', 'tengo', 'tiene', 'tienen', 'hola', 'gracias', 'favor', 'ayuda',
  'necesito', 'quiero', 'saber', 'dime', 'explica', 'explicame', 'cuentame',
  // Palabras meta/genéricas muy repetidas en todos los manuales corporativos
  'proceso', 'procesos', 'procedimiento', 'procedimientos', 'protocolo', 'protocolos',
  'funciona', 'funcionan', 'funcionamiento', 'manual', 'manuales', 'documento',
  'documentos', 'informacion', 'info', 'empresa', 'compania', 'marathon',
  'tienda', 'tiendas', 'local', 'locales', 'colaborador', 'colaboradores',
  'trabajador', 'trabajadores', 'empleado', 'empleados', 'existe', 'existen',
  'acerca', 'tema', 'caso', 'casos', 'paso', 'pasos', 'forma', 'manera',
  'tipo', 'tipos', 'usar', 'usa', 'cuanto', 'cuanta', 'cuantos', 'cuantas',
  'aplicar', 'aplica', 'realizar', 'realiza', 'gestion', 'area'
]);

// Grupos de sinónimos del dominio (retail, bodega, caja, ventas, ecommerce, RRHH/reglamento interno)
const SYNONYM_GROUPS = [
  ['bodega', 'almacen', 'almacenamiento', 'mercaderia', 'merca', 'inventario', 'stock', 'recepcion', 'reposicion', 'bodeguero', 'estanteria', 'percha', 'despacho'],
  ['maternidad', 'maternal', 'embarazo', 'embarazada', 'parto', 'prenatal', 'postnatal', 'lactancia', 'fuero', 'subsidio', 'matern'],
  ['paternidad', 'paternal', 'nacimiento', 'hijo', 'hija', 'padre'],
  ['licencia', 'permiso', 'ausencia', 'inasistencia', 'reposo', 'justificativo', 'certificado', 'medica', 'medico', 'enfermedad', 'salud', 'incapacidad'],
  ['matrimonio', 'casamiento', 'boda', 'union', 'civil', 'conyuge'],
  ['fallecimiento', 'duelo', 'defuncion', 'muerte', 'luto', 'familiar'],
  ['vacaciones', 'feriado', 'descanso', 'anual'],
  ['sueldo', 'salario', 'remuneracion', 'liquidacion', 'pago', 'bono', 'comision', 'aguinaldo', 'horas', 'extras', 'sobretiempo'],
  ['horario', 'jornada', 'turno', 'turnos', 'asistencia', 'atraso', 'puntualidad', 'marcaje', 'colacion', 'almuerzo', 'descanso'],
  ['despido', 'renuncia', 'finiquito', 'termino', 'contrato', 'desvinculacion', 'amonestacion', 'sancion', 'falta', 'disciplina'],
  ['uniforme', 'vestimenta', 'presentacion', 'personal', 'imagen', 'ropa', 'calzado'],
  ['venta', 'ventas', 'vender', 'asesor', 'cliente', 'atencion', 'cierre', 'sondeo', 'objecion', 'ticket', 'cross', 'upselling'],
  ['caja', 'cajero', 'apertura', 'cierre', 'arqueo', 'pos', 'efectivo', 'tarjeta', 'transbank', 'voucher', 'boleta', 'factura', 'cuadratura', 'fondo'],
  ['garantia', 'falla', 'defecto', 'defectuoso', 'reclamo', 'tecnica', 'servicio', 'evaluacion'],
  ['cambio', 'devolucion', 'devolver', 'reembolso', 'nota', 'credito', 'retracto', 'anular', 'anulacion'],
  ['ecommerce', 'online', 'web', 'pedido', 'pedidos', 'retiro', 'envio', 'despacho', 'courier', 'picking', 'packing', 'omnicanal'],
  ['seguridad', 'robo', 'hurto', 'alarma', 'accidente', 'emergencia', 'evacuacion', 'prevencion', 'riesgo', 'acoso', 'karin', 'denuncia']
];

const SYNONYM_MAP = new Map();
for (const group of SYNONYM_GROUPS) {
  for (const term of group) {
    const existing = SYNONYM_MAP.get(term) || new Set();
    for (const other of group) {
      if (other !== term) existing.add(other);
    }
    SYNONYM_MAP.set(term, existing);
  }
}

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

function stemSpanish(word) {
  if (word.length < 4) return word;
  // Sufijos frecuentes en español para empatar familias léxicas (maternidad/maternal, almacenamiento/almacenar, etc.)
  const suffixes = [
    'amiento', 'imiento', 'aciones', 'iciones', 'idades', 'adoras', 'adores',
    'acion', 'icion', 'miento', 'idad', 'edad', 'ando', 'endo', 'iendo',
    'able', 'ible', 'ante', 'ente', 'ista', 'ero', 'era', 'eros', 'eras',
    'ales', 'ares', 'eres', 'ires', 'es', 's'
  ];
  for (const suf of suffixes) {
    if (word.endsWith(suf) && word.length - suf.length >= 4) {
      return word.slice(0, -suf.length);
    }
  }
  return word;
}

/**
 * Extrae conceptos primarios de la consulta + variantes morfológicas + sinónimos ponderados.
 */
function extractQueryConcepts(query = '') {
  const normalized = normalizeText(query);
  const rawTokens = normalized.split(/[^a-z0-9]+/).filter(Boolean);

  const primaryTerms = new Set();
  const stemTerms = new Set();
  const synonymTerms = new Set();

  for (const token of rawTokens) {
    if (token.length < 3 || STOPWORDS.has(token)) continue;
    primaryTerms.add(token);

    const stem = stemSpanish(token);
    if (stem !== token && stem.length >= 4) {
      stemTerms.add(stem);
    }

    // Buscar sinónimos por término exacto o por raíz
    const directSyns = SYNONYM_MAP.get(token);
    if (directSyns) {
      for (const s of directSyns) synonymTerms.add(s);
    }
    if (stem !== token) {
      for (const [key, syns] of SYNONYM_MAP.entries()) {
        if (key.startsWith(stem) || stem.startsWith(key)) {
          synonymTerms.add(key);
          for (const s of syns) synonymTerms.add(s);
        }
      }
    }
  }

  // Evitar duplicados entre niveles
  for (const t of primaryTerms) {
    stemTerms.delete(t);
    synonymTerms.delete(t);
  }
  for (const s of stemTerms) {
    synonymTerms.delete(s);
  }

  return {
    primary: Array.from(primaryTerms),
    stems: Array.from(stemTerms),
    synonyms: Array.from(synonymTerms)
  };
}

/**
 * Determina si una pregunta es un seguimiento directo del turno anterior
 * (para NO contaminar nuevas preguntas con temas anteriores).
 */
export function buildAssistantSearchQuery(question = '', history = []) {
  const concepts = extractQueryConcepts(question);
  const normQ = normalizeText(question).trim();

  const followUpSignals = [
    'y eso', 'de eso', 'sobre eso', 'ese tema', 'esa parte', 'mas detalle',
    'mas detalles', 'mas info', 'explicame mas', 'cuantos dias', 'cuanto tiempo',
    'y si ', 'y para ', 'que mas', 'cuales son', 'como se pide', 'donde se pide',
    'a quien', 'quien lo', 'ejemplo', 'ejemplos'
  ];

  const isFollowUp =
    concepts.primary.length === 0 ||
    followUpSignals.some(sig => normQ.includes(sig));

  if (!isFollowUp || !Array.isArray(history) || history.length === 0) {
    return question;
  }

  const lastUserMsg = [...history].reverse().find(m => m.role === 'user');
  if (!lastUserMsg?.content) return question;

  // Dar más peso a la pregunta actual repitiéndola frente al turno anterior
  return `${question} ${question} ${lastUserMsg.content}`;
}

function splitIntoChunks(text, chunkSize = 1800, overlap = 250) {
  if (!text) return [];
  if (text.length <= chunkSize) return [text];

  const chunks = [];
  let start = 0;

  while (start < text.length) {
    let end = Math.min(start + chunkSize, text.length);

    if (end < text.length) {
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

function countTermHits(haystack, term) {
  if (!term) return 0;
  let count = 0;
  let idx = 0;
  while ((idx = haystack.indexOf(term, idx)) !== -1) {
    count++;
    idx += term.length;
    if (count >= 10) break;
  }
  return count;
}

/**
 * Construye un contexto de Base de Conocimiento acotado en caracteres y rankeado
 * con BM25 (IDF + TF) + stemming + sinónimos + expansión de fragmentos vecinos.
 */
export function buildKnowledgeContext(docs, query = '', options = {}) {
  const {
    maxChars = 60000,
    chunkSize = 1800,
    overlap = 250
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

  // Fragmentar todos los documentos
  const allChunks = [];
  for (const doc of cleanedDocs) {
    const normTitle = normalizeText(doc.title);
    const chunks = splitIntoChunks(doc.content, chunkSize, overlap);
    chunks.forEach((text, chunkIndex) => {
      allChunks.push({
        docIndex: doc.docIndex,
        docTitle: doc.title,
        normTitle,
        chunkIndex,
        text,
        normText: normalizeText(text),
        score: 0,
        matched: false
      });
    });
  }

  const N = allChunks.length;
  const { primary, stems, synonyms } = extractQueryConcepts(query);
  const normalizedQuery = normalizeText(query).trim();

  // Calcular frecuencia documental (DF) e IDF por término para que palabras específicas
  // (ej: "maternidad", "bodega") pesen mucho más que palabras comunes.
  const allTerms = [
    ...primary.map(term => ({ term, weight: 1.0, tier: 'primary' })),
    ...stems.map(term => ({ term, weight: 0.75, tier: 'stem' })),
    ...synonyms.map(term => ({ term, weight: 0.45, tier: 'synonym' }))
  ];

  const termStats = allTerms.map(item => {
    let df = 0;
    for (const chunk of allChunks) {
      if (chunk.normText.includes(item.term) || chunk.normTitle.includes(item.term)) {
        df++;
      }
    }
    // IDF suavizado estilo BM25
    const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
    return { ...item, df, idf };
  });

  // Puntuar cada fragmento con BM25 + bonus por título + cobertura de múltiples conceptos
  const k1 = 1.5;
  for (const chunk of allChunks) {
    let score = 0;
    let primaryMatched = 0;
    let stemMatched = 0;
    let synonymMatched = 0;
    let titleMatched = false;

    for (const stat of termStats) {
      if (stat.df === 0) continue;

      const bodyHits = countTermHits(chunk.normText, stat.term);
      const inTitle = chunk.normTitle.includes(stat.term);

      if (bodyHits > 0) {
        const tfNorm = (bodyHits * (k1 + 1)) / (bodyHits + k1);
        score += stat.idf * tfNorm * stat.weight * 4;
        if (stat.tier === 'primary') primaryMatched++;
        else if (stat.tier === 'stem') stemMatched++;
        else synonymMatched++;
      }

      if (inTitle) {
        titleMatched = true;
        score += stat.idf * stat.weight * 5;
        if (bodyHits === 0) {
          if (stat.tier === 'primary') primaryMatched++;
          else if (stat.tier === 'stem') stemMatched++;
          else synonymMatched++;
        }
      }
    }

    // Bonus fuerte por coincidencia de frase exacta
    if (normalizedQuery.length >= 5 && chunk.normText.includes(normalizedQuery)) {
      score += 18;
    }

    // Bonus de cobertura: un fragmento que contiene VARIOS conceptos de la consulta
    // (ej: "licencia" + "maternidad") debe subir inmediatamente al primer lugar
    if (primaryMatched >= 2) {
      score += primaryMatched * 10;
    } else if (primaryMatched === 1 && (stemMatched > 0 || synonymMatched > 0)) {
      score += 5;
    }

    // Si el título del documento coincide directamente con el tema (ej: "bodega"),
    // dar ligera prioridad a los primeros fragmentos del manual para no perder el resumen
    if (titleMatched && chunk.chunkIndex < 3) {
      score += 3 - chunk.chunkIndex;
    }

    chunk.score = score;
    chunk.matched = score > 0;
  }

  // Expansión de vecinos: si un fragmento tiene un puntaje alto, impulsar levemente
  // el fragmento anterior y el siguiente del mismo documento para no cortar procedimientos
  const topMatched = allChunks
    .filter(c => c.matched)
    .sort((a, b) => b.score - a.score)
    .slice(0, 12);

  const neighborBoost = new Map();
  for (const top of topMatched) {
    for (const delta of [-1, 1]) {
      const key = `${top.docIndex}:${top.chunkIndex + delta}`;
      const prev = neighborBoost.get(key) || 0;
      neighborBoost.set(key, Math.max(prev, top.score * 0.35));
    }
  }

  for (const chunk of allChunks) {
    const boost = neighborBoost.get(`${chunk.docIndex}:${chunk.chunkIndex}`);
    if (boost) {
      chunk.score += boost;
      chunk.matched = true;
    }
  }

  const budget = Math.max(6000, maxChars - titlesHeader.length);
  const selected = [];
  const selectedKeys = new Set();
  let usedChars = 0;

  const rankedChunks = allChunks
    .filter(c => c.matched)
    .sort((a, b) => b.score - a.score || a.docIndex - b.docIndex || a.chunkIndex - b.chunkIndex);

  if (rankedChunks.length > 0) {
    for (const chunk of rankedChunks) {
      const key = `${chunk.docIndex}:${chunk.chunkIndex}`;
      if (selectedKeys.has(key)) continue;
      const entryLen = chunk.text.length + chunk.docTitle.length + 40;
      if (usedChars + entryLen > budget) {
        if (selected.length === 0) {
          selected.push({ ...chunk, text: chunk.text.slice(0, Math.max(800, budget - 80)) });
          selectedKeys.add(key);
          usedChars = budget;
        }
        continue;
      }
      selected.push(chunk);
      selectedKeys.add(key);
      usedChars += entryLen;
      if (usedChars >= budget * 0.96) break;
    }
  } else {
    // Sin coincidencias directas (ej: pregunta muy general): tomar fragmentos iniciales en round-robin
    const maxChunkIdx = Math.max(...allChunks.map(c => c.chunkIndex));
    for (let idx = 0; idx <= maxChunkIdx && usedChars < budget * 0.96; idx++) {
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
    sections.push(`--- Documento: ${docTitle} ---\n${texts.join('\n[...]\n')}`);
  }

  return `${titlesHeader}${sections.join('\n\n')}`.slice(0, maxChars);
}
