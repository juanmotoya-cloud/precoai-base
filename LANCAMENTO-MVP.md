# Checklist do MVP — PreçoAí

## Já corrigido neste pacote
- Catálogo v2: critérios de inclusão que nunca batiam (carne bovina, ovos, macaxeira, temperos) agora funcionam; exclusões ampliadas (leite de coco, creme de leite, batata palha, produtos "sabor X", limpeza com cheiro de laranja etc.).
- Ovos agora comparam por ovo (C/12, 30 UN, dúzia); iogurte, chá e temperos comparam por kg.
- Lojas sem coordenada não somem mais do ranking de Manaus inteira.
- Coletor: 3 tentativas com espera, falha numa página não perde as outras, aborta se vier zero resultados.
- Busca: palavra por início (sal ≠ salsicha), plural, sinônimos (aipim = macaxeira), erro de digitação, ordem por relevância, mínimo de 2 letras, data da nota mais recente na tela.
- `npm test` roda 60+ verificações (catálogo, filtros, coordenadas, busca).

## Novidades da v3
- Busca por marca, filtros (marca, mercado, ordem), modo "Todas as ofertas", coleta por marca, tela de Cesta/Favoritos, manifest do app.
- Depois da primeira coleta completa: `cd coletor-sefaz && npm run auditar` e acrescente em `js/marcas.js` as marcas que aparecerem na lista "faltam no dicionário".

## Coletor SEFAZ — correções da v3.3
- **Bug real:** o filtro global "pet" descartava óleo de soja em garrafa PET (ex.: "OLEO DE SOJA PET 900ML"). Removido.
- **Acentos:** a página é decodificada como UTF-8 se for válida e como ISO-8859-1 se não for (antes fixo em latin1).
- **Tentativas:** 3 tentativas com espera crescente e respeito ao `Retry-After`; erro 404/403 não é repetido.
- **Diagnóstico:** página sem cartões é classificada (bloqueio/captcha, manutenção, resposta curta, ou simplesmente sem resultados) e as primeiras são salvas em `dados/html/diagnostico-*.html`.
- **Prazo:** `--tempo-maximo-min=135` no workflow: para antes do corte de 150 min do GitHub e marca a coleta como incompleta.
- **Retomar:** `npm run coletar:retomar` reaproveita produtos coletados há menos de 12 h sem falhas.
- **Confiabilidade:** mais de 40% de consultas com falha ou bloqueadas encerra com erro (o workflow não sincroniza).
- **Preço:** "1.234" (milhar sem vírgula) agora vira 1234; termos duplicados são ignorados; pausas com variação de ±20%.
- `npm test` inclui `testar-rede.js` (17 verificações).

## Antes de publicar (nesta ordem)
1. `cd coletor-sefaz && npm ci && npm test`
2. `npm run coletar:teste-real` e confira o JSON gerado.
3. Firebase → Firestore → Regras: publicar `firestore.rules`.
4. GitHub → Secrets: `FIREBASE_SERVICE_ACCOUNT` (JSON da chave; nunca no repositório).
5. Actions → "Atualizar preços" → Run workflow. Conferir "gravados e conferidos" no log.
6. Publicar o site: `firebase deploy --only hosting` (https automático).
7. Google Cloud → Credenciais → restringir a chave de API do navegador ao seu domínio.
8. Testar no celular: Home, categoria, produto, busca ("arros", "aipim", "ovo"), localização.
9. Ligar o agendamento (descomentar `schedule` no workflow).

## Depois do MVP
- Separar "Temperos" em produtos próprios (cominho, colorau, pimenta).
- Página Mapa ainda mostra "Em breve" (Cesta e Favoritos já funcionam).
- Termos de uso/política de privacidade e citação da fonte SEFAZ-AM.
