import { finding, isType, labelOf } from './model.js';

const section = 'Diagrama';
const practices = 'Boas práticas';
const guide = (...references) => `Guia EPROC-SC · ${references.map(reference => `§${reference}`).join(', ')}`;
const ordinaryTask = element => element.$type === 'bpmn:Task';
const outgoing = (model, element) => model.outgoing.get(element) || [];
const incoming = (model, element) => model.incoming.get(element) || [];
const numberPrefix = /^(?:\(\d+(?:\.\d+)*\)|\d+(?:\.\d+)*(?:[.):ºª]|\s+[-–—])?)\s+/u;
const abbreviation = /\b(?:doc|docs|dpto|pgto|pagto|qtde|qtd)\.?(?=[\s,;.]|$)/iu;
const infinitive = /(?:ar|er|ir|or|ôr)(?:-se)?$/iu;
const knownAction = /^(?:abrir|analisar|arquivar|atender|avaliar|cadastrar|conferir|elaborar|emitir|enviar|receber|solicitar|validar|verificar)(?:-se)?$/iu;
const analysisAction = /^(?:analisar|avaliar|reavaliar)\b/iu;
const genericTime = /^(?:aguardar prazo|aguardar periodo|quando chegar a data)(?:\s|$)/u;

function eventDefinitions(event) {
  return [...new Set([...(event.eventDefinitions || []), ...(event.eventDefinitionRef || [])])];
}

function isEventOf(element, type) {
  return isType(element, 'Event') && eventDefinitions(element).some(definition => isType(definition, type));
}

function actionName(element) {
  return labelOf(element).replace(numberPrefix, '').replace(/\s*\([^()]+\)\s*$/u, '').trim();
}

function normalize(text) {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[^\p{L}\d]+/gu, ' ').trim();
}

function inspectActivityNames(model) {
  return model.activities.flatMap(activity => {
    const name = actionName(activity);
    if (!name) return [];
    const [verb, ...object] = name.split(/\s+/u);
    if (!infinitive.test(verb)) {
      return finding(activity, 'Confira se o nome começa com um verbo no infinitivo e indica o objeto da ação.');
    }
    if (!object.length) {
      return finding(activity, 'Indique o objeto da ação no nome da atividade, por exemplo “Analisar documentação”.');
    }
    if (abbreviation.test(name)) {
      return finding(activity, 'Confira esta abreviação e escreva o termo por extenso se ele puder gerar dúvida.');
    }
    return [];
  });
}

const taskPurpose = {
  UserTask: 'Confira se a tarefa é realizada por uma pessoa com auxílio de um sistema.',
  ServiceTask: 'Confira se a ação é automatizada e se seus parâmetros de entrada e saída estão mapeados.',
  ScriptTask: 'Confira se o script representa uma operação simples executada pelo motor do processo.',
  ManualTask: 'Confira se o trabalho é realizado por uma pessoa sem integração com um sistema.',
  BusinessRuleTask: 'Confira se a decisão foi delegada a uma tabela DMN ou a um motor de regras.',
  SendTask: 'Confira se a tarefa envia uma mensagem a outro participante ou processo.',
  ReceiveTask: 'Confira se a tarefa aguarda uma mensagem de outro participante ou processo.'
};

function inspectTaskTypes(model) {
  return model.activities.filter(activity => isType(activity, 'Task') && !ordinaryTask(activity)).map(activity => {
    const purpose = taskPurpose[activity.$type.slice('bpmn:'.length)] || '';
    return finding(activity, `Use tarefa genérica em modelos descritivos e reserve este marcador para automação no Camunda. ${purpose}`.trim());
  });
}

function inspectNumbering(model) {
  const named = model.activities.filter(activity => labelOf(activity));
  const missing = named.filter(activity => !numberPrefix.test(labelOf(activity)));
  if (!missing.length) return [];
  if (missing.length === named.length) {
    return [finding(undefined, 'O guia recomenda numerar as atividades no diagrama e usar uma tabela de atividades na Instrução de Trabalho.')];
  }
  return missing.map(activity =>
    finding(activity, 'Outras atividades estão numeradas. Confira se esta atividade também deve receber um número.')
  );
}

