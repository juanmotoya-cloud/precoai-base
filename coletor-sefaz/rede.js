// Funções de rede do coletor, sem dependências (fáceis de testar).

// Decodifica a página sem adivinhar: UTF-8 válido fica UTF-8; se houver bytes inválidos, é ISO-8859-1/Windows-1252.
// (A SEFAZ já respondeu nos dois formatos; fixar um deles quebrava acentos: "H�", "FEIJÃƒO".)
export function decodificarHtml(buffer, contentType = "") {
  const declarado = (/charset=([\w-]+)/i.exec(contentType)?.[1] || "").toLowerCase();
  const tentar = (codificacao, fatal) => { try { return new TextDecoder(codificacao, { fatal }).decode(buffer); } catch { return null; } };
  if (/^(iso-8859-1|latin1|windows-1252)$/.test(declarado)) return tentar("windows-1252", false);
  return tentar("utf-8", true) ?? tentar("windows-1252", false);
}

// Quando a página não tem nenhum cartão de produto, diz por quê (para o log não ficar mudo).
export function detectarProblemaPagina(html = "") {
  const t = String(html);
  if (t.length < 400) return "resposta_vazia_ou_curta";
  if (/captcha|access denied|acesso negado|too many requests|muitas requisi|just a moment|cloudflare|request blocked/i.test(t)) return "bloqueio_ou_captcha";
  if (/manuten[cç][aã]o|temporariamente indispon|servi[cç]o indispon|fora do ar|erro interno|internal server error/i.test(t)) return "site_em_manutencao";
  return "sem_resultados";   // página normal, a busca simplesmente não achou nada
}

// "Retry-After" pode vir em segundos ou como data. Limita a 60 s para não travar a coleta.
export function lerRetryAfter(valor, agora = Date.now()) {
  if (!valor) return null;
  const segundos = Number(valor);
  const ms = Number.isFinite(segundos) ? segundos * 1000 : Date.parse(valor) - agora;
  return Number.isFinite(ms) && ms > 0 ? Math.min(ms, 60000) : null;
}

// Pausa com variação de ±20%: evita um ritmo exatamente igual a cada requisição.
export const comJitter = (ms) => Math.round(ms * (0.8 + Math.random() * 0.4));

// "R$ 1.234,56" → 1234.56 · "6,99" → 6.99 · "6.99" → 6.99 · "1.234" (milhar sem vírgula) → 1234
export function converterPreco(texto = "") {
  const limpo = String(texto).replace(/[^\d,.-]/g, "");
  if (!limpo) return null;
  let normalizado = limpo;
  if (limpo.includes(",")) normalizado = limpo.replace(/\./g, "").replace(",", ".");
  else if (/^\d{1,3}(\.\d{3})+$/.test(limpo)) normalizado = limpo.replace(/\./g, "");
  const valor = Number(normalizado);
  return Number.isFinite(valor) ? valor : null;
}
