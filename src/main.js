import '@fontsource-variable/manrope';
import 'bpmn-js/dist/assets/diagram-js.css';
import 'bpmn-js/dist/assets/bpmn-js.css';

import exampleXml from './assets/exemplo.bpmn?raw';
import { mountReviewPanel } from './review-panel.js';
import { checklist, validateBpmn } from './validation/index.js';

const MAX_FILE_SIZE = 10 * 1024 * 1024;
const statuses = {
  fail: 'Ajuste necessário',
  review: 'Revisão manual',
  pass: 'Conforme',
  na: 'Não se aplica'
};
const statusOrder = Object.keys(statuses);
const checkModes = {
  automatic: 'Verificação automática',
  assisted: 'Verificação assistida',
  manual: 'Revisão manual'
};
const manualOptions = [
  ['pass', 'Conforme'],
  ['fail', 'Requer ajuste'],
  ['na', 'Não se aplica']
];

const byId = (id) => document.getElementById(id);
const fileInput = byId('file-input');
const dropZone = byId('drop-zone');
const results = byId('results');
const viewerNode = byId('viewer');
const diagramSelect = byId('diagram-select');
const dialog = byId('checklist-dialog');
const filters = Array.from(document.querySelectorAll('[data-filter]'));
const importButtons = ['select-file', 'load-example', 'new-file'].map(byId);
const viewerControls = ['zoom-out', 'zoom-in', 'zoom-fit'].map(byId);

let analysis;
let fileName;
let isExample = false;
let filter = 'all';
let busy = false;
let viewerBusy = false;
let dragDepth = 0;
let viewer;
let highlighted;
let selectedFinding;
let pendingFinding;
let locatingFinding = false;
let viewerReady = false;
let disposeReviewPanel;
const manualDecisions = new Map();

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function setImportStatus(message = '', state = '') {
  const activeNotice = analysis ? 'result-import-status' : 'import-status';
  for (const id of ['import-status', 'result-import-status']) {
    const notice = byId(id);
    notice.hidden = id !== activeNotice || !message;
    notice.textContent = id === activeNotice ? message : '';
    notice.dataset.state = state;
  }
}

function setViewerStatus(message = '') {
  const notice = byId('viewer-message');
  notice.hidden = !message;
  notice.textContent = message;
}

function setBusy(value) {
  busy = value;
  importButtons.forEach((button) => { button.disabled = value; });
  fileInput.disabled = value;
  diagramSelect.disabled = value || viewerBusy;
  dropZone.setAttribute('aria-busy', String(value));
}

function setViewerReady(value) {
  viewerReady = value;
  viewerControls.forEach((button) => { button.disabled = !value; });
}

function resolvedStatus(check) {
  return manualDecisions.get(check.id) ?? check.status;
}

function updateFindingButton(button) {
  const selected = Boolean(selectedFinding && selectedFinding.id === button.dataset.findingId &&
    (selectedFinding.diagramId || '') === button.dataset.findingDiagram);
  button.setAttribute('aria-pressed', String(selected));
}

function createFindingLink(text, id, label, diagramId) {
  const button = element('button', 'finding-link', text);
  button.type = 'button';
  button.title = `Localizar ${label || id} no diagrama`;
  button.dataset.findingId = id;
  button.dataset.findingDiagram = diagramId || '';
  updateFindingButton(button);
  button.addEventListener('click', () => {
    selectedFinding = { id, label, diagramId };
    pendingFinding = selectedFinding;
    results.querySelectorAll('.finding-link').forEach(updateFindingButton);
    void locatePendingFinding();
  });
  return button;
}

function displayFindings(check) {
  const list = element('ul', 'check-findings');
  for (const { message, elementId, label, diagramId } of check.findings) {
    const item = element('li');
    item.append(element('span', 'finding-message', message));
    if (elementId) item.append(createFindingLink(label || elementId, elementId, label, diagramId));
    list.append(item);
  }
  return list;
}

function displayManualActions(check) {
  const group = element('div', 'manual-actions');
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', `Parecer sobre ${check.title}`);
  for (const [status, label] of manualOptions) {
    const button = element('button', 'manual-action', label);
    button.type = 'button';
    button.dataset.manualCheck = check.id;
    button.dataset.manualStatus = status;
    button.setAttribute('aria-pressed', String(manualDecisions.get(check.id) === status));
    button.addEventListener('click', () => {
      if (manualDecisions.get(check.id) === status) manualDecisions.delete(check.id);
      else manualDecisions.set(check.id, status);
      renderResults();
      const replacement = Array.from(document.querySelectorAll('[data-manual-check]')).find(
        (candidate) => candidate.dataset.manualCheck === check.id && candidate.dataset.manualStatus === status
      );
      (replacement ?? filters.find((tab) => tab.dataset.filter === filter))?.focus({ preventScroll: true });
    });
    group.append(button);
  }
  return group;
}