function inspectSubprocesses(model) {
  return model.activities.flatMap(activity => {
    if (isType(activity, 'CallActivity')) {
      return finding(activity, 'Confirme se esta tarefa chama um processo independente mantido para reutilização. Confira a referência no ambiente de modelagem.');
    }
    if (!isType(activity, 'SubProcess')) return [];
    const nestedNodes = (activity.flowElements || []).filter(element => isType(element, 'FlowNode'));
    if (nestedNodes.length && !isType(activity, 'AdHocSubProcess') &&
        (!nestedNodes.some(element => isType(element, 'StartEvent')) || !nestedNodes.some(element => isType(element, 'EndEvent')))) {
      return finding(activity, 'Confira se o detalhamento interno explicita o início e o resultado do subprocesso.');
    }
    return finding(activity, 'Confirme se este detalhamento pertence ao fluxo atual. Para um fluxo independente reutilizado por outros processos, avalie uma tarefa de chamada.');
  });
}

function hasActivityMarker(activity) {
  return Boolean(activity.loopCharacteristics || activity.isForCompensation || isType(activity, 'AdHocSubProcess'));
}

function inspectMarkers(model) {
  return model.activities.flatMap(activity => {
    const loop = activity.loopCharacteristics;
    if (isType(loop, 'StandardLoopCharacteristics')) {
      if (!loop.loopCondition?.body?.trim() && !loop.loopMaximum) {
        return finding(activity, 'Defina nas propriedades do loop a condição de parada ou um limite de repetições.', 'fail');
      }
      return finding(activity, 'Confirme se a regra de parada representa o momento em que a repetição termina.');
    }
    if (isType(loop, 'MultiInstanceLoopCharacteristics')) {
      const expected = loop.isSequential ? 'uma de cada vez' : 'em paralelo';
      return finding(activity, `Confira a coleção de itens e confirme se as instâncias devem ser executadas ${expected}.`);
    }
    if (activity.isForCompensation) {
      return finding(activity, 'Confirme se esta atividade é acionada para desfazer uma ação anterior.');
    }
    if (isType(activity, 'AdHocSubProcess')) {
      return finding(activity, 'Confirme se as atividades internas podem ser escolhidas sem uma ordem predefinida.');
    }
    return [];
  });
}

function inspectAnalysisTasks(model) {
  const decisions = new Set(model.decisionGateways);
  const conditionalBranches = new Set(model.defaultFlowBranches);
  return model.activities.flatMap(activity => {
    if (!analysisAction.test(actionName(activity))) return [];
    const flows = outgoing(model, activity);
    if (flows.length === 1 && decisions.has(flows[0].targetRef)) return [];
    if (conditionalBranches.has(activity)) {
      return finding(activity, 'Modele as alternativas desta análise com um gateway logo após a atividade.', 'fail');
    }
    return finding(activity, 'Se a análise ou avaliação puder ter resultados diferentes, modele as alternativas com um gateway logo após a atividade.');
  });
}

function usesAdditionalDecisionLabels(element) {
  return isType(element, 'InclusiveGateway') || isType(element, 'ComplexGateway');
}

function inspectDecisionLabels(model) {
  return model.decisionGateways.filter(usesAdditionalDecisionLabels).flatMap(gateway =>
    outgoing(model, gateway).filter(flow => !labelOf(flow) || /^(?:sim|nao|sim nao|nao sim)$/u.test(normalize(labelOf(flow))))
      .map(flow => finding(flow, 'Descreva diretamente a condição que leva a esta saída.'))
  );
}

