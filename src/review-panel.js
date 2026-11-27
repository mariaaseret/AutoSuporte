import './review-panel.css';
import { suggestReview } from './review-assistant.js';
import { prioritizeReview, reviewPlanAvailability } from './review-plan.js';

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function button(label, className) {
  const node = element('button', className, label);
  node.type = 'button';
  return node;
}

function suggestionItem(suggestion, locateFinding) {
  const item = element('li', 'review-suggestion');
  item.append(element('h3', '', suggestion.title), element('p', '', suggestion.action));
  if (suggestion.rationale) item.append(element('p', 'review-rationale', suggestion.rationale));
  if (suggestion.draft) item.append(element('p', 'review-draft', `Exemplo de redação — ${suggestion.draft}`));
  if (suggestion.elementId) {
    const locate = button(`Localizar ${suggestion.label || suggestion.elementId}`, 'finding-link');
    locate.addEventListener('click', () => { void locateFinding(suggestion.elementId, suggestion.label); });
    item.append(locate);
  }
  return item;
}

export function mountReviewPanel(container, { analysis, xml, locateFinding }) {
  const panel = element('details', 'review-panel');
  const summary = element('summary', 'review-summary', 'Assistente de revisão');
  const body = element('div', 'review-body');
  const heading = element('h2', 'review-heading', 'Sugestões automáticas');
  const status = element('p', 'review-status');
  status.setAttribute('role', 'status');
  const list = element('ol', 'review-suggestions');
  const ai = element('div', 'review-ai');
  const modelStatus = element('p', 'review-status');
  modelStatus.setAttribute('role', 'status');
  const generate = button('Priorizar com IA', 'button button-quiet');
  const cancel = button('Cancelar', 'button button-quiet');
  generate.hidden = true;
  cancel.hidden = true;
  ai.hidden = true;
  ai.append(modelStatus, generate, cancel);
  body.append(heading, status, list, ai);
  panel.append(summary, body);
  container.replaceChildren(panel);

  let disposed = false;
  let loaded = false;
  let suggestions = [];
  let request;

  panel.addEventListener('toggle', async () => {
    if (!panel.open || loaded || disposed) return;
    loaded = true;
    status.textContent = 'Organizando as sugestões de revisão…';
    try {
      suggestions = await suggestReview(analysis, xml);
      if (disposed) return;
      status.textContent = suggestions.length
        ? 'Use estas sugestões para planejar os ajustes. Registre seu parecer nos itens do checklist.'
        : 'O assistente não encontrou sugestões específicas para este arquivo. Você pode revisar os itens do checklist abaixo.';
      list.replaceChildren(...suggestions.map((suggestion) => suggestionItem(suggestion, locateFinding)));
      if (suggestions.length < 2) return;

      const availability = await reviewPlanAvailability();
      if (disposed) return;
      ai.hidden = false;
      if (['available', 'downloadable', 'downloading'].includes(availability)) {
        generate.hidden = false;
        modelStatus.textContent = availability === 'available'
          ? 'A IA do navegador pode ordenar os próximos passos. O processamento é local.'
          : 'A IA do navegador pode ordenar os próximos passos. O primeiro uso pode exigir o download do modelo pelo navegador.';
      } else {
        modelStatus.textContent = 'A priorização com IA depende de um navegador e dispositivo compatíveis. As sugestões automáticas estão disponíveis acima.';
      }
    } catch {
      if (!disposed) status.textContent = 'As sugestões estão indisponíveis para este arquivo. Continue a revisão pelo checklist.';
    }
  });

  generate.addEventListener('click', async () => {
    const controller = new AbortController();
    request = controller;
    generate.disabled = true;
    cancel.hidden = false;
    modelStatus.textContent = 'Preparando a IA no seu dispositivo…';
    try {
      const ranked = await prioritizeReview(suggestions, analysis.checks, {
        signal: controller.signal,
        onDownload(monitor) {
          monitor.addEventListener('downloadprogress', ({ loaded: progress }) => {
            if (controller.signal.aborted || disposed) return;
            modelStatus.textContent = progress < 1
              ? `Baixando o modelo do navegador · ${Math.round(progress * 100)}%`
              : 'Organizando os próximos passos…';
          });
        }
      });
      if (controller.signal.aborted || disposed) return;
      heading.textContent = 'Roteiro priorizado pela IA';
      list.replaceChildren(...ranked.map((suggestion) => suggestionItem(suggestion, locateFinding)));
      modelStatus.textContent = 'Confira se a ordem proposta faz sentido para este processo.';
    } catch {
      if (!disposed) modelStatus.textContent = controller.signal.aborted
        ? 'Priorização cancelada. Continue com as sugestões disponíveis acima.'
        : 'A IA do navegador não conseguiu priorizar as sugestões. Continue com a ordem disponível acima.';
    } finally {
      request = undefined;
      generate.disabled = false;
      if (document.activeElement === cancel) generate.focus();
      cancel.hidden = true;
    }
  });
  cancel.addEventListener('click', () => request?.abort());

  return () => {
    disposed = true;
    request?.abort();
  };
}
