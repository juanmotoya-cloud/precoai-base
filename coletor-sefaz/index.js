import * as cheerio from "cheerio";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { corrigirCoordenadas } from "./enriquecer.js";
import { decodificarHtml, detectarProblemaPagina, lerRetryAfter, comJitter, converterPreco } from "./rede.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, "..");
const CATALOGO_PATH = path.join(ROOT_DIR, "dados", "catalogo-sefaz.json");
const BASE_URL = "https://buscapreco.sefaz.am.gov.br";
const URL_CONSULTA = `${BASE_URL}/item/grupo/page/1`;
const USER_AGENT = "Mozilla/5.0 (compatible; PrecoAiPesquisa/1.0)";

const CONFIG = {
  maxPaginas: Number(process.env.MAX_PAGINAS || 3),
  pausaMs: Number(process.env.PAUSA_MS || 1200),
  timeoutMs: Number(process.env.TIMEOUT_MS || 30000),
  limiteProdutos: Number(process.env.LIMITE_PRODUTOS || 0),
  maxTermos: Number(process.env.MAX_TERMOS || 0),
  comMarcas: process.env.COM_MARCAS === "1",            // também pesquisa "<produto> <marca>" (catálogo: marcasBusca)
  maxPaginasMarca: Number(process.env.MAX_PAGINAS_MARCA || 3),
  salvarHtml: process.env.SALVAR_HTML === "1",
  tempoMaximoMin: Number(process.env.TEMPO_MAXIMO_MIN || 0),   // 0 = sem limite; no GitHub use um pouco menos que o timeout do job
  retomar: process.env.RETOMAR === "1"
};
const MAX_HTML_DIAGNOSTICO = 5;
let htmlDiagnosticoSalvos = 0;

function argumentosCli() {
  const args = Object.fromEntries(
    process.argv.slice(2).map((arg) => {
      const [chave, ...valor] = arg.replace(/^--/, "").split("=");
      return [chave, valor.join("=") || true];
    })
  );
  return args;
}