function displayCheck(check) {
  const currentStatus = resolvedStatus(check);
  const item = element('article', 'check-card');
  item.dataset.status = currentStatus;

  const top = element('div', 'check-top');
  const copy = element('div', 'check-text');
  copy.append(element('div', 'check-section', check.section), element('h3', 'check-title', check.title));

  const badge = element('span', 'status-pill', statuses[currentStatus]);
  badge.dataset.status = currentStatus;
  if (manualDecisions.has(check.id)) badge.title = 'Parecer registrado pelo revisor';
  top.append(copy, badge);
  item.append(top, element('p', 'check-description', check.description));
  if (check.findings.length) item.append(displayFindings(check));
  if (check.status === 'review') item.append(displayManualActions(check));
  return item;
}

function renderResults() {
  const counts = { fail: 0, review: 0, pass: 0, na: 0 };
  for (const check of analysis.checks) counts[resolvedStatus(check)]++;
  for (const [status, count] of Object.entries(counts)) byId(`count-${status}`).textContent = count;
  byId('result-filename').textContent = fileName;
  byId('result-summary').textContent = `${analysis.checks.length} critérios EPROC · ${isExample ? 'Exemplo demonstrativo' : 'Arquivo analisado no navegador'}`;

  const visibleChecks = analysis.checks
    .filter((check) => filter === 'all' || resolvedStatus(check) === filter)
    .sort((first, second) => statusOrder.indexOf(resolvedStatus(first)) - statusOrder.indexOf(resolvedStatus(second)));
  byId('check-list').replaceChildren(...visibleChecks.map(displayCheck));
  byId('filter-message').hidden = visibleChecks.length !== 0;
  byId('filter-message').textContent = 'Nenhum item com esta situação.';
  filters.forEach((tab) => tab.setAttribute('aria-pressed', String(tab.dataset.filter === filter)));
}

function checkReferences(check) {
  return [check.reference, ...check.additionalReferences];
}

function searchText(value) {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('pt-BR').trim();
}

function renderCatalog() {
  const catalog = byId('catalog-content');
  const query = searchText(byId('catalog-search').value);
  const source = byId('catalog-source').value;
  const prefix = source === 'guide' ? 'Guia EPROC-SC' : 'Checklist original';
  const groups = new Map();
  for (const check of checklist) {
    const references = checkReferences(check);
    if (source !== 'all' && !references.some((reference) => reference.startsWith(prefix))) continue;
    if (query && !searchText([check.title, check.section, check.description, ...references].join(' ')).includes(query)) continue;
    if (!groups.has(check.section)) groups.set(check.section, []);
    groups.get(check.section).push(check);
  }

  catalog.replaceChildren();
  if (!groups.size) {
    catalog.append(element('p', '', 'Nenhum critério encontrado.'));
    return;
  }
  for (const [section, checks] of groups) {
    const card = element('section', 'catalog-section');
    const list = element('dl', 'catalog-list');
    for (const check of checks) {
      const detail = element('dd', '', check.description);
      detail.append(element('small', 'catalog-reference', [checkModes[check.type], ...checkReferences(check)].join(' · ')));
      list.append(element('dt', '', check.title), detail);
    }
    card.append(element('h3', '', section), list);
    catalog.append(card);
  }
}

function modelDiagrams() {
  return viewer?.getDefinitions()?.diagrams ?? [];
}

function renderDiagramPicker() {
  const diagrams = modelDiagrams();
  const options = diagrams.map((diagram, index) => {
    const label = diagram.name || diagram.plane?.bpmnElement?.name || `Diagrama ${index + 1}`;
    return new Option(label, String(index));
  });
  diagramSelect.replaceChildren(...options);
  byId('diagram-select-wrapper').hidden = diagrams.length < 2;
}

function fitDiagram() {
  if (!viewerReady) return;
  const canvas = viewer.get('canvas');
  const fit = canvas.zoom('fit-viewport', 'auto');
  canvas.zoom(fit * 0.94, 'auto');
}

function changeZoom(factor) {
  if (!viewerReady) return;
  const canvas = viewer.get('canvas');
  const currentZoom = canvas.zoom();
  canvas.zoom(Math.min(Math.max(currentZoom * factor, Math.min(currentZoom, 0.04)), 4), 'auto');
}

function warnForViewerIssues(warnings = []) {
  if (warnings.length) {
    setViewerStatus('A visualização pode estar incompleta. O relatório contém o resultado da leitura do modelo.');
  } else {
    setViewerStatus();
  }
}

