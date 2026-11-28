// Testes das funções de rede do coletor (sem internet).
import { decodificarHtml, detectarProblemaPagina, lerRetryAfter, converterPreco } from "./rede.js";

const latin1 = Buffer.from("FEIJÃO CARIOCA 1KG — Há 2 dia(s)", "latin1");
const utf8 = Buffer.from("FEIJÃO CARIOCA 1KG — Há 2 dia(s)", "utf8");
const casos = [
  ["decodifica ISO-8859-1 sem cabeçalho", () => decodificarHtml(Buffer.from("FEIJÃO Há", "latin1")) === "FEIJÃO Há"],
  ["decodifica UTF-8 sem cabeçalho", () => decodificarHtml(Buffer.from("FEIJÃO Há", "utf8")) === "FEIJÃO Há"],
  ["cabeçalho ISO-8859-1", () => decodificarHtml(Buffer.from("AÇÚCAR", "latin1"), "text/html; charset=ISO-8859-1") === "AÇÚCAR"],
  ["cabeçalho UTF-8 mentindo (bytes latin1)", () => decodificarHtml(Buffer.from("AÇÚCAR", "latin1"), "text/html; charset=utf-8") === "AÇÚCAR"],
  ["ASCII puro", () => decodificarHtml(Buffer.from("ARROZ"), "") === "ARROZ"],
  ["página curta", () => detectarProblemaPagina("<html></html>") === "resposta_vazia_ou_curta"],
  ["captcha", () => detectarProblemaPagina("<html>" + "x".repeat(500) + " Please complete the CAPTCHA</html>") === "bloqueio_ou_captcha"],
  ["manutenção", () => detectarProblemaPagina("<html>" + "x".repeat(500) + " Sistema em manutenção</html>") === "site_em_manutencao"],
  ["página normal sem resultados", () => detectarProblemaPagina("<html>" + "x".repeat(600) + "</html>") === "sem_resultados"],
  ["Retry-After em segundos", () => lerRetryAfter("5") === 5000],
  ["Retry-After limitado a 60 s", () => lerRetryAfter("600") === 60000],
  ["Retry-After inválido", () => lerRetryAfter("abc") === null && lerRetryAfter(null) === null],
  ["preço R$ 6,99", () => converterPreco("R$ 6,99") === 6.99],
  ["preço R$ 1.234,56", () => converterPreco("R$ 1.234,56") === 1234.56],
  ["preço 6.99", () => converterPreco("6.99") === 6.99],
  ["preço milhar sem vírgula 1.234", () => converterPreco("1.234") === 1234],
  ["preço vazio", () => converterPreco("") === null && converterPreco("abc") === null]
];
let falhas = 0;
for (const [nome, fn] of casos) {
  let ok = false; try { ok = fn(); } catch (e) { console.error(e.message); }
  console.log(`${ok ? "OK" : "FALHOU"} | ${nome}`);
  if (!ok) falhas++;
}
if (falhas) process.exit(1);
console.log(`\n${casos.length} verificações de rede aprovadas.`);