function normalizar(texto = "") {
  return String(texto)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function escaparRegex(texto) {
  return texto.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function contemExpressao(texto, expressao) {
  const base = normalizar(texto);
  const alvo = normalizar(expressao);
  if (!base || !alvo) return false;
  // Procura palavras/expressões completas, evitando "sal" dentro de "salgadinho".
  // Aceita o plural simples ("ovo" também acha "ovos"), sempre como palavra inteira.
  return new RegExp(`(?:^| )${escaparRegex(alvo)}s?(?:$| )`).test(base);
}

// Palavras que nunca indicam o alimento procurado (sabores, higiene, limpeza, ração).
const EXCLUSOES_GLOBAIS = ["sabor", "sab", "aroma", "aromatizante", "essencia", "racao", "cachorro", "cachorros", "gato", "gatos",
  "shampoo", "condicionador", "sabonete", "detergente", "desinfetante", "amaciante", "hidratante", "perfume", "colonia",
  "refr", "refresco", "frisco", "tang", "fresh"];

function correspondeAoProduto(nome, produto) {
  const descricao = normalizar(nome);
  if (!descricao) return { aceito: false, motivo: "descricao_vazia" };

  const global = EXCLUSOES_GLOBAIS.find((termo) => contemExpressao(descricao, termo));
  if (global) return { aceito: false, motivo: "termo_excluido", termo: global };

  const exclusoes = produto.criteriosExclusao || [];
  const exclusao = exclusoes.find((termo) => contemExpressao(descricao, termo));
  if (exclusao) {
    return { aceito: false, motivo: "termo_excluido", termo: exclusao };
  }

  const termosPesquisa = produto.termosPesquisa || [];
  const encontrouTermo = termosPesquisa.some((termo) => contemExpressao(descricao, termo));

  const inclusoes = produto.criteriosInclusao || [];
  const modo = String(produto.modoInclusao || "TODOS").toUpperCase();
  const encontrouInclusao = inclusoes.length
    ? (modo === "ALGUM"
        ? inclusoes.some((termo) => contemExpressao(descricao, termo))
        : inclusoes.every((termo) => contemExpressao(descricao, termo)))
    : false;

  if (!encontrouTermo && !encontrouInclusao) {
    return { aceito: false, motivo: "nao_corresponde" };
  }

  return { aceito: true, motivo: encontrouTermo ? "termo_pesquisa" : "criterios_inclusao" };
}

function extrairCoordenadas(card) {
  const onclick = card.find('a[onclick*="refreshMap"]').attr("onclick") || "";
  const match = onclick.match(/refreshMap\(\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\)/i);
  if (!match) return { latitude: null, longitude: null };
  // Não dá para confiar na ordem em que a página passa os valores: corrigirCoordenadas detecta o par invertido.
  return corrigirCoordenadas(match[1], match[2]) || { latitude: null, longitude: null };
}

function extrairResultados(html, produto, pagina = 1) {
  const $ = cheerio.load(html);
  const resultados = [];
  const rejeitados = { descricao_vazia: 0, termo_excluido: 0, nao_corresponde: 0, preco_invalido: 0, preco_suspeito: 0 };

  $(".card.small.p").each((_, elemento) => {
    const card = $(elemento);
    const nome = (
      card.find(".card-title b").first().text().trim() ||
      card.find(".card-title").first().attr("data-tooltip") || ""
    ).trim();
    const precoTexto = card.find(".card-content p.tb-valor-25 b").first().text().trim();
    const tempo = card.find(".card-content p.tb-valor-10").first().text().trim();
    const estabelecimento = card.find("p.truncate b").first().text().trim();
    const endereco = (
      card.find(".valign-wrapper span[data-tooltip]").first().attr("data-tooltip") ||
      card.find(".valign-wrapper span").first().text().trim()
    );
    const preco = converterPreco(precoTexto);

    const validacao = correspondeAoProduto(nome, produto);
    if (!validacao.aceito) {
      rejeitados[validacao.motivo] = (rejeitados[validacao.motivo] || 0) + 1;
      return;
    }
    if (!nome || !estabelecimento || preco === null || preco <= 0) {
      rejeitados.preco_invalido++;
      return;
    }
    if (preco <= 0.01 || preco > 5000) {
      rejeitados.preco_suspeito++;
      return;
    }

    const coordenadas = extrairCoordenadas(card);
    resultados.push({
      produtoId: produto.id,
      produtoCatalogo: produto.nomeExibicao,
      nomeEncontrado: nome,
      preco,
      precoOriginal: precoTexto,
      unidadeReferencia: produto.unidadeReferencia || null,
      unidadeConfirmada: false,
      tempoDesdeEmissao: tempo || null,
      estabelecimento,
      endereco: String(endereco || "").trim() || null,
      latitude: coordenadas.latitude,
      longitude: coordenadas.longitude,
      pagina,
      termoCorrespondencia: validacao.motivo,
      consultadoEm: new Date().toISOString(),
      fonte: "Busca Preço SEFAZ-AM"
    });
  });

  return { resultados, rejeitados, totalCards: $(".card.small.p").length };
}

function paginasDisponiveis(html) {
  const $ = cheerio.load(html);
  const paginas = $(".pagination a[href]")
    .map((_, el) => {
      const href = $(el).attr("href") || "";
      const match = href.match(/\/item\/grupo\/page\/(\d+)/);
      return match ? Number(match[1]) : null;
    })
    .get()
    .filter(Number.isFinite);
  return paginas.length ? Math.max(...paginas) : 1;
}

function atualizarCookies(atuais, resposta) {
  const setCookie = resposta.headers.get("set-cookie");
  if (!setCookie) return atuais;
  const novos = setCookie.split(/,(?=\s*[^;,\s]+=)/).map((parte) => parte.split(";")[0].trim()).filter(Boolean);
  const mapa = new Map(atuais.split("; ").filter(Boolean).map((item) => [item.split("=")[0], item]));
  for (const cookie of novos) mapa.set(cookie.split("=")[0], cookie);
  return [...mapa.values()].join("; ");
}

async function requisitar(url, opcoes = {}, cookies = "") {
  const headers = {
    "User-Agent": USER_AGENT,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Referer": `${BASE_URL}/home`,
    "Origin": BASE_URL,
    ...(cookies ? { Cookie: cookies } : {}),
    ...(opcoes.headers || {})
  };
  // Até 3 tentativas com espera crescente em falha de rede, timeout, 429 ou erro 5xx (SEFAZ instável).
  let resposta = null, ultimoErro = null;
  for (let tentativa = 1; tentativa <= 3; tentativa++) {
    let espera = comJitter(CONFIG.pausaMs * tentativa * 2);
    try {
      const r = await fetch(url, { ...opcoes, headers, signal: AbortSignal.timeout(CONFIG.timeoutMs), redirect: "follow" });
      if (r.ok) { resposta = r; break; }
      await r.arrayBuffer().catch(() => {});   // libera a conexão
      ultimoErro = new Error(`HTTP ${r.status} em ${url}`);
      if (r.status !== 429 && r.status < 500) throw ultimoErro;   // 404, 403...: repetir não adianta
      espera = lerRetryAfter(r.headers.get("retry-after")) ?? espera;
    } catch (erro) {
      ultimoErro = erro;
      if (/^HTTP 4\d\d/.test(erro.message) && !/^HTTP 429/.test(erro.message)) throw erro;
    }
    if (tentativa < 3) {
      console.warn(`  Tentativa ${tentativa}/3 falhou (${ultimoErro.message}); nova tentativa em ${(espera / 1000).toFixed(1)} s.`);
      await esperar(espera);
    }
  }
  if (!resposta) throw ultimoErro || new Error(`Sem resposta de ${url}`);
  const buffer = Buffer.from(await resposta.arrayBuffer());
  return { html: decodificarHtml(buffer, resposta.headers.get("content-type") || ""), cookies: atualizarCookies(cookies, resposta), urlFinal: resposta.url };
}

async function consultarTermo(termo, produto, maxPaginas = CONFIG.maxPaginas) {
  const formulario = new URLSearchParams({ descricaoProd: termo, termoCdGtin: "" });
  const primeira = await requisitar(URL_CONSULTA, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: formulario
  });

  const maxPaginaEncontrada = paginasDisponiveis(primeira.html);
  const limite = Math.max(1, Math.min(maxPaginas, maxPaginaEncontrada));
  const paginas = [{ numero: 1, html: primeira.html }];
  let cookies = primeira.cookies;

  for (let numero = 2; numero <= limite; numero++) {
    await esperar(comJitter(CONFIG.pausaMs));
    try {
      const pagina = await requisitar(`${BASE_URL}/item/grupo/page/${numero}`, { method: "GET" }, cookies);
      cookies = pagina.cookies;
      paginas.push({ numero, html: pagina.html });
    } catch (erro) {
      console.error(`  Página ${numero} de "${termo}" falhou (${erro.message}); seguindo com o que já foi coletado.`);
      break;
    }
  }

  const resultados = [];
  const rejeitados = {};
  let cardsAnalisados = 0;
  let diagnostico = null;
  for (const pagina of paginas) {
    const extraido = extrairResultados(pagina.html, produto, pagina.numero);
    resultados.push(...extraido.resultados);
    cardsAnalisados += extraido.totalCards;
    if (pagina.numero === 1 && extraido.totalCards === 0) {
      diagnostico = detectarProblemaPagina(pagina.html);
      // Guarda as primeiras páginas problemáticas para descobrir se o site mudou ou bloqueou.
      if (diagnostico !== "sem_resultados" && htmlDiagnosticoSalvos < MAX_HTML_DIAGNOSTICO) {
        htmlDiagnosticoSalvos++;
        const dir = path.join(__dirname, "dados", "html");
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `diagnostico-${produto.id}-${diagnostico}-${htmlDiagnosticoSalvos}.html`), pagina.html);
      }
      if (diagnostico !== "sem_resultados") console.warn(`  Atenção: "${termo}" voltou sem cartões (${diagnostico}).`);
    }
    for (const [motivo, quantidade] of Object.entries(extraido.rejeitados)) {
      rejeitados[motivo] = (rejeitados[motivo] || 0) + quantidade;
    }
    if (CONFIG.salvarHtml) {
      const dir = path.join(__dirname, "dados", "html");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, `${produto.id}-${normalizar(termo).replace(/ /g, "-")}-p${pagina.numero}.html`), pagina.html);
    }
  }

  return { termo, paginasConsultadas: paginas.length, paginasDisponiveis: maxPaginaEncontrada, cardsAnalisados, diagnostico, resultados, rejeitados };
}