async function importDiagram(xml) {
  highlighted = undefined;
  setViewerReady(false);
  byId('diagram-select-wrapper').hidden = true;
  setViewerStatus('Carregando visualização…');
  try {
    if (!viewer) {
      const { default: Viewer } = await import('bpmn-js/lib/NavigatedViewer');
      viewer = new Viewer({ container: viewerNode });
    } else {
      viewer.clear();
    }

    const { warnings } = await viewer.importXML(xml);
    renderDiagramPicker();
    setViewerReady(true);
    fitDiagram();
    warnForViewerIssues(warnings);
  } catch {
    renderDiagramPicker();
    setViewerStatus('A visualização gráfica está indisponível. Você pode consultar as verificações na lista.');
  }
}

async function openDiagram(index) {
  const diagram = modelDiagrams()[index];
  if (!diagram) return false;
  viewerBusy = true;
  diagramSelect.disabled = true;
  highlighted = undefined;
  setViewerReady(false);
  try {
    const { warnings } = await viewer.open(diagram);
    diagramSelect.value = String(index);
    setViewerReady(true);
    fitDiagram();
    syncFindingHighlight();
    warnForViewerIssues(warnings);
    return true;
  } catch {
    setViewerStatus('Esta visualização gráfica está indisponível.');
    return false;
  } finally {
    viewerBusy = false;
    diagramSelect.disabled = busy;
    void locatePendingFinding();
  }
}

function syncFindingHighlight() {
  if (!viewer || !viewerReady) return false;
  const canvas = viewer.get('canvas');
  const id = selectedFinding?.id;
  const visible = Boolean(id && viewer.get('elementRegistry').get(id));
  if (highlighted && (highlighted !== id || !visible)) {
    canvas.removeMarker(highlighted, 'finding-highlight');
    highlighted = undefined;
  }
  if (visible && highlighted !== id) {
    canvas.addMarker(id, 'finding-highlight');
    highlighted = id;
  }
  return visible;
}

async function locatePendingFinding() {
  if (busy || viewerBusy || locatingFinding) return;
  locatingFinding = true;
  try {
    while (pendingFinding && !busy && !viewerBusy) {
      const finding = pendingFinding;
      pendingFinding = undefined;
      await locateFinding(finding);
    }
  } finally {
    locatingFinding = false;
  }
}

async function locateFinding(finding) {
  const { id, label, diagramId } = finding;
  if (!viewer) {
    setViewerStatus('A visualização gráfica está indisponível.');
    return;
  }
  const registry = viewer.get('elementRegistry');
  const diagrams = modelDiagrams();
  const targetDiagram = diagramId ? diagrams.findIndex((diagram) => diagram.id === diagramId) : -1;
  if (targetDiagram >= 0) {
    if (!viewerReady || Number(diagramSelect.value) !== targetDiagram) await openDiagram(targetDiagram);
  } else if (!viewerReady || !registry.get(id)) {
    const index = diagrams.findIndex((diagram) => diagram.plane?.planeElement?.some((item) => item?.bpmnElement?.id === id));
    if (index !== -1) await openDiagram(index);
  }

  if (finding !== selectedFinding) return;
  if (!syncFindingHighlight()) {
    setViewerStatus(`O elemento ${label || id} não aparece na visualização disponível.`);
    return;
  }

  viewer.get('canvas').scrollToElement(id, 26);
  setViewerStatus();
  byId('viewer-shell').scrollIntoView({ block: 'nearest' });
}

function decodeXml(buffer) {
  const bytes = new Uint8Array(buffer);
  const declaration = /^(<\?xml\s[^>]*?\bencoding\s*=\s*)(['"])([^'"]+)\2/i;
  let encoding;
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0x3c && bytes[1] === 0)) {
    encoding = 'utf-16le';
  } else if ((bytes[0] === 0xfe && bytes[1] === 0xff) || (bytes[0] === 0 && bytes[1] === 0x3c)) {
    encoding = 'utf-16be';
  } else {
    const prefix = new TextDecoder().decode(bytes.subarray(0, 256));
    encoding = declaration.exec(prefix)?.[3] || 'utf-8';
  }
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes).replace(declaration, '$1$2UTF-8$2');
  } catch {
    throw new Error('Não foi possível ler a codificação do arquivo. Exporte o BPMN em UTF-8 e tente novamente.');
  }
}