function inspectGateways(model) {
  return model.flowElements.flatMap(gateway => {
    const eventBased = isType(gateway, 'EventBasedGateway');
    const parallel = isType(gateway, 'ParallelGateway');
    if (parallel || eventBased) {
      const flows = outgoing(model, gateway);
      const findings = flows.flatMap(flow => {
        if (flow.conditionExpression) {
          return finding(
            flow,
            eventBased
              ? 'Remova a condição de dados desta saída e represente a escolha pelo evento que ocorrer.'
              : 'Remova a condição desta saída. Um gateway paralelo inicia os ramos simultaneamente.',
            'fail'
          );
        }
        if (eventBased && !isType(flow.targetRef, 'IntermediateCatchEvent') && !isType(flow.targetRef, 'ReceiveTask')) {
          return finding(flow, 'Ligue esta saída a um evento intermediário de captura ou a uma tarefa de recebimento.', 'fail');
        }
        return [];
      });
      if (eventBased && gateway.instantiate && incoming(model, gateway).length) {
        findings.push(finding(gateway, 'Modele este gateway de instanciação como ponto de início, sem fluxo de sequência de entrada.', 'fail'));
      }
      if (eventBased && gateway.eventGatewayType === 'Parallel' && !gateway.instantiate) {
        findings.push(finding(gateway, 'Use o gateway de eventos paralelo para iniciar uma instância quando todos os eventos exigidos ocorrerem.', 'fail'));
      }
      return findings;
    }
    if (isType(gateway, 'ComplexGateway')) {
      return finding(gateway, 'Confira se esta regra de controle exige um gateway complexo e documente a condição de sincronização.');
    }
    return [];
  });
}

function inspectEventWording(model) {
  return model.events.flatMap(event => {
    const name = labelOf(event);
    if (!name || isEventOf(event, 'LinkEventDefinition') || isEventOf(event, 'TimerEventDefinition')) return [];
    const [verb] = name.split(/\s+/u);
    const findings = [];
    if (knownAction.test(verb)) {
      findings.push(finding(event, 'Indique um fato ou estado na legenda. Considere uma expressão nominal ou um verbo no particípio.'));
    }
    if (isType(event, 'EndEvent')) {
      findings.push(finding(event, 'Confira se a legenda expressa o resultado deste caminho e sua relação com a finalidade do processo.'));
    }
    return findings;
  });
}

function inspectEventTypes(model) {
  return model.events.flatMap(event => {
    if (isEventOf(event, 'CancelEventDefinition')) {
      const transactionEnd = isType(event, 'EndEvent') && isType(event.$parent, 'Transaction');
      const transactionBoundary = isType(event, 'BoundaryEvent') && isType(event.attachedToRef, 'Transaction');
      if (!transactionEnd && !transactionBoundary) {
        return finding(event, 'Reserve o evento de cancelamento para um fim dentro de uma transação ou para a borda dessa transação.', 'fail');
      }
    }
    if (isType(event, 'BoundaryEvent')) {
      if (!event.attachedToRef) {
        return finding(event, 'Anexe este evento de borda à atividade que ele monitora.', 'fail');
      }
      return finding(event, event.cancelActivity === false
        ? 'Confirme se a atividade deve continuar quando este evento de borda ocorrer.'
        : 'Confirme se a atividade deve ser interrompida quando este evento de borda ocorrer.');
    }
    if (isEventOf(event, 'TerminateEventDefinition')) {
      return finding(event, 'Confirme se este término deve encerrar também os outros ramos ativos no escopo.');
    }
    if (isEventOf(event, 'ErrorEventDefinition')) {
      return finding(event, 'Confirme se este evento é usado para propagar ou tratar a falha no escopo adequado.');
    }
    if (isEventOf(event, 'SignalEventDefinition')) {
      return finding(event, 'Confirme se a ocorrência deve ser comunicada por um sinal a todos os interessados.');
    }
    if (isType(event, 'StartEvent') && isEventOf(event, 'MessageEventDefinition')) {
      return finding(event, 'Confirme se a chegada da mensagem externa deve iniciar uma nova instância do processo.');
    }
    if (isEventOf(event, 'MessageEventDefinition') && isType(event, 'IntermediateCatchEvent')) {
      return finding(event, 'Confirme se o fluxo deve esperar a chegada da mensagem neste ponto.');
    }
    if (isEventOf(event, 'MessageEventDefinition') && isType(event, 'IntermediateThrowEvent')) {
      return finding(event, 'Confirme se a mensagem deve ser emitida a outro participante ou processo neste ponto.');
    }
    return [];
  });
}