function chaveUnica(item) {
  return [normalizar(item.nomeEncontrado), normalizar(item.estabelecimento), normalizar(item.endereco || ""), item.preco].join("|");
}

function esperar(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function carregarCatalogo() {
  if (!fs.existsSync(CATALOGO_PATH)) throw new Error(`Catálogo não encontrado: ${CATALOGO_PATH}`);
  const catalogo = JSON.parse(fs.readFileSync(CATALOGO_PATH, "utf8"));
  if (!Array.isArray(catalogo.produtos)) throw new Error("Formato inválido: catalogo.produtos precisa ser uma lista.");
  return catalogo.produtos;
}

async function coletarProduto(produto) {
  const termos = Array.isArray(produto.termosPesquisa) ? produto.termosPesquisa : [];
  const base = CONFIG.maxTermos > 0 ? termos.slice(0, CONFIG.maxTermos) : termos;
  // Pesquisa por marca: "arroz tio joao". Poucas páginas por marca, para não alongar a coleta.
  const porMarca = CONFIG.comMarcas ? (produto.marcasBusca || []).map((m) => `${normalizar(produto.nomeExibicao)} ${normalizar(m)}`) : [];
  const listaTermos = [...new Set([...base, ...porMarca].map((t) => normalizar(t)).filter(Boolean))];
  const marcasNorm = new Set(porMarca.map((t) => normalizar(t)));
  const ehMarca = (termo) => marcasNorm.has(termo) && !base.some((t) => normalizar(t) === termo);
  const todos = [];
  const consultas = [];
  const falhas = [];

  console.log(`\n[${produto.id}] ${produto.nomeExibicao} — ${listaTermos.length} termo(s)`);
  for (let i = 0; i < listaTermos.length; i++) {
    const termo = listaTermos[i];
    try {
      console.log(`  Pesquisando "${termo}" (${i + 1}/${listaTermos.length})...`);
      const consulta = await consultarTermo(termo, produto, ehMarca(termo) ? CONFIG.maxPaginasMarca : CONFIG.maxPaginas);
      consultas.push({ termo: consulta.termo, paginasConsultadas: consulta.paginasConsultadas, paginasDisponiveis: consulta.paginasDisponiveis, cardsAnalisados: consulta.cardsAnalisados, diagnostico: consulta.diagnostico, resultadosAceitos: consulta.resultados.length, rejeitados: consulta.rejeitados });
      todos.push(...consulta.resultados);
      console.log(`  ${consulta.resultados.length} resultado(s) aceito(s) em ${consulta.cardsAnalisados} cartão(ões).`);
    } catch (erro) {
      falhas.push({ termo, erro: erro.message });
      console.error(`  Falha em "${termo}": ${erro.message}`);
    }
    if (i < listaTermos.length - 1) await esperar(comJitter(CONFIG.pausaMs));
  }

  const unicos = [...new Map(todos.map((item) => [chaveUnica(item), item])).values()]
    .sort((a, b) => a.preco - b.preco);

  return {
    produtoId: produto.id,
    nomeExibicao: produto.nomeExibicao,
    categoriaId: produto.categoriaId,
    unidadeReferencia: produto.unidadeReferencia || null,
    consultadoEm: new Date().toISOString(),
    quantidade: unicos.length,
    consultas,
    falhas,
    resultados: unicos
  };
}

async function main() {
  const args = argumentosCli();
  const produtosCatalogo = carregarCatalogo();
  const filtro = args.produto ? normalizar(args.produto) : null;
  let produtos = filtro
    ? produtosCatalogo.filter((p) => normalizar(p.id) === filtro || normalizar(p.nomeExibicao) === filtro)
    : produtosCatalogo;

  if (args["limite-produtos"] || CONFIG.limiteProdutos > 0) {
    const limite = Number(args["limite-produtos"] || CONFIG.limiteProdutos);
    produtos = produtos.slice(0, Math.max(1, limite));
  }
  if (!produtos.length) throw new Error(`Nenhum produto encontrado para: ${args.produto}`);

  if (args["max-paginas"]) CONFIG.maxPaginas = Number(args["max-paginas"]);
  if (args["pausa-ms"]) CONFIG.pausaMs = Number(args["pausa-ms"]);
  if (args["max-termos"]) CONFIG.maxTermos = Number(args["max-termos"]);
  if (args.marcas) CONFIG.comMarcas = true;
  if (args.retomar) CONFIG.retomar = true;
  if (args["tempo-maximo-min"]) CONFIG.tempoMaximoMin = Number(args["tempo-maximo-min"]);
  const prazo = CONFIG.tempoMaximoMin > 0 ? Date.now() + CONFIG.tempoMaximoMin * 60000 : Infinity;

  console.log("============================================");
  console.log("PREÇO AÍ — COLETOR GENÉRICO SEFAZ-AM");
  console.log(`Produtos selecionados: ${produtos.length}`);
  console.log(`Máximo de páginas por termo: ${CONFIG.maxPaginas}`);
  console.log(`Pausa entre requisições: ${CONFIG.pausaMs} ms`);
  console.log("============================================");

  const pastaSaida = path.join(__dirname, "dados", "coletas");
  fs.mkdirSync(pastaSaida, { recursive: true });
  const resumo = {
    fonte: "Busca Preço SEFAZ-AM",
    iniciadoEm: new Date().toISOString(),
    configuracao: { maxPaginas: CONFIG.maxPaginas, pausaMs: CONFIG.pausaMs, comMarcas: CONFIG.comMarcas, tempoMaximoMin: CONFIG.tempoMaximoMin },
    totalProdutosSolicitados: produtos.length,
    produtosProcessados: []
  };

  const pulados = [];
  for (let i = 0; i < produtos.length; i++) {
    const arquivoProduto = path.join(pastaSaida, `${produtos[i].id}.json`);
    // --retomar: reaproveita o que já foi coletado há pouco, sem falhas (útil depois de uma coleta interrompida).
    if (CONFIG.retomar && fs.existsSync(arquivoProduto)) {
      try {
        const anterior = JSON.parse(fs.readFileSync(arquivoProduto, "utf8"));
        const idadeH = (Date.now() - new Date(anterior.consultadoEm).getTime()) / 3600000;
        if (idadeH < 12 && !(anterior.falhas || []).length && anterior.quantidade > 0) {
          console.log(`\n[${produtos[i].id}] já coletado há ${idadeH.toFixed(1)} h — reaproveitado (--retomar).`);
          resumo.produtosProcessados.push({ produtoId: anterior.produtoId, nomeExibicao: anterior.nomeExibicao, quantidade: anterior.quantidade, falhas: 0, termos: (anterior.consultas || []).length, reaproveitado: true });
          continue;
        }
      } catch { /* arquivo ilegível: coleta de novo */ }
    }
    // Prazo: para antes de o job ser cortado pelo GitHub, mantendo o que já foi salvo.
    if (Date.now() > prazo) {
      pulados.push(...produtos.slice(i).map((p) => p.id));
      console.warn(`\nTEMPO MÁXIMO (${CONFIG.tempoMaximoMin} min) atingido. Faltaram: ${pulados.join(", ")}`);
      break;
    }
    const resultado = await coletarProduto(produtos[i]);
    const semCartao = resultado.consultas.filter((c) => c.diagnostico && c.diagnostico !== "sem_resultados").length;
    resumo.produtosProcessados.push({ produtoId: resultado.produtoId, nomeExibicao: resultado.nomeExibicao, quantidade: resultado.quantidade, falhas: resultado.falhas.length, termos: resultado.consultas.length + resultado.falhas.length, paginasComProblema: semCartao });
    fs.writeFileSync(arquivoProduto, JSON.stringify(resultado, null, 2), "utf8");
    console.log(`  Salvo: ${path.relative(ROOT_DIR, arquivoProduto)} (${resultado.quantidade} resultado(s))`);
    if (i < produtos.length - 1) await esperar(comJitter(CONFIG.pausaMs));
  }
  resumo.incompleta = pulados.length > 0;
  resumo.produtosNaoColetados = pulados;

  resumo.concluidoEm = new Date().toISOString();
  resumo.totalResultados = resumo.produtosProcessados.reduce((total, p) => total + p.quantidade, 0);
  resumo.arquivosPorProduto = resumo.produtosProcessados.map((p) => `dados/coletas/${p.produtoId}.json`);
  fs.writeFileSync(path.join(pastaSaida, "resumo-ultima-coleta.json"), JSON.stringify(resumo, null, 2), "utf8");

  console.log("\n============================================");
  console.log("COLETA FINALIZADA");
  console.log(`Produtos processados: ${resumo.produtosProcessados.length}`);
  console.log(`Resultados únicos: ${resumo.totalResultados}`);
  const semResultado = resumo.produtosProcessados.filter((p) => p.quantidade === 0).map((p) => p.produtoId);
  if (semResultado.length) console.warn(`ATENÇÃO — produtos sem nenhum resultado: ${semResultado.join(", ")}`);
  if (!resumo.totalResultados) throw new Error("A coleta terminou sem nenhum resultado (SEFAZ fora do ar ou página mudou). Nada será sincronizado. Veja dados/html/diagnostico-*.html.");
  // Falhas de rede: se mais de 40% das consultas falharam, a coleta não é confiável — termina com erro para o workflow não publicar.
  const termosTotal = resumo.produtosProcessados.reduce((t, p) => t + (p.termos || 0), 0);
  const falhasTotal = resumo.produtosProcessados.reduce((t, p) => t + p.falhas, 0);
  const problemas = resumo.produtosProcessados.reduce((t, p) => t + (p.paginasComProblema || 0), 0);
  console.log(`Consultas com falha: ${falhasTotal}/${termosTotal} · páginas bloqueadas/em manutenção: ${problemas}`);
  if (termosTotal && (falhasTotal + problemas) / termosTotal > 0.4) {
    process.exitCode = 1;
    console.error("ERRO: mais de 40% das consultas falharam ou voltaram bloqueadas. Dados NÃO devem ser sincronizados.");
  }
  if (resumo.incompleta) console.warn(`Coleta incompleta: ${pulados.length} produto(s) não coletado(s). O sincronizador só publica se a cobertura for suficiente.`);
  console.log(`Resumo: ${path.relative(ROOT_DIR, path.join(pastaSaida, "resumo-ultima-coleta.json"))}`);
  console.log("============================================");
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((erro) => {
    console.error("\nERRO NA COLETA:", erro.message);
    process.exitCode = 1;
  });
}

export { normalizar, converterPreco, correspondeAoProduto, extrairResultados, paginasDisponiveis };
