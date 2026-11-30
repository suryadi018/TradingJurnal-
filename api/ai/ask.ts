import type { IncomingMessage, ServerResponse } from 'node:http';
import { GoogleGenAI } from '@google/genai';

const MODEL_NAME = 'gemini-4-hydrogen';

type VercelRequest = IncomingMessage & {
  method?: string;
  body?: Record<string, unknown> | string;
  headers: Record<string, string | string[] | undefined>;
};

type VercelResponse = ServerResponse & {
  status: (code: number) => VercelResponse;
  json: (data: unknown) => void;
};

function applyCors(req: VercelRequest, res: VercelResponse) {
  const rawOrigin = req.headers.origin;
  const origin = Array.isArray(rawOrigin) ? rawOrigin[0] : rawOrigin;
  if (
    origin &&
    (/^https:\/\/[a-z0-9-]+\.github\.io$/i.test(origin) ||
      /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin) ||
      /^https:\/\/[a-z0-9-]+\.onrender\.com$/i.test(origin) ||
      /^https:\/\/[a-z0-9-]+\.run\.app$/i.test(origin) ||
      /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin))
  ) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function getErrorStatus(error: unknown): { status: number; message: string } {
  const msg = error instanceof Error ? error.message : String(error);
  const lower = msg.toLowerCase();
  if (lower.includes('api_key') || lower.includes('permission_denied') || lower.includes('403')) {
    return {
      status: 403,
      message: 'API key Gemini belum tersedia atau tidak valid di server.',
    };
  }
  if (lower.includes('503') || lower.includes('unavailable') || lower.includes('high demand')) {
    return {
      status: 503,
      message: 'Server Gemini AI sedang mengalami lonjakan trafik sementara (503). Silakan coba lagi beberapa detik lagi.',
    };
  }
  if (lower.includes('429') || lower.includes('resource_exhausted')) {
    return {
      status: 429,
      message: 'Kuota permintaan AI sedang penuh (429). Coba beberapa saat lagi.',
    };
  }
  return { status: 500, message: msg || 'Terjadi kesalahan saat menghubungi layanan Gemini AI.' };
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      res.status(503).json({
        error: 'GEMINI_API_KEY belum dikonfigurasi di Environment Variables Vercel.',
      });
      return;
    }

    let body: Record<string, unknown> = {};
    if (typeof req.body === 'string') {
      body = JSON.parse(req.body || '{}');
    } else if (req.body && typeof req.body === 'object') {
      body = req.body;
    }

    const question = typeof body.question === 'string' ? body.question.trim() : '';
    if (!question) {
      res.status(400).json({ error: 'Pertanyaan tidak boleh kosong.' });
      return;
    }
    if (question.length > 2000) {
      res.status(400).json({ error: 'Pertanyaan terlalu panjang (maksimal 2000 karakter).' });
      return;
    }

    const ai = new GoogleGenAI({ apiKey });
    const context = body.context && typeof body.context === 'object' ? body.context : {};
    const systemInstruction =
      'Anda adalah analis makroekonomi dan mentor disiplin trading profesional untuk platform SuryaBaffet.id. ' +
      'Jawablah selalu dalam Bahasa Indonesia yang jelas, objektif, ringkas, dan terstruktur. ' +
      'Gunakan konteks data jurnal trader (jika tersedia) serta fakta makroekonomi 30 November 2026 (XAUUSD ~$3,635, DXY ~104.44, US10Y ~4.94%, BTC ~$59,890, IHSG 5,394.30, USD/IDR ~Rp18.385, serta pekan data NFP & FOMC Desember). ' +
      'Sertakan pengingat manajemen risiko bila relevan dan jangan menjanjikan profit pasti.';

    const prompt = [
      `Pertanyaan pengguna: ${question}`,
      Object.keys(context).length > 0 ? `Konteks akun & pasar saat ini: ${JSON.stringify(context)}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    const params = {
      model: MODEL_NAME,
      contents: prompt,
      config: { systemInstruction },
    };

    let response;
    try {
      response = await ai.models.generateContent(params);
    } catch (err) {
      const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
      if (msg.includes('503') || msg.includes('unavailable') || msg.includes('high demand')) {
        await new Promise((r) => setTimeout(r, 1200));
        response = await ai.models.generateContent(params);
      } else {
        throw err;
      }
    }

    res.status(200).json({ answer: response.text ?? 'Tidak ada jawaban dari AI.' });
  } catch (error) {
    const { status, message } = getErrorStatus(error);
    res.status(status).json({ error: message });
  }
}
