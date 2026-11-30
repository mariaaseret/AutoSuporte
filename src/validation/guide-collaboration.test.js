import assert from 'node:assert/strict';
import test from 'node:test';
import { guideCollaborationChecks } from './guide-collaboration.js';
import { readModel } from './model.js';

const definition = id => guideCollaborationChecks.find(check => check.id === id);
const processXml = (id, body, name = 'Analisar solicitação') => `<bpmn:process id="${id}" name="${name}">${body}</bpmn:process>`;
const flow = (id, from, to) => `<bpmn:sequenceFlow id="${id}" sourceRef="${from}" targetRef="${to}" />`;
const xml = body => `<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
  xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI" xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" targetNamespace="urn:example">${body}</bpmn:definitions>`;

test('continuidade reconhece eventos de link e sinaliza uma atividade desconectada', async () => {
  const model = await readModel(xml(processXml('P', `
    <bpmn:startEvent id="S" />
    <bpmn:intermediateThrowEvent id="T"><bpmn:linkEventDefinition name="A" /></bpmn:intermediateThrowEvent>
    <bpmn:intermediateCatchEvent id="C"><bpmn:linkEventDefinition name="A" /></bpmn:intermediateCatchEvent>
    <bpmn:task id="Solta" name="Arquivar processo" />
    <bpmn:endEvent id="E" />
    ${flow('f1', 'S', 'T')}${flow('f2', 'C', 'E')}
  `)));

  assert.deepEqual(definition('continuidade-sequencia').inspect(model).map(({ elementId, severity }) => [elementId, severity]), [['Solta', 'fail']]);
});

const correctionExchange = ({ mainSequence = true, detailedCounterpart = true } = {}) => {
  const collaboration = `<bpmn:collaboration id="C">
    <bpmn:participant id="P_A" name="Analisar solicitação" processRef="A" />
    <bpmn:participant id="P_B" name="Ator externo" ${detailedCounterpart ? 'processRef="B"' : ''} />
    <bpmn:messageFlow id="Msg_Pedido" name="Complementação solicitada" sourceRef="Pedido" targetRef="${detailedCounterpart ? 'Recepcao' : 'P_B'}" />
    <bpmn:messageFlow id="Msg_Resposta" sourceRef="${detailedCounterpart ? 'Resposta' : 'P_B'}" targetRef="Recebimento" />
  </bpmn:collaboration>`;
  const main = processXml('A', `
    <bpmn:startEvent id="S" />
    <bpmn:intermediateThrowEvent id="Pedido"><bpmn:messageEventDefinition /></bpmn:intermediateThrowEvent>
    <bpmn:intermediateCatchEvent id="Recebimento"><bpmn:messageEventDefinition /></bpmn:intermediateCatchEvent>
    <bpmn:endEvent id="E" />
    ${flow('f1', 'S', 'Pedido')}${mainSequence ? flow('f2', 'Pedido', 'Recebimento') : ''}${flow('f3', 'Recebimento', 'E')}
  `);
  const other = processXml('B', `
    <bpmn:intermediateCatchEvent id="Recepcao"><bpmn:messageEventDefinition /></bpmn:intermediateCatchEvent>
    <bpmn:task id="Complementar" name="Providenciar documentação" />
    <bpmn:intermediateThrowEvent id="Resposta"><bpmn:messageEventDefinition /></bpmn:intermediateThrowEvent>
    ${flow('f4', 'Recepcao', 'Complementar')}${flow('f5', 'Complementar', 'Resposta')}
  `, 'Providenciar documentação');

  return xml(`${collaboration}${main}${detailedCounterpart ? other : ''}`);
};

test('fluxo de sequência principal e fragmento da correção externa têm tratamentos diferentes', async () => {
  const continuous = await readModel(correctionExchange());
  const continuity = definition('continuidade-sequencia');
  assert.deepEqual(continuity.inspect(continuous).map(({ elementId, severity }) => [elementId, severity]), [
    ['Recepcao', 'review'], ['Resposta', 'review']
  ]);
  assert.equal(definition('continuidade-mensagem').inspect(continuous).find(finding => finding.elementId === 'Pedido'), undefined);
  assert.equal(definition('correcao-externa').inspect(continuous)[0].elementId, 'Msg_Pedido');

  const disconnected = await readModel(correctionExchange({ mainSequence: false }));
  const sendAndWait = definition('continuidade-mensagem').inspect(disconnected);
  assert.equal(sendAndWait.find(finding => finding.elementId === 'Pedido').severity, 'review');
});

