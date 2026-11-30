import assert from 'node:assert/strict';
import test from 'node:test';
import { guideLanguageChecks, guideLanguageUpdates } from './guide-language.js';
import { readModel } from './model.js';

const processXml = body => `<bpmn:process id="P" name="Atender solicitação">${body}</bpmn:process>`;
const definitions = body => `<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL"
  xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" targetNamespace="https://example.invalid/eproc">
  ${body}
</bpmn:definitions>`;
const model = body => readModel(definitions(processXml(body)));
const start = '<bpmn:startEvent id="Inicio" name="Solicitação recebida"/>';
const end = '<bpmn:endEvent id="Fim" name="Solicitação atendida"/>';
const sequence = (id, from, to, content = '') =>
  `<bpmn:sequenceFlow id="${id}" sourceRef="${from}" targetRef="${to}">${content}</bpmn:sequenceFlow>`;
const check = id => guideLanguageChecks.find(item => item.id === id) || guideLanguageUpdates[id];
const findings = (id, diagram) => check(id).inspect(diagram);
const locations = items => items.map(({ elementId, severity }) => [elementId, severity]);

test('orienta sobre tarefas especializadas e admite um prefixo de numeração no padrão verbo e objeto', async () => {
  const diagram = await model(`
    ${start}${end}
    <bpmn:task id="Numerada" name="01. Verificar documentação (SGPe)"/>
    <bpmn:task id="SemObjeto" name="Analisar (SGPe)"/>
    <bpmn:task id="Abreviada" name="Providenciar doc."/>
    <bpmn:serviceTask id="Servico" name="2.1 - Enviar aviso"/>
  `);

  assert.deepEqual(locations(findings('tipo-atividade', diagram)), [['Servico', 'review']]);
  assert.match(findings('tipo-atividade', diagram)[0].message, /parâmetros de entrada e saída/u);
  assert.deepEqual(locations(findings('infinitivo-atividades', diagram)), [
    ['SemObjeto', 'review'], ['Abreviada', 'review']
  ]);
  assert.deepEqual(locations(findings('numeracao-atividades', diagram)), [
    ['SemObjeto', 'review'], ['Abreviada', 'review']
  ]);
});

test('conserva o contexto de subprocesso e chamada e exige um limite na repetição comum', async () => {
  const diagram = await model(`
    <bpmn:subProcess id="Interno" name="Analisar documentação">
      <bpmn:task id="Interna" name="Verificar documento"/>
    </bpmn:subProcess>
    <bpmn:callActivity id="Chamada" name="Consultar cadastro" calledElement="FluxoExterno"/>
    <bpmn:task id="SemParada" name="Reavaliar nota"><bpmn:standardLoopCharacteristics/></bpmn:task>
    <bpmn:task id="ComLimite" name="Reavaliar pedido"><bpmn:standardLoopCharacteristics loopMaximum="3"/></bpmn:task>
    <bpmn:task id="PorItem" name="Conferir respostas"><bpmn:multiInstanceLoopCharacteristics isSequential="true"/></bpmn:task>
  `);

  assert.deepEqual(locations(findings('subprocesso-chamada', diagram)), [['Interno', 'review'], ['Chamada', 'review']]);
  assert.deepEqual(locations(findings('marcadores-atividade', diagram)), [
    ['SemParada', 'fail'], ['ComLimite', 'review'], ['PorItem', 'review']
  ]);
  assert.match(findings('marcadores-atividade', diagram)[2].message, /uma de cada vez/u);
});

test('distingue análise sem alternativa conhecida de análise que ramifica diretamente com condição', async () => {
  const diagram = await model(`
    ${start}${end}
    <bpmn:task id="Direta" name="1. Avaliar pedido"/>
    <bpmn:task id="Correta" name="Analisar documentos"/>
    <bpmn:task id="Contexto" name="Reavaliar processo"/>
    <bpmn:exclusiveGateway id="Decisao" default="Aprovada"/>
    ${sequence('a', 'Inicio', 'Direta')}
    ${sequence('Condicional', 'Direta', 'Correta', '<bpmn:conditionExpression>completo</bpmn:conditionExpression>')}
    ${sequence('Alternativa', 'Direta', 'Contexto')}
    ${sequence('b', 'Correta', 'Decisao')}
    ${sequence('Aprovada', 'Decisao', 'Fim')}
    ${sequence('Reprovada', 'Decisao', 'Fim')}
    ${sequence('c', 'Contexto', 'Fim')}
  `);

  assert.deepEqual(locations(findings('analise-seguida-gateway', diagram)), [['Direta', 'fail'], ['Contexto', 'review']]);
});

test('verifica legendas das decisões inclusivas e rejeita condição no desvio paralelo ou por evento', async () => {
  const diagram = await model(`
    ${end}
    <bpmn:parallelGateway id="Paralelo"/>
    <bpmn:eventBasedGateway id="PorEvento"/>
    <bpmn:inclusiveGateway id="Inclusivo"/>
    <bpmn:receiveTask id="Mensagem" name="Receber mensagem"/>
    ${sequence('CondicaoParalela', 'Paralelo', 'Fim', '<bpmn:conditionExpression>ativo</bpmn:conditionExpression>')}
    ${sequence('CondicaoEmEvento', 'PorEvento', 'Mensagem', '<bpmn:conditionExpression>disponivel</bpmn:conditionExpression>')}
    ${sequence('TipoDeDestino', 'PorEvento', 'Fim')}
    <bpmn:sequenceFlow id="SemLegenda" sourceRef="Inclusivo" targetRef="Fim"/>
    <bpmn:sequenceFlow id="ComLegenda" sourceRef="Inclusivo" targetRef="Fim" name="Documento completo"/>
  `);

  assert.deepEqual(locations(findings('descricao-saidas-gateway', diagram)), [['SemLegenda', 'review']]);
  assert.deepEqual(locations(findings('semantica-gateways', diagram)), [
    ['CondicaoParalela', 'fail'], ['CondicaoEmEvento', 'fail'], ['TipoDeDestino', 'fail']
  ]);
});

