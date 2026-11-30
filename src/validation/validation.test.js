import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { checklist, validateBpmn } from './index.js';

const document = body => `<?xml version="1.0" encoding="UTF-8"?>
  <bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
    xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
    xmlns:di="http://www.omg.org/spec/DD/20100524/DI"
    targetNamespace="https://example.invalid/bpmn">
    ${body}
  </bpmn:definitions>`;

const processXml = body => `<bpmn:process id="Processo" name="Analisar solicitação">${body}</bpmn:process>`;
const flow = (id, from, to, name = '') =>
  `<bpmn:sequenceFlow id="${id}" sourceRef="${from}" targetRef="${to}" name="${name}" />`;
const start = '<bpmn:startEvent id="Inicio" name="Solicitação recebida" />';
const end = '<bpmn:endEvent id="Fim" name="Solicitação analisada" />';
const check = (result, id) => result.checks.find(item => item.id === id);

test('a amostra selecionável tem um achado com vínculo e mantém os documentos para revisão', async () => {
  const xml = await readFile(new URL('../assets/exemplo.bpmn', import.meta.url), 'utf8');
  const result = await validateBpmn(xml);

  assert.equal(result.diagramCount, 1);
  assert.equal(result.processCount, 1);
  assert.equal(result.warnings.length, 0);
  assert.equal(result.checks.length, checklist.length);
  assert.equal(new Set(checklist.map(item => item.id)).size, checklist.length);

  const failures = result.checks.filter(item => item.status === 'fail');
  assert.deepEqual(failures.map(item => item.id), ['legendas-eventos']);
  assert.deepEqual(failures[0].findings.map(item => item.elementId), ['Fim_Complementacao']);
  assert.equal(check(result, 'cartao-taiga').status, 'review');
  assert.equal(check(result, 'eventos-temporais').status, 'na');
});

test('o catálogo da v2 preserva as referências do checklist e identifica a seção do guia', async () => {
  const byId = new Map(checklist.map(item => [item.id, item]));

  assert.match(byId.get('cartao-taiga').reference, /^Checklist original/);
  assert.match(byId.get('fluxo-padrao').reference, /^Checklist original/);
  assert.ok(byId.get('fluxo-padrao').additionalReferences.some(reference => reference.includes('§4.4')));
  assert.match(byId.get('cores-preenchimento').reference, /^Guia EPROC-SC · §2\.1\.3$/);
  assert.ok(checklist.every(item => Array.isArray(item.additionalReferences)));

  const sourceSections = new Set(checklist.flatMap(item => [item.reference, ...item.additionalReferences]).flatMap(reference =>
    [...reference.matchAll(/§([2-7])\b/g)].map(match => match[1])
  ));
  assert.deepEqual([...sourceSections].sort(), ['2', '3', '4', '5', '6', '7']);
});

test('identifica saídas exclusivas pelo fluxo do XML, sem exigir legenda na convergência', async () => {
  const decision = (firstPath, secondPath) => document(processXml(`
    ${start}
    <bpmn:task id="Analisar" name="Analisar documentação (Sistema)" />
    <bpmn:exclusiveGateway id="Decisao" default="Caminho1" />
    <bpmn:exclusiveGateway id="Convergencia" />
    ${end}
    ${flow('Fluxo0', 'Inicio', 'Analisar')}
    ${flow('Fluxo1', 'Analisar', 'Decisao')}
    ${flow('Caminho1', 'Decisao', 'Convergencia', firstPath)}
    ${flow('Caminho2', 'Decisao', 'Convergencia', secondPath)}
    ${flow('FluxoFinal', 'Convergencia', 'Fim')}
  `));

  const valid = await validateBpmn(decision('Completa', 'Incompleta'));
  assert.equal(valid.diagramCount, 0);
  assert.equal(check(valid, 'legendas-gateways').status, 'pass');
  assert.equal(check(valid, 'fluxo-padrao').status, 'review');
  assert.deepEqual(check(valid, 'fluxo-padrao').findings.map(item => item.elementId), ['Caminho1']);
  assert.equal(check(valid, 'tarefa-gateway').status, 'review');
  assert.equal(check(valid, 'tarefa-gateway').findings.length, 0);

  const invalid = await validateBpmn(decision('', 'NÃO!'));
  const exclusive = check(invalid, 'legendas-gateways');
  assert.equal(exclusive.status, 'fail');
  assert.deepEqual(exclusive.findings.map(item => item.elementId), ['Caminho1', 'Caminho2']);
});