function inspectConditionals(model) {
  return model.conditionalEvents.map(event => {
    if (isType(event, 'BoundaryEvent')) {
      return finding(event, 'Confira se a condição deve ser monitorada durante a atividade à qual o evento está anexado.');
    }
    if (isType(event, 'IntermediateCatchEvent')) {
      return finding(event, 'Confira se o fluxo precisa esperar neste ponto até a condição ser satisfeita.');
    }
    if (isType(event, 'StartEvent')) {
      return finding(event, 'Confira se a ocorrência da condição deve iniciar o processo.');
    }
    return finding(event, 'Represente a condição com um evento de início ou de captura intermediária, na borda da atividade quando aplicável.', 'fail');
  });
}

const concreteDuration = /\b(?:\d+|um|uma|dois|duas|tres|quatro|cinco|seis|sete|oito|nove|dez|onze|doze|quinze|vinte|trinta)\s+(?:segundos?|minutos?|horas?|dias?|semanas?|mes|meses|anos?)\b/u;
const calendarTime = /\b(?:diariamente|semanalmente|quinzenalmente|mensalmente|anualmente|meia noite|meio dia)\b/u;
const numericTime = /\b\d{1,2}\s*(?:h\d{0,2}|:\d{2}|[/.]\d{1,2}(?:[/.]\d{2,4})?)\b/u;
const namedDate = /\b(?:dia\s+\d{1,2}|(?:\d{1,2}|primeiro|ultimo)\s+(?:dia\s+util\s+(?:de|do)\s+)?(?:de\s+)?(?:janeiro|fevereiro|marco|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro|mes)|(?:toda|todas|todo|todos|cada)\s+(?:(?:a|as|o|os)\s+)?(?:segundas?|tercas?|quartas?|quintas?|sextas?|sabados?|domingos?)\b)/u;

function concreteTime(name) {
  const normalized = normalize(name);
  return concreteDuration.test(normalized) || calendarTime.test(normalized) ||
    namedDate.test(normalized) || numericTime.test(name.toLowerCase()) ||
    /^\d{4}-\d{2}-\d{2}\b/u.test(name);
}

function genericTimeLabel(event) {
  return genericTime.test(normalize(labelOf(event))) && !concreteTime(labelOf(event));
}

function inspectTimers(model) {
  const timed = new Set(model.temporalEvents);
  const events = [...timed, ...model.conditionalEvents.filter(event => !timed.has(event) && genericTimeLabel(event))];
  return events.flatMap(event => {
    const name = labelOf(event);
    if (!name || concreteTime(name)) return [];
    if (genericTimeLabel(event)) {
      return finding(event, 'Substitua a indicação genérica pelo período ou momento efetivo, por exemplo “Após 5 dias”.', 'fail');
    }
    return finding(event, 'Confira se o período, a frequência ou o momento de disparo pode ser identificado pela legenda.');
  });
}

function scopeLinks(events) {
  const linksByScope = new Map();
  for (const event of events) {
    for (const definition of eventDefinitions(event).filter(item => isType(item, 'LinkEventDefinition'))) {
      const byName = linksByScope.get(event.$parent) || new Map();
      const name = definition.name?.trim() || labelOf(event);
      const group = byName.get(name) || { catches: [], throws: [] };
      if (isType(event, 'IntermediateCatchEvent')) group.catches.push({ event, definition });
      else if (isType(event, 'IntermediateThrowEvent')) group.throws.push({ event, definition });
      byName.set(name, group);
      linksByScope.set(event.$parent, byName);
    }
  }
  return linksByScope;
}