async function analyze(name, readXml, example = false) {
  if (busy || viewerBusy) return;
  setBusy(true);
  setImportStatus('Analisando o arquivo…', 'loading');
  try {
    const xml = await readXml();
    const nextAnalysis = await validateBpmn(xml);

    analysis = nextAnalysis;
    fileName = name;
    isExample = example;
    selectedFinding = undefined;
    pendingFinding = undefined;
    manualDecisions.clear();
    filter = 'all';
    renderResults();
    disposeReviewPanel?.();
    disposeReviewPanel = mountReviewPanel(byId('review-assistant'), { analysis, xml, createFindingLink });
    setImportStatus();

    const notice = byId('analysis-warnings');
    const warningList = byId('analysis-warning-list');
    const warnings = analysis.warnings ?? [];
    notice.hidden = !warnings.length;
    warningList.replaceChildren(...warnings.map((warning) => element('li', '', warning)));

    results.hidden = false;
    byId('result-heading').focus({ preventScroll: true });
    results.scrollIntoView({ block: 'start' });
    await importDiagram(xml);
  } catch (error) {
    setImportStatus(error.message || 'Não foi possível analisar o arquivo.', 'error');
  } finally {
    setBusy(false);
    void locatePendingFinding();
  }
}

function importFile(file) {
  if (!file || busy || viewerBusy) return;
  if (!/\.(bpmn|xml)$/i.test(file.name)) {
    setImportStatus('Selecione um arquivo com a extensão .bpmn ou .xml.', 'error');
    return;
  }
  if (file.size > MAX_FILE_SIZE) {
    setImportStatus('O arquivo ultrapassa o limite de 10 MB. Exporte um diagrama menor e tente novamente.', 'error');
    return;
  }
  void analyze(file.name, async () => decodeXml(await file.arrayBuffer()));
}

function downloadReport() {
  if (!analysis) return;
  const parts = [
    'AutoSuporte v2 · Relatório de revisão BPMN',
    `Arquivo — ${fileName}`,
    `Relatório gerado em ${new Intl.DateTimeFormat('pt-BR', { dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo' }).format(new Date())} (Brasília)`,
    'Referências — Guia de Notação e Modelagem de Processos EPROC-SC (novembro de 2026) e checklist original',
    isExample ? 'Origem — Exemplo demonstrativo' : 'Origem — Arquivo importado',
    'Use o relatório como apoio à revisão do processo.',
    ''
  ];
  if (analysis.warnings?.length) {
    parts.push('Avisos de leitura', ...analysis.warnings.map((warning) => `  • ${warning}`), '');
  }
  for (const check of analysis.checks) {
    const decision = manualDecisions.has(check.id) ? ' (parecer do revisor)' : '';
    parts.push(`[${statuses[resolvedStatus(check)]}${decision}] ${check.section} — ${check.title}`, check.description, ...checkReferences(check));
    for (const { label, elementId, message, diagramId } of check.findings) {
      const location = [label, elementId && label !== elementId ? elementId : '', diagramId].filter(Boolean).join(' · ');
      parts.push(`  • ${location ? `${location} — ` : ''}${message}`);
    }
    parts.push('');
  }

  const url = URL.createObjectURL(new Blob([parts.join('\r\n')], { type: 'text/plain;charset=utf-8' }));
  const link = element('a');
  link.href = url;
  link.download = `${fileName.replace(/\.(bpmn|xml)$/i, '')}-revisao-eproc.txt`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

for (const id of ['select-file', 'new-file']) byId(id).addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  const [file] = fileInput.files;
  fileInput.value = '';
  importFile(file);
});

dropZone.addEventListener('dragenter', (event) => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  dragDepth++;
  dropZone.classList.add('is-dragover');
});
dropZone.addEventListener('dragover', (event) => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
});
dropZone.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) dropZone.classList.remove('is-dragover');
});
dropZone.addEventListener('drop', (event) => {
  event.preventDefault();
  dragDepth = 0;
  dropZone.classList.remove('is-dragover');
  if (event.dataTransfer.files.length > 1) {
    setImportStatus('Arraste um arquivo BPMN por vez.', 'error');
    return;
  }
  importFile(event.dataTransfer.files[0]);
});
byId('load-example').addEventListener('click', () => {
  void analyze('Exemplo de serviço público.bpmn', () => exampleXml, true);
});
byId('download-report').addEventListener('click', downloadReport);
byId('zoom-in').addEventListener('click', () => changeZoom(1.25));
byId('zoom-out').addEventListener('click', () => changeZoom(0.8));
byId('zoom-fit').addEventListener('click', fitDiagram);
diagramSelect.addEventListener('change', () => { void openDiagram(Number(diagramSelect.value)); });

filters.forEach((tab) => tab.addEventListener('click', () => {
  filter = tab.dataset.filter;
  renderResults();
}));

renderCatalog();
byId('catalog-search').addEventListener('input', renderCatalog);
byId('catalog-source').addEventListener('change', renderCatalog);
document.querySelectorAll('[data-open-checklist]').forEach((button) => {
  button.addEventListener('click', () => dialog.showModal());
});
byId('close-checklist').addEventListener('click', () => dialog.close());
