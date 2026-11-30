import assert from 'node:assert/strict';
import test from 'node:test';
import { guideLayoutChecks, guideLayoutUpdates } from './guide-layout.js';
import { readModel } from './model.js';

const task = id => `<bpmn:task id="${id}" name="Analisar solicitação" />`;
const flow = (id, from, to, name = '') => `<bpmn:sequenceFlow id="${id}" name="${name}" sourceRef="${from}" targetRef="${to}" />`;
const bounds = (x, y, width, height) => `<dc:Bounds x="${x}" y="${y}" width="${width}" height="${height}" />`;
const label = (x, y) => `<bpmndi:BPMNLabel>${bounds(x, y, 30, 12)}</bpmndi:BPMNLabel>`;
const shape = (id, node, x, y, style = '') =>
  `<bpmndi:BPMNShape id="${id}" bpmnElement="${node}" ${style}>${bounds(x, y, 60, 40)}</bpmndi:BPMNShape>`;
const edge = (id, sequence, points, legend = '') => `<bpmndi:BPMNEdge id="${id}" bpmnElement="${sequence}">
  ${points.map(([x, y]) => `<di:waypoint x="${x}" y="${y}" />`).join('')}${legend}</bpmndi:BPMNEdge>`;
const diagram = (id, elements, scope = 'Processo') => `<bpmndi:BPMNDiagram id="${id}">
  <bpmndi:BPMNPlane id="${id}-Plano" bpmnElement="${scope}">${elements}</bpmndi:BPMNPlane></bpmndi:BPMNDiagram>`;

function document(nodes, views = '', collaboration = '') {
  return `<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
    xmlns:bpmndi="http://www.omg.org/spec/BPMN/20100524/DI"
    xmlns:dc="http://www.omg.org/spec/DD/20100524/DC"
    xmlns:di="http://www.omg.org/spec/DD/20100524/DI"
    xmlns:bioc="http://bpmn.io/schema/bpmn/biocolor/1.0"
    xmlns:color="http://www.omg.org/spec/BPMN/non-normative/color/1.0"
    targetNamespace="https://example.invalid/bpmn">
    <bpmn:process id="Processo" name="Tratar solicitação">${nodes}</bpmn:process>${collaboration}${views}
  </bpmn:definitions>`;
}

function check(id, model) {
  const definition = guideLayoutUpdates[id] || guideLayoutChecks.find(item => item.id === id);
  return definition.inspect(model);
}

test('permite o mesmo elemento em vistas distintas e identifica o preenchimento colorido na vista certa', async () => {
  const nodes = `${task('A')}${task('B')}${task('C')}${task('D')}`;
  const model = await readModel(document(nodes,
    diagram('Neutra', shape('A1', 'A', 0, 20, 'bioc:fill="#aaaaaa" bioc:stroke="#f00"')) +
    diagram('Revisao', `${shape('A2', 'A', 0, 20, 'bioc:fill="#f00"')}
      ${shape('B2', 'B', 0, 40, 'color:background-color="rgb( 0% 0% 100% / 85% )"')}
      ${shape('C2', 'C', 0, 60, 'color:background-color="#eedd8800"')}
      ${shape('D2', 'D', 0, 80, 'bioc:fill="white"')}`)
  ));

  const found = check('cores-preenchimento', model);
  assert.deepEqual(found.map(({ elementId, diagramId, severity }) => [elementId, diagramId, severity]),
    [['A', 'Revisao', 'review'], ['B', 'Revisao', 'review']]);
});

test('encontra posições misturadas de legendas na mesma vista sem comparar vistas entre si', async () => {
  const nodes = `<bpmn:exclusiveGateway id="G" default="F1" />${task('A')}${task('B')}
    ${flow('F1', 'G', 'A', 'Completa')}${flow('F2', 'G', 'B', 'Incompleta')}`;
  const view = (id, y1, y2) => diagram(id,
    edge(`${id}1`, 'F1', [[20, 100], [140, 100]], label(50, y1)) +
    edge(`${id}2`, 'F2', [[20, 140], [140, 140]], label(50, y2))
  );
  const model = await readModel(document(nodes, view('Acima', 80, 120) + view('Abaixo', 109, 149) + view('Mista', 80, 149)));

  const findings = check('posicao-legendas-gateways', model);
  assert.deepEqual(findings.map(({ elementId, diagramId }) => [elementId, diagramId]), [['F1', 'Mista'], ['F2', 'Mista']]);
});