function linkTransfers(groups) {
  const transfers = new Map();
  const incomingLinks = new Set();
  for (const byName of groups.values()) {
    const receivers = [...byName.values()].flatMap(({ catches }) => catches);
    const byDefinition = new Map(receivers.map(({ event, definition }) => [definition, event]));
    const bySource = new Map(receivers.flatMap(({ event, definition }) =>
      (definition.source || []).map(source => [source, event])
    ));
    for (const [name, { catches, throws }] of byName) {
      for (const sender of throws) {
        const destination = sender.definition.target
          ? byDefinition.get(sender.definition.target)
          : bySource.get(sender.definition) || (name && catches.length === 1 ? catches[0].event : undefined);
        if (destination) {
          transfers.set(sender.event, destination);
          incomingLinks.add(destination);
        }
      }
    }
  }
  return { transfers, incomingLinks };
}

function inspectLinks(model) {
  const events = model.events.filter(event => isEventOf(event, 'LinkEventDefinition'));
  const groups = scopeLinks(events);
  const { transfers, incomingLinks } = linkTransfers(groups);
  const findings = events.flatMap(event => {
    if (!isType(event, 'IntermediateCatchEvent') && !isType(event, 'IntermediateThrowEvent')) {
      return finding(event, 'Represente o Link com eventos intermediários de lançamento e captura do mesmo processo ou subprocesso.', 'fail');
    }
    if (!transfers.has(event) && !incomingLinks.has(event)) {
      return finding(event, 'Confira se o par de lançamento e captura está identificado no mesmo processo ou subprocesso.');
    }
    return [];
  });
  for (const byName of groups.values()) {
    const linked = [...byName.values()].flatMap(({ catches }) => catches.filter(({ event }) => incomingLinks.has(event)));
    if (linked.length > 1) {
      findings.push(finding(linked[0].event, 'Confira se todos os pares de Link são necessários para manter o diagrama legível.'));
    }
  }
  return findings;
}

function traverse(start, neighbors) {
  const seen = new Set(start);
  for (const node of seen) {
    for (const adjacent of neighbors(node)) seen.add(adjacent);
  }
  return seen;
}

function inspectEnds(model) {
  const { transfers } = linkTransfers(scopeLinks(model.events));
  const externalSends = new Set(model.messageFlows
    .map(flow => flow.sourceRef)
    .filter(event => isType(event, 'IntermediateThrowEvent') && isEventOf(event, 'MessageEventDefinition')));
  const boundaries = new Map();
  for (const event of model.events) {
    if (!isType(event, 'BoundaryEvent') || !event.attachedToRef || !outgoing(model, event).length) continue;
    if (!boundaries.has(event.attachedToRef)) boundaries.set(event.attachedToRef, []);
    boundaries.get(event.attachedToRef).push(event);
  }

  const containers = [...model.processes, ...model.activities.filter(activity =>
    isType(activity, 'SubProcess') && !isType(activity, 'AdHocSubProcess')
  )];
  return containers.flatMap(container => {
    const nodes = (container.flowElements || []).filter(element => isType(element, 'FlowNode'));
    const entries = nodes.filter(element => isType(element, 'StartEvent') ||
      (element.instantiate && (isType(element, 'EventBasedGateway') || isType(element, 'ReceiveTask'))));
    if (!entries.length) return [];
    const entryNodes = new Set(entries);
    const next = new Map(nodes.map(node => {
      const neighbors = outgoing(model, node).map(flow => flow.targetRef);
      if (transfers.has(node)) neighbors.push(transfers.get(node));
      neighbors.push(...(boundaries.get(node) || []));
      return [node, neighbors];
    }));
    const previous = new Map(nodes.map(node => [node, []]));
    for (const [node, neighbors] of next) {
      for (const neighbor of neighbors) previous.get(neighbor)?.push(node);
    }
    const reachable = traverse(entries, node => next.get(node) || []);
    const exits = nodes.filter(element => isType(element, 'EndEvent') ||
      (!outgoing(model, element).length && (externalSends.has(element) ||
        (isType(element, 'IntermediateThrowEvent') && isEventOf(element, 'LinkEventDefinition') && !transfers.has(element)))));
    const reachesEnd = traverse(exits, node => previous.get(node) || []);
    const invalid = [...reachable].filter(node => !reachesEnd.has(node));
    const terminals = invalid.filter(node => !next.get(node)?.length);
    const canReachTerminal = traverse(terminals, node => previous.get(node) || []);
    const loopEntries = invalid.filter(node => !canReachTerminal.has(node) &&
      (entryNodes.has(node) || previous.get(node)?.some(parent => reachesEnd.has(parent) || canReachTerminal.has(parent))));
    const findings = terminals.map(node => finding(node, 'Conduza este caminho a um evento de fim que represente seu resultado.', 'fail'));
    findings.push(...loopEntries.map(node =>
      finding(node, 'Confira a saída deste trecho. O fluxo retorna ou segue por caminhos sem acesso a um evento de fim.', 'fail')
    ));
    return findings;
  });
}