test('solicita fluxo padrão em decisões não paralelas e em atividades com saídas condicionais', async () => {
  const splits = [
    'exclusiveGateway id="Ramo"',
    'inclusiveGateway id="Ramo"',
    'complexGateway id="Ramo"',
    'task id="Ramo" name="Analisar pedido"'
  ];

  for (const split of splits) {
    const result = await validateBpmn(document(processXml(`
      ${start}<bpmn:${split} />${end}
      ${flow('Entrada', 'Inicio', 'Ramo')}
      <bpmn:sequenceFlow id="CaminhoA" sourceRef="Ramo" targetRef="Fim" name="Aprovado">
        <bpmn:conditionExpression>aprovado</bpmn:conditionExpression>
      </bpmn:sequenceFlow>
      ${flow('CaminhoB', 'Ramo', 'Fim', 'Rejeitado')}
    `)));

    const item = check(result, 'fluxo-padrao');
    assert.equal(item.status, 'fail', split);
    assert.deepEqual(item.findings.map(({ elementId, severity }) => [elementId, severity]), [['Ramo', 'fail']]);
    assert.match(item.findings[0].message, /Defina uma das saídas como fluxo padrão/);
  }
});

test('isenta saídas paralelas e exige documentar o caminho esperado em decisões baseadas em eventos', async () => {
  const fixture = branch => document(processXml(`
    ${start}${branch}
    <bpmn:receiveTask id="ReceberA" name="Receber confirmação" />
    <bpmn:receiveTask id="ReceberB" name="Receber cancelamento" />
    ${end}
    ${flow('Entrada', 'Inicio', 'Ramo')}
    ${flow('CaminhoA', 'Ramo', 'ReceberA')}
    ${flow('CaminhoB', 'Ramo', 'ReceberB')}
    ${flow('SaidaA', 'ReceberA', 'Fim')}
    ${flow('SaidaB', 'ReceberB', 'Fim')}
  `));

  for (const parallel of [
    '<bpmn:parallelGateway id="Ramo" />',
    '<bpmn:eventBasedGateway id="Ramo" eventGatewayType="Parallel" instantiate="true" />',
    '<bpmn:task id="Ramo" name="Iniciar atendimento" />'
  ]) {
    const result = await validateBpmn(fixture(parallel));
    assert.equal(check(result, 'fluxo-padrao').status, 'na', parallel);
  }

  const eventBased = doc => fixture(`<bpmn:eventBasedGateway id="Ramo">
    <bpmn:documentation>${doc}</bpmn:documentation>
  </bpmn:eventBasedGateway>`);

  for (const text of ['', 'Caminho esperado: \n outra anotação']) {
    const missing = check(await validateBpmn(eventBased(text)), 'fluxo-padrao');
    assert.equal(missing.status, 'fail');
    assert.equal(missing.findings[0].elementId, 'Ramo');
    assert.match(missing.findings[0].message, /documentação deste gateway/);
  }

  const documented = check(await validateBpmn(eventBased('Nota da decisão.\nCaminho esperado: Receber confirmação')), 'fluxo-padrao');
  assert.equal(documented.status, 'review');
  assert.equal(documented.findings[0].elementId, 'Ramo');
});

test('mantém os fluxos padrão definidos para revisão mesmo quando outra decisão tem uma pendência', async () => {
  const result = await validateBpmn(document(processXml(`
    ${start}
    <bpmn:exclusiveGateway id="SemPadrao" />
    <bpmn:exclusiveGateway id="ComPadrao" default="SaidaEsperada" />
    ${end}
    ${flow('Entrada', 'Inicio', 'SemPadrao')}
    ${flow('CaminhoA', 'SemPadrao', 'ComPadrao', 'Recebido')}
    ${flow('CaminhoB', 'SemPadrao', 'Fim', 'Cancelado')}
    ${flow('SaidaEsperada', 'ComPadrao', 'Fim', 'Aprovado')}
    ${flow('SaidaAlternativa', 'ComPadrao', 'Fim', 'Arquivado')}
  `)));

  const item = check(result, 'fluxo-padrao');
  assert.equal(item.status, 'fail');
  assert.deepEqual(item.findings.map(({ elementId, severity }) => [elementId, severity]), [
    ['SemPadrao', 'fail'],
    ['SaidaEsperada', 'review']
  ]);
});

test('ignora piscina sem fluxo detalhado e separa os eventos de subprocessos', async () => {
  const result = await validateBpmn(document(`
    ${processXml(`<bpmn:subProcess id="Interno" name="Analisar documento">${start}${end}</bpmn:subProcess>`)}
    <bpmn:collaboration id="Colaboracao">
      <bpmn:participant id="Piscina" processRef="Processo" name="Análise do pedido" />
      <bpmn:participant id="Externo" name="Órgão externo" />
    </bpmn:collaboration>
  `));

  for (const id of ['inicio-piscina', 'fim-piscina']) {
    const item = check(result, id);
    assert.equal(item.status, 'fail');
    assert.deepEqual(item.findings.map(finding => finding.elementId), ['Piscina']);
  }

  assert.equal(check(result, 'nome-processo').status, 'review');
  assert.equal(check(result, 'nome-processo').findings[0].elementId, 'Piscina');
});