test('separa um fluxo para a esquerda sem retorno de um laço de retrabalho', async () => {
  const nodes = ['A', 'B', 'C', 'D'].map(task).join('') + flow('Avanca', 'A', 'B') +
    flow('Retorna', 'B', 'A') + flow('Regressivo', 'C', 'D');
  const model = await readModel(document(nodes, diagram('Vista',
    shape('A1', 'A', 0, 0) + shape('B1', 'B', 170, 0) + shape('C1', 'C', 160, 160) + shape('D1', 'D', 0, 160) +
    edge('E0', 'Avanca', [[60, 20], [170, 20]]) +
    edge('E1', 'Retorna', [[170, 16], [60, 16]]) +
    edge('E2', 'Regressivo', [[160, 180], [60, 180]])
  )));

  assert.deepEqual(check('direcao-leitura', model).map(item => item.elementId), ['Regressivo']);
  assert.deepEqual(check('retorno-retrabalho', model).map(item => item.elementId), ['Retorna']);
});

test('revisa desalinhamento e espaçamento, diferenciando uma curva simples de um zigue-zague', async () => {
  const nodes = ['A', 'B', 'C', 'D', 'E'].map(task).join('') +
    flow('Curto', 'A', 'B') + flow('Longo', 'B', 'C') + flow('Desalinhado', 'D', 'E');
  const model = await readModel(document(nodes, diagram('Vista',
    shape('A1', 'A', 0, 0) + shape('B1', 'B', 95, 0) + shape('C1', 'C', 285, 0) +
    shape('D1', 'D', 0, 100) + shape('FormaE', 'E', 130, 123) +
    edge('E0', 'Curto', [[60, 20], [95, 20]]) +
    edge('E1', 'Longo', [[155, 20], [220, 20], [220, 43], [183, 43], [183, 10], [285, 10]]) +
    edge('E2', 'Desalinhado', [[60, 120], [95, 120], [95, 143], [130, 143]])
  )));

  assert.deepEqual(check('alinhamento-espacamento', model).map(item => item.elementId), ['Longo', 'Desalinhado']);
  assert.deepEqual(check('ziguezague', model).map(item => item.elementId), ['Longo']);
});

test('observa a mudança de eixo no trajeto padrão e conserva a decisão do revisor', async () => {
  const nodes = `<bpmn:exclusiveGateway id="G" default="Padrao" />${task('A')}${task('B')}
    ${flow('Padrao', 'G', 'A', 'Completa')}${flow('Alternativo', 'G', 'B', 'Incompleta')}`;
  const model = await readModel(document(nodes, diagram('Vista',
    edge('E1', 'Padrao', [[0, 45], [55, 45], [55, 90], [110, 90]]) +
    edge('E2', 'Alternativo', [[0, 46], [59, 46], [59, 95], [120, 95]])
  )));

  const findings = check('caminho-feliz-alinhado', model);
  assert.deepEqual(findings.map(({ elementId, severity }) => [elementId, severity]), [['Padrao', 'review']]);
});

test('preserva o identificador da vista em cruzamentos e alerta para piscina vertical', async () => {
  const nodes = ['A', 'B', 'C', 'D'].map(task).join('') + flow('F1', 'A', 'B') + flow('F2', 'C', 'D');
  const collaboration = '<bpmn:collaboration id="Colaboracao"><bpmn:participant id="Piscina" processRef="Processo" name="Tratar solicitação" /></bpmn:collaboration>';
  const model = await readModel(document(nodes,
    diagram('Alternativa', edge('E1', 'F1', [[0, 50], [100, 50]]) + edge('E2', 'F2', [[50, 0], [50, 100]])) +
    diagram('Piscinas', shape('P1', 'Piscina', 0, 0, 'isHorizontal="false"'), 'Colaboracao'), collaboration
  ));

  assert.deepEqual(check('cruzamento-fluxos', model).map(({ diagramId }) => diagramId), ['Alternativa']);
  assert.deepEqual(check('posicao-titulo-piscina', model).map(({ elementId, diagramId }) => [elementId, diagramId]), [['Piscina', 'Piscinas']]);
});

test('orienta a conferência manual quando a exportação omite o desenho', async () => {
  const nodes = task('A') + task('B') + flow('F1', 'A', 'B');
  const model = await readModel(document(nodes));
  for (const criterion of ['cores-preenchimento', 'direcao-leitura', 'ziguezague', 'caminho-feliz-alinhado', 'alinhamento-espacamento', 'retorno-retrabalho']) {
    const [observation] = check(criterion, model);
    assert.equal(observation.severity, 'review');
    assert.match(observation.message, /BPMN DI/u);
  }
});