const gateways = model => model.flowElements.filter(element => isType(element, 'Gateway'));

export const guideLanguageChecks = [
  {
    id: 'tipo-atividade',
    title: 'Tarefa genérica e tipos de automação',
    section,
    type: 'assisted',
    reference: guide('2.1.1', '4.2'),
    description: 'Represente o trabalho com uma tarefa genérica em modelos descritivos. Reserve os tipos específicos para automação no Camunda e confira sua finalidade.',
    applies: model => model.activities.some(activity => isType(activity, 'Task')),
    inspect: inspectTaskTypes
  },
  {
    id: 'numeracao-atividades',
    title: 'Numeração das atividades',
    section: practices,
    type: 'assisted',
    reference: guide('2.1.2'),
    description: 'Considere numerar as atividades no diagrama e apresentá-las em tabela na Instrução de Trabalho.',
    applies: model => model.activities.some(activity => labelOf(activity)),
    inspect: inspectNumbering
  },
  {
    id: 'subprocesso-chamada',
    title: 'Subprocessos e tarefas de chamada',
    section,
    type: 'assisted',
    reference: guide('2.2', '4.1', '4.2'),
    description: 'Use um subprocesso para detalhar etapas do próprio processo. Use uma tarefa de chamada para acionar um processo independente e reutilizável.',
    applies: model => model.activities.some(activity => isType(activity, 'SubProcess') || isType(activity, 'CallActivity')),
    inspect: inspectSubprocesses
  },
  {
    id: 'marcadores-atividade',
    title: 'Loop, instâncias e marcadores de atividade',
    section,
    type: 'assisted',
    reference: guide('4.2'),
    description: 'Confira a parada do loop, a coleção nas múltiplas instâncias, a ordem de execução no subprocesso ad hoc e a finalidade das atividades de compensação.',
    applies: model => model.activities.some(hasActivityMarker),
    inspect: inspectMarkers
  },
  {
    id: 'analise-seguida-gateway',
    title: 'Gateway após análise com resultados diferentes',
    section,
    type: 'assisted',
    reference: guide('2.3.1'),
    description: 'Coloque um gateway após a atividade de analisar ou avaliar quando a análise puder levar a caminhos diferentes.',
    applies: model => model.activities.some(activity => analysisAction.test(actionName(activity))),
    inspect: inspectAnalysisTasks
  },
  {
    id: 'descricao-saidas-gateway',
    title: 'Legendas das saídas inclusivas ou complexas',
    section: practices,
    type: 'assisted',
    reviewWhenClean: true,
    reference: guide('2.3.2', '4.4'),
    description: 'Explique nas legendas dos conectores de decisão inclusivos ou complexos a condição que leva a cada saída.',
    applies: model => model.decisionGateways.some(usesAdditionalDecisionLabels),
    inspect: inspectDecisionLabels
  },
  {
    id: 'semantica-gateways',
    title: 'Comportamento dos tipos de gateway',
    section,
    type: 'assisted',
    reviewWhenClean: true,
    reference: guide('4.4'),
    description: 'Confirme se a decisão ativa uma saída (exclusivo), uma ou mais saídas (inclusivo), todas simultaneamente (paralelo) ou a saída determinada pelos eventos. Confira também a sincronização na convergência.',
    applies: model => gateways(model).length > 0,
    inspect: inspectGateways
  },
  {
    id: 'redacao-eventos',
    title: 'Redação das legendas dos eventos',
    section,
    type: 'assisted',
    reviewWhenClean: true,
    reference: guide('2.6.2'),
    description: 'Use o particípio ou um substantivo que represente fato ou estado. Relacione a legenda do fim ao resultado alcançado pelo processo.',
    applies: model => model.events.some(event => !isEventOf(event, 'LinkEventDefinition') && !isEventOf(event, 'TimerEventDefinition')),
    inspect: inspectEventWording
  },
  {
    id: 'eventos-link',
    title: 'Pareamento e uso de eventos de Link',
    section,
    type: 'assisted',
    reviewWhenClean: true,
    reference: guide('2.6.3'),
    description: 'Vincule o lançamento à captura no mesmo escopo e reserve o Link para percursos cuja ligação direta prejudicaria a leitura.',
    applies: model => model.events.some(event => isEventOf(event, 'LinkEventDefinition')),
    inspect: inspectLinks
  },
  {
    id: 'fim-de-cada-caminho',
    title: 'Encerramento dos caminhos em evento de fim',
    section,
    type: 'automatic',
    reference: guide('4.3', '2.4.5'),
    description: 'Conduza os caminhos iniciados a um evento de fim. Considere os trechos de envio ao participante externo no padrão de correção e as ligações entre eventos de Link.',
    applies: model => model.sequenceFlows.length > 0,
    inspect: inspectEnds
  }
];

