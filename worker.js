// worker.js — Puente IA Multipack (Cx Assist / TyO Assist / MG Assist / Resident Assist)
// Variables secretas en Cloudflare Dashboard -> Settings -> Variables and Secrets:
// - GEMINI_API_KEY       (obligatoria)
// - APP_ACCESS_TOKEN     (recomendada; la app envía X-TyO-Token)
// - ALLOWED_ORIGINS      (opcional; CSV de orígenes permitidos)

const WORKER_VERSION = "2.2";
const DEFAULT_MODELS = {
  texto: ["gemini-2.5-flash"],
  imagen: ["gemini-2.5-flash"],
  radiografia: ["gemini-2.5-flash"],
  audio: ["gemini-2.5-flash"]
};

const SPECIALTY_PROMPTS = {
  cirugia: "Especialidad: Cirugía General (México). Aplica NOM-004-SSA3-2012 (especialmente notas preoperatorias 8.5 y postquirúrgicas 8.8). Expande abreviaturas quirúrgicas (LAPE, Colelap, Apendilap, DPO, DEH, SNG, CPRE, HD, FID, HDA, ERAS, NPO). Nunca inventes conteo de gasas, sangrado, hallazgos transoperatorios, signos vitales ni dosis; marca faltantes como [NO REFERIDO].",
  mg: "Especialidad: Medicina General y Primer Contacto (México). Aplica NOM-004-SSA3-2012. Nunca inventes signos vitales ni dosis; marca faltantes como [NO REFERIDO].",
  tyo: "Especialidad: Traumatología y Ortopedia (México). Aplica NOM-004-SSA3-2012. Expande abreviaturas TyO (RAFI, RCFI, NVD, FSP, AO, Gustilo). Nunca inventes datos ni lateralidad; marca faltantes como [NO REFERIDO].",
  gine: "Especialidad: Ginecología y Obstetricia (México). Aplica NOM-004-SSA3-2012 y NOM-007-SSA2-2016. Nunca inventes SDG, FCF ni dosis; marca faltantes como [NO REFERIDO].",
  mi: "Especialidad: Medicina Interna (México). Aplica NOM-004-SSA3-2012. Conserva cifras exactas; marca faltantes como [NO REFERIDO].",
  pediatria: "Especialidad: Pediatría (México). Aplica NOM-004-SSA3-2012. Nunca alteres dosis mg/kg; marca faltantes como [NO REFERIDO].",
  anestesia: "Especialidad: Anestesiología (México). Aplica NOM-004-SSA3-2012 y NOM-006-SSA3-2011. Marca faltantes como [NO REFERIDO]."
};

function buildCorsHeaders(request, env) {
  const origin = request.headers.get("Origin") || "*";
  const allowList = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  const allowedOrigin = allowList.length === 0 ? origin : allowList.includes(origin) ? origin : allowList[0];
  return {
    "Access-Control-Allow-Origin": allowedOrigin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-TyO-Token",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin"
  };
}

function jsonResponse(body, status, cors) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors }
  });
}

function checkToken(request, env) {
  if (!env.APP_ACCESS_TOKEN) return true;
  const provided = (request.headers.get("X-TyO-Token") || "").trim();
  return provided.length > 0 && provided === env.APP_ACCESS_TOKEN.trim();
}

export default {
  async fetch(request, env) {
    const cors = buildCorsHeaders(request, env);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });
    if (!checkToken(request, env)) {
      return jsonResponse({ ok: false, error: "Token inválido o faltante (X-TyO-Token)." }, 401, cors);
    }

    if (request.method === "GET") {
      return jsonResponse({
        ok: true,
        service: "tyo-assist-proxy",
        version: WORKER_VERSION,
        provider: "Google Gemini",
        keyConfigured: Boolean(env.GEMINI_API_KEY),
        tokenProtected: Boolean(env.APP_ACCESS_TOKEN),
        models: DEFAULT_MODELS,
        specialties: Object.keys(SPECIALTY_PROMPTS)
      }, 200, cors);
    }

    if (request.method !== "POST") return jsonResponse({ ok: false, error: "Método no permitido." }, 405, cors);
    if (!env.GEMINI_API_KEY) return jsonResponse({ ok: false, error: "GEMINI_API_KEY no configurada en el Worker." }, 500, cors);

    let body;
    try { body = await request.json(); } catch { return jsonResponse({ ok: false, error: "JSON inválido." }, 400, cors); }

    const specialty = SPECIALTY_PROMPTS[body.specialty] ? body.specialty : "cirugia";
    const task = body.task || "texto";
    const model = (DEFAULT_MODELS[task] && DEFAULT_MODELS[task][0]) || DEFAULT_MODELS.texto[0];
    const contents = Array.isArray(body.contents)
      ? body.contents
      : [{ role: "user", parts: [{ text: String(body.prompt || body.payload || "") }] }];

    const customSystem = typeof body.systemInstruction === "string"
      ? body.systemInstruction
      : body.systemInstruction?.parts?.[0]?.text || "";
    const mergedSystem = [SPECIALTY_PROMPTS[specialty], customSystem].filter(Boolean).join("\n\n");

    const geminiPayload = {
      systemInstruction: { parts: [{ text: mergedSystem }] },
      contents,
      generationConfig: body.generationConfig || { temperature: 0.1 }
    };

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;
    try {
      const upstream = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
        body: JSON.stringify(geminiPayload)
      });
      const data = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        return jsonResponse({ ok: false, error: data?.error?.message || `HTTP ${upstream.status}` }, upstream.status, cors);
      }
      const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "";
      return jsonResponse({ ok: true, model, specialty, text, raw: data }, 200, cors);
    } catch (err) {
      return jsonResponse({ ok: false, error: `Error contactando proveedor IA: ${err.message}` }, 502, cors);
    }
  }
};