test('piscina detalhada adicional pede validação e piscina externa vazia é aceita', async () => {
  const check = definition('piscinas-externas');
  const blackBox = await readModel(correctionExchange({ detailedCounterpart: false }));
  assert.equal(check.applies(blackBox), true);
  assert.deepEqual(check.inspect(blackBox), []);

  const detailed = await readModel(correctionExchange());
  assert.deepEqual(check.inspect(detailed).map(({ elementId, severity }) => [elementId, severity]), [['C', 'review']]);
  assert.match(check.inspect(detailed)[0].message, /validação formal ou alinhamento/);
});

test('ordem e nomes de raias são avaliados quando o arquivo usa raias', async () => {
  const noLanes = await readModel(xml(processXml('P', '<bpmn:task id="A"/>')));
  assert.equal(definition('identificacao-raias').applies(noLanes), false);
  const withLanes = await readModel(xml(processXml('P', `
    <bpmn:laneSet id="Raias">
      <bpmn:lane id="Primeira" />
      <bpmn:lane id="Segunda" name="Atendimento"><bpmn:flowNodeRef>A</bpmn:flowNodeRef></bpmn:lane>
    </bpmn:laneSet>
    <bpmn:startEvent id="I" />
    <bpmn:task id="A" name="Receber solicitação" />
    ${flow('f1', 'I', 'A')}
  `, 'Recebimento de solicitação') + `
    <bpmndi:BPMNDiagram id="D"><bpmndi:BPMNPlane id="Plano" bpmnElement="P">
      <bpmndi:BPMNShape id="raia_1" bpmnElement="Primeira" isHorizontal="true"><dc:Bounds x="0" y="0" width="300" height="120" /></bpmndi:BPMNShape>
      <bpmndi:BPMNShape id="raia_2" bpmnElement="Segunda" isHorizontal="true"><dc:Bounds x="0" y="120" width="300" height="120" /></bpmndi:BPMNShape>
    </bpmndi:BPMNPlane></bpmndi:BPMNDiagram>
  `));

  assert.equal(definition('titulo-processo-infinitivo').inspect(withLanes)[0].elementId, 'P');
  assert.deepEqual(definition('identificacao-raias').inspect(withLanes).map(({ elementId, severity }) => [elementId, severity]), [['Primeira', 'fail']]);
  assert.deepEqual(definition('ordem-raias').inspect(withLanes).map(({ elementId, severity }) => [elementId, severity]), [['A', 'review']]);
});

test('expressões condicionais, anotações, agrupamentos e associações de dados têm critério próprio', async () => {
  const model = await readModel(xml(processXml('P', `
    <bpmn:task id="A" name="Registrar solicitação" default="f1" />
    <bpmn:endEvent id="E" />
    <bpmn:dataObject id="Doc" name="Documentos" isCollection="true" />
    <bpmn:dataObjectReference id="Ref" dataObjectRef="Doc" />
    <bpmn:textAnnotation id="Nota"><bpmn:text>Liste os critérios.</bpmn:text></bpmn:textAnnotation>
    <bpmn:group id="Grupo" />
    <bpmn:association id="NotaVinculada" sourceRef="Nota" targetRef="A" associationDirection="One" />
    <bpmn:association id="DadosVinculados" sourceRef="Ref" targetRef="A" />
    <bpmn:sequenceFlow id="f1" sourceRef="A" targetRef="E"><bpmn:conditionExpression xsi:type="bpmn:tFormalExpression">verdadeiro</bpmn:conditionExpression></bpmn:sequenceFlow>
    <bpmn:sequenceFlow id="f2" sourceRef="A" targetRef="E"><bpmn:conditionExpression xsi:type="bpmn:tFormalExpression" /></bpmn:sequenceFlow>
  `)));

  assert.deepEqual(definition('expressao-fluxo-condicional').inspect(model).map(finding => finding.elementId), ['f1', 'f2']);
  assert.deepEqual(definition('anotacoes-associacoes').inspect(model).map(finding => finding.elementId), ['Nota', 'NotaVinculada']);
  assert.deepEqual(definition('associacao-dados').inspect(model).map(finding => finding.elementId), ['DadosVinculados']);
  assert.equal(definition('elementos-dados').applies(model), true);
  assert.equal(definition('agrupamento-visual').applies(model), true);
});