export const guideLanguageUpdates = {
  'inicio-piscina': { additionalReferences: [guide('2.6.1')] },
  'fim-piscina': { additionalReferences: [guide('2.6.1')] },
  'legendas-eventos': { additionalReferences: [guide('2.6.1', '2.6.2')] },
  'legendas-gateways': { additionalReferences: [guide('2.3.2')] },
  'fluxo-padrao': { additionalReferences: [guide('4.4', '5')] },
  'rotulos-atividades': { additionalReferences: [guide('2.1.2', '4.2')] },
  'eventos': {
    type: 'assisted',
    reviewWhenClean: true,
    additionalReferences: [guide('4.3')],
    description: 'Confira se os gatilhos de início, espera, lançamento, interrupção, tratamento de exceções e fim correspondem ao que ocorre no fluxo. Compare a legenda com a atividade anterior, quando houver.',
    inspect: inspectEventTypes
  },
  'infinitivo-atividades': {
    additionalReferences: [guide('2.1.2', '4.2')],
    description: 'Comece o nome de cada atividade com um verbo no infinitivo, seguido do objeto da ação. Evite siglas ou abreviações que prejudiquem a compreensão.',
    inspect: inspectActivityNames
  },
  'eventos-condicionais': {
    type: 'assisted',
    reviewWhenClean: true,
    additionalReferences: [guide('2.6.4')],
    description: 'Use a condição no início ou na captura intermediária. Use a borda para monitorar enquanto a atividade está em andamento e a linha para esperar antes de prosseguir. Descreva o fato de forma concisa.',
    inspect: inspectConditionals
  },
  'eventos-temporais': {
    additionalReferences: [guide('2.6.5', '4.3')],
    description: 'Indique na legenda o período, a frequência ou o momento de disparo, por exemplo “Após 5 dias” ou “A cada 6 meses”.',
    applies: model => model.temporalEvents.length > 0 || model.conditionalEvents.some(genericTimeLabel),
    inspect: inspectTimers
  },
  'tarefa-gateway': { additionalReferences: [guide('2.3.1')] }
};
