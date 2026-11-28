// Skeleton loading: marcadores cinza animados enquanto os preços chegam. Os formatos imitam os componentes reais
// (card, linha, comparação, chips) para a tela não "pular" quando o conteúdo aparece.
const criar = (classe, estilo) => { const d = document.createElement("div"); d.className = classe; if (estilo) d.style.cssText = estilo; d.setAttribute("aria-hidden", "true"); return d; };

export const cardsEsqueleto = (n = 4) => Array.from({ length: n }, () => criar("card esqueleto"));
export const linhasEsqueleto = (n = 3) => Array.from({ length: n }, () => criar("row esqueleto"));
export const comparacaoEsqueleto = (n = 3) => Array.from({ length: n }, () => criar("cmp esqueleto"));
export const chipsEsqueleto = (larguras = [84, 64, 96, 72, 88]) => larguras.map(w => criar("chip esqueleto", `width:${w}px`));
export const blocoEsqueleto = (altura = 120) => criar("esq-bloco esqueleto", `height:${altura}px`);

// Marca o contêiner como "ocupado" para leitores de tela e troca o conteúdo.
export function mostrarEsqueleto(caixa, filhos) {
    if (!caixa) return;
    caixa.setAttribute("aria-busy", "true");
    caixa.replaceChildren(...filhos);
}
export function fimEsqueleto(caixa) { caixa?.removeAttribute("aria-busy"); }