test('usa os exemplos de tempo do guia e separa espera, monitoramento e tipo inválido de condicional', async () => {
  const diagram = await model(`
    <bpmn:task id="EmExecucao" name="Realizar entrega"/>
    <bpmn:startEvent id="PorCondicao" name="Pedido recebido"><bpmn:conditionalEventDefinition/></bpmn:startEvent>
    <bpmn:boundaryEvent id="NoLimite" name="Pedido cancelado" attachedToRef="EmExecucao"><bpmn:conditionalEventDefinition/></bpmn:boundaryEvent>
    <bpmn:intermediateCatchEvent id="Espera" name="Valor de venda atingido"><bpmn:conditionalEventDefinition/></bpmn:intermediateCatchEvent>
    <bpmn:intermediateCatchEvent id="Quando" name="Aguardar prazo administrativo"><bpmn:conditionalEventDefinition/></bpmn:intermediateCatchEvent>
    <bpmn:endEvent id="Errado" name="Pedido concluído"><bpmn:conditionalEventDefinition/></bpmn:endEvent>
    <bpmn:endEvent id="Cancelamento" name="Instância cancelada"><bpmn:cancelEventDefinition/></bpmn:endEvent>
    <bpmn:intermediateCatchEvent id="EmDias" name="Após 30 dias"><bpmn:timerEventDefinition/></bpmn:intermediateCatchEvent>
    <bpmn:intermediateCatchEvent id="Recorrente" name="A cada 6 meses"><bpmn:timerEventDefinition/></bpmn:intermediateCatchEvent>
    <bpmn:intermediateCatchEvent id="Data" name="Em 30/11/2026 às 8h"><bpmn:timerEventDefinition/></bpmn:intermediateCatchEvent>
    <bpmn:intermediateCatchEvent id="Vago" name="Prazo do setor"><bpmn:timerEventDefinition/></bpmn:intermediateCatchEvent>
    <bpmn:intermediateCatchEvent id="Generico" name="Aguardar prazo"><bpmn:timerEventDefinition/></bpmn:intermediateCatchEvent>
  `);

  assert.deepEqual(locations(findings('eventos-condicionais', diagram)), [
    ['PorCondicao', 'review'], ['NoLimite', 'review'], ['Espera', 'review'], ['Quando', 'review'], ['Errado', 'fail']
  ]);
  assert.match(findings('eventos-condicionais', diagram)[1].message, /monitorada durante a atividade/u);
  assert.match(findings('eventos-condicionais', diagram)[2].message, /esperar neste ponto/u);
  assert.deepEqual(locations(findings('eventos-temporais', diagram)), [
    ['Vago', 'review'], ['Generico', 'fail'], ['Quando', 'fail']
  ]);
  assert.deepEqual(locations(findings('eventos', diagram)), [['NoLimite', 'review'], ['Cancelamento', 'fail']]);
});

test('alcança o fim por um par de links e localiza uma saída para ciclo fechado', async () => {
  const diagram = await model(`
    ${start}${end}
    <bpmn:exclusiveGateway id="Decisao"/>
    <bpmn:intermediateThrowEvent id="Sai" name="Enviar link"><bpmn:linkEventDefinition name="A"/></bpmn:intermediateThrowEvent>
    <bpmn:intermediateCatchEvent id="Chega" name="Capturar link"><bpmn:linkEventDefinition name="A"/></bpmn:intermediateCatchEvent>
    <bpmn:task id="InicioCiclo" name="Reavaliar pedido"/>
    <bpmn:task id="MeioCiclo" name="Verificar parecer"/>
    ${sequence('Iniciar', 'Inicio', 'Decisao')}
    ${sequence('Ciclo', 'Decisao', 'InicioCiclo')}
    ${sequence('Continuar', 'Decisao', 'Sai')}
    ${sequence('Finalizar', 'Chega', 'Fim')}
    ${sequence('Revisar', 'InicioCiclo', 'MeioCiclo')}
    ${sequence('Retornar', 'MeioCiclo', 'InicioCiclo')}
  `);

  assert.deepEqual(findings('eventos-link', diagram), []);
  assert.deepEqual(locations(findings('fim-de-cada-caminho', diagram)), [['InicioCiclo', 'fail']]);
});

test('preserva a correção com saída por mensagem ilustrada no guia e sinaliza um Link sem par', async () => {
  const diagram = await readModel(definitions(`
    ${processXml(`
      ${start}
      <bpmn:intermediateThrowEvent id="Enviar" name="Documentação enviada"><bpmn:messageEventDefinition/></bpmn:intermediateThrowEvent>
      <bpmn:intermediateThrowEvent id="SemPar" name="Ponto de ligação"><bpmn:linkEventDefinition name="B"/></bpmn:intermediateThrowEvent>
      ${sequence('Mensagem', 'Inicio', 'Enviar')}
      ${sequence('Link', 'Inicio', 'SemPar')}
    `)}
    <bpmn:collaboration id="C">
      <bpmn:participant id="Interno" processRef="P" name="Atender solicitação"/>
      <bpmn:participant id="Externo" name="Cidadão"/>
      <bpmn:messageFlow id="Envio" sourceRef="Enviar" targetRef="Externo"/>
    </bpmn:collaboration>
  `));

  assert.deepEqual(locations(findings('eventos-link', diagram)), [['SemPar', 'review']]);
  assert.deepEqual(findings('fim-de-cada-caminho', diagram), []);
});
