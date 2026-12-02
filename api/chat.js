export const config = {
  api: {
    bodyParser: true,
  },
};

export default async function handler(req, res) {
  // Manejo de pre-flight / CORS
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }
  
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Solo se admite POST' });
  }

  const rawKey = process.env.VITE_OPENAI_API_KEY || process.env.OPENAI_API_KEY;
  const apiKey = rawKey ? rawKey.trim().replace(/^["']|["']$/g, '') : '';

  if (!apiKey) {
     return res.status(500).json({ error: 'La API Key VITE_OPENAI_API_KEY no existe en el Servidor de Vercel.' });
  }

  // Vercel puede enviar el body como string o como objeto dependiendo del runtime
  let body = req.body;
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch(e) {}
  }

  if (!body || !Array.isArray(body.messages)) {
    return res.status(400).json({ error: 'Body inválido: falta campo messages.' });
  }

  // Protección en servidor: garantizar que nunca se supere el límite de 128k tokens de OpenAI
  // incluso si un navegador tiene caché de una versión anterior del frontend.
  const MAX_TOTAL_CHARS = 140000;
  const totalChars = body.messages.reduce(
    (sum, m) => sum + (typeof m?.content === 'string' ? m.content.length : 0),
    0
  );

  if (totalChars > MAX_TOTAL_CHARS) {
    const maxPerMsg = Math.max(8000, Math.floor(MAX_TOTAL_CHARS / Math.max(1, body.messages.length)));
    body = {
      ...body,
      messages: body.messages.map((m) => {
        if (typeof m?.content !== 'string' || m.content.length <= maxPerMsg) return m;
        // Conservar inicio (contexto) y final (instrucciones / formato JSON)
        const tailKeep = Math.min(4000, Math.floor(maxPerMsg * 0.2));
        const headKeep = Math.max(2000, maxPerMsg - tailKeep - 80);
        return {
          ...m,
          content:
            m.content.slice(0, headKeep) +
            '\n\n[...contenido recortado automáticamente para respetar el límite de tokens...]\n\n' +
            m.content.slice(-tailKeep)
        };
      })
    };
  }

  try {
    const aiResponse = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`
      },
      body: JSON.stringify(body)
    });

    const data = await aiResponse.json();
    
    if (!aiResponse.ok) {
        return res.status(aiResponse.status).json({ error: data.error?.message || 'Error de OpenAI' });
    }

    return res.status(200).json(data);
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}
