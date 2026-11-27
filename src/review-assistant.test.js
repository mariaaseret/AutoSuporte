import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

import { suggestReview } from './review-assistant.js';
import { validateBpmn } from './validation/index.js';

const sampleXml = await readFile(new URL('./assets/exemplo.bpmn', import.meta.url), 'utf8');

test('propõe um resultado de evento com base na atividade imediatamente anterior', async () => {
  const analysis = await validateBpmn(sampleXml);
  const source = structuredClone(analysis);

  const suggestions = await suggestReview(analysis, sampleXml);
  const endEvent = suggestions.find(({ elementId }) => elementId === 'Fim_Complementacao');

  assert.equal(endEvent.checkId, 'legendas-eventos');
  assert.equal(endEvent.draft, 'Complementação solicitada');
  assert.match(endEvent.rationale, /Solicitar complementação/);
  assert.equal(endEvent.source, 'checklist');
  assert.deepEqual(analysis, source);
});

test('prioriza fluxo padrão ausente, identifica as alternativas e pede confirmação', async () => {
  const xml = sampleXml.replace(' default="Fluxo_DocumentacaoCompleta"', '');
  const suggestions = await suggestReview(await validateBpmn(xml), xml);

  assert.equal(suggestions[0].checkId, 'fluxo-padrao');
  assert.equal(suggestions[0].elementId, 'Gateway_Documentacao');
  assert.match(suggestions[0].rationale, /“Completa”, “Incompleta”/);
  assert.match(suggestions[0].action, /Confirme com o responsável/);
  assert.equal(suggestions[0].draft, undefined);
});

test('rascunha condição explícita quando a pergunta e a saída permitem inferência', async () => {
  const xml = sampleXml.replace('name="Completa" sourceRef=', 'name="SIM" sourceRef=');
  const suggestions = await suggestReview(await validateBpmn(xml), xml);
  const genericBranch = suggestions.find(({ elementId }) => elementId === 'Fluxo_DocumentacaoCompleta');

  assert.equal(genericBranch.checkId, 'legendas-gateways');
  assert.equal(genericBranch.draft, 'Documentação completa');
});

test('sugere um nome no infinitivo preservando o objeto e o sistema', async () => {
  const xml = sampleXml.replace('Conferir documentação (Portal de Serviços)', 'Conferência da documentação (Portal de Serviços)');
  const suggestions = await suggestReview(await validateBpmn(xml), xml);

  assert.equal(suggestions.find(({ elementId }) => elementId === 'Tarefa_Conferir').draft, 'Conferir a documentação (Portal de Serviços)');
  assert.ok(suggestions.length <= 6);
  const elementIds = suggestions.map(({ elementId }) => elementId).filter(Boolean);
  assert.equal(new Set(elementIds).size, elementIds.length);
});

test('mantém a orientação mesmo sem XML e indica a documentação nos gateways por evento', async () => {
  const analysis = {
    checks: [{
      id: 'fluxo-padrao',
      status: 'fail',
      findings: [{
        elementId: 'Gateway_Evento',
        severity: 'fail',
        message: 'Registre o caminho esperado na documentação deste gateway.'
      }]
    }]
  };

  const [suggestion] = await suggestReview(analysis, '<xml-invalido');
  assert.equal(suggestion.elementId, 'Gateway_Evento');
  assert.equal(suggestion.draft, 'Caminho esperado: [nome da saída]');
  assert.match(suggestion.action, /documentação do gateway/);
});