test('sinaliza prazo genérico e mantém contexto semântico para revisão', async () => {
  const result = await validateBpmn(document(processXml(`
    ${start}
    <bpmn:task id="SemNome" name="  " />
    <bpmn:intermediateCatchEvent id="Prazo" name="Aguardar período!">
      <bpmn:timerEventDefinition>
        <bpmn:timeDuration>P5D</bpmn:timeDuration>
      </bpmn:timerEventDefinition>
    </bpmn:intermediateCatchEvent>
    <bpmn:intermediateCatchEvent id="Condicao" name="Documentos recebidos">
      <bpmn:conditionalEventDefinition>
        <bpmn:condition>documentosRecebidos</bpmn:condition>
      </bpmn:conditionalEventDefinition>
    </bpmn:intermediateCatchEvent>
    ${end}
  `)));

  assert.equal(check(result, 'rotulos-atividades').status, 'fail');
  assert.equal(check(result, 'sistema-atividades').status, 'review');
  assert.equal(check(result, 'eventos-temporais').status, 'fail');
  assert.equal(check(result, 'eventos-temporais').findings[0].elementId, 'Prazo');
  assert.equal(check(result, 'eventos-condicionais').status, 'review');
});

test('avalia se um fluxo de mensagem conecta piscinas diferentes', async () => {
  const message = target => document(`
    ${processXml(`${start}<bpmn:task id="Receber" name="Receber pedido" />${end}`)}
    <bpmn:collaboration id="Colaboracao">
      <bpmn:participant id="Piscina" processRef="Processo" name="Analisar solicitação" />
      <bpmn:participant id="Externo" name="Órgão externo" />
      <bpmn:messageFlow id="Mensagem" sourceRef="Receber" targetRef="${target}" />
    </bpmn:collaboration>
  `);

  const valid = await validateBpmn(message('Externo'));
  assert.equal(check(valid, 'fluxos-mensagem').status, 'pass');

  const invalid = await validateBpmn(message('Piscina'));
  assert.equal(check(invalid, 'fluxos-mensagem').status, 'fail');
  assert.equal(check(invalid, 'fluxos-mensagem').findings[0].elementId, 'Mensagem');
});

test('recomenda a revisão de uma interseção detectada nas coordenadas do diagrama', async () => {
  const result = await validateBpmn(document(`
    ${processXml(`${start}${end}${flow('FluxoA', 'Inicio', 'Fim')}${flow('FluxoB', 'Inicio', 'Fim')}`)}
    <bpmndi:BPMNDiagram id="Diagrama">
      <bpmndi:BPMNPlane id="Desenho" bpmnElement="Processo">
        <bpmndi:BPMNEdge id="LinhaA" bpmnElement="FluxoA">
          <di:waypoint x="0" y="0" /><di:waypoint x="20" y="20" />
        </bpmndi:BPMNEdge>
        <bpmndi:BPMNEdge id="LinhaB" bpmnElement="FluxoB">
          <di:waypoint x="0" y="20" /><di:waypoint x="20" y="0" />
        </bpmndi:BPMNEdge>
      </bpmndi:BPMNPlane>
    </bpmndi:BPMNDiagram>
  `));

  const crossings = check(result, 'cruzamento-fluxos');
  assert.equal(crossings.status, 'review');
  assert.deepEqual(crossings.findings.map(finding => finding.elementId), ['FluxoA']);
});

test('recusa XML malformado, arquivos sem processo e ligações sem destino', async () => {
  await assert.rejects(validateBpmn(''), /vazio/);
  await assert.rejects(validateBpmn('<bpmn:definitions><process>'), /XML como BPMN/);
  await assert.rejects(validateBpmn(`${document(processXml(start))}texto`), /XML como BPMN/);
  await assert.rejects(validateBpmn(document('<bpmn:process id=Processo />')), /XML como BPMN/);
  await assert.rejects(validateBpmn(document('')), /não contém um processo BPMN/);
  await assert.rejects(
    validateBpmn(document(processXml(`${start}${flow('Solto', 'Inicio', 'DestinoAusente')}`))),
    /Referência não resolvida em Solto para DestinoAusente/
  );
});

test('recusa conexões fora de seu escopo e permite extensões de modeladores', async () => {
  await assert.rejects(validateBpmn(document(`
    ${processXml(`${start}${flow('EntreProcessos', 'Inicio', 'Fim')}`)}
    <bpmn:process id="OutroProcesso">${end}</bpmn:process>
  `)), /precisa conectar elementos do mesmo processo ou subprocesso/);

  await assert.rejects(validateBpmn(document(processXml(`
    ${start}<bpmn:exclusiveGateway id="Decisao" default="Solto" />${end}
    ${flow('Solto', 'Inicio', 'Fim')}
  `))), /fluxo padrão de Decisao precisa ser uma das suas saídas/);

  const result = await validateBpmn(document(`<bpmn:process id="Processo" outroAtributo="informação">
    <bpmn:extensionElements>
      <camunda:properties xmlns:camunda="http://camunda.org/schema/1.0/bpmn">
        <camunda:property name="tipo" value="modelo" />
      </camunda:properties>
    </bpmn:extensionElements>
    ${start}${end}
  </bpmn:process>`));

  assert.equal(check(result, 'inicio-piscina').status, 'pass');
  assert.equal(check(result, 'fim-piscina').status, 'pass');
  assert.deepEqual(result.warnings, ['O leitor encontrou o atributo adicional outroAtributo em Processo.']);
});
