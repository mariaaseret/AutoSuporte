import { finding, isType, labelOf } from './model.js';

const poolsSection = 'Piscinas e raias';
const connectorsSection = 'Conectores';
const dataSection = 'Dados e artefatos';
const guide = section => `Guia EPROC-SC · ${section}`;

const roots = model => model.rootElement.rootElements || [];
const collaborations = model => roots(model).filter(root => isType(root, 'Collaboration'));
const containers = model => [...model.processes, ...model.flowElements.filter(node => isType(node, 'SubProcess'))];
const artifacts = model => [...containers(model), ...collaborations(model)].flatMap(container => container.artifacts || []);

function hasDefinition(event, type) {
  return [...(event.eventDefinitions || []), ...(event.eventDefinitionRef || [])].some(definition => isType(definition, type));
}

function processOf(node) {
  if (isType(node, 'Participant')) return node.processRef;
  let parent = node?.$parent;
  while (parent && !isType(parent, 'Process')) parent = parent.$parent;
  return parent;
}

function participantOf(node, collaboration) {
  if (isType(node, 'Participant') && collaboration.participants?.includes(node)) return node;
  const process = processOf(node);
  if (!process) return undefined;
  const participants = (collaboration.participants || []).filter(participant => participant.processRef === process);
  return participants.length === 1 ? participants[0] : undefined;
}

function messageExchanges(model) {
  return model.messageFlows.flatMap(flow => {
    const from = participantOf(flow.sourceRef, flow.$parent);
    const to = participantOf(flow.targetRef, flow.$parent);
    return from && to && from !== to ? [{ flow, from, to }] : [];
  });
}

function continuousNodes(model) {
  return model.flowElements.filter(element => isType(element, 'FlowNode') &&
    !isType(element.$parent, 'AdHocSubProcess') && !element.isForCompensation && !element.triggeredByEvent &&
    !(isType(element, 'BoundaryEvent') && hasDefinition(element, 'CompensateEventDefinition')));
}

function inspectContinuity(model) {
  const issues = [];
  const exchanges = messageExchanges(model);
  const externalSenders = new Set(exchanges.map(({ flow }) => flow.sourceRef));
  const externalReceivers = new Set(exchanges.map(({ flow }) => flow.targetRef));

  for (const element of continuousNodes(model)) {
    const catchLink = isType(element, 'IntermediateCatchEvent') && hasDefinition(element, 'LinkEventDefinition');
    const throwLink = isType(element, 'IntermediateThrowEvent') && hasDefinition(element, 'LinkEventDefinition');
    const lacksEntry = !model.incoming.get(element)?.length && !isType(element, 'StartEvent') &&
      !isType(element, 'BoundaryEvent') && !catchLink && !element.instantiate;
    const lacksExit = !model.outgoing.get(element)?.length && !isType(element, 'EndEvent') && !throwLink;
    if (!lacksEntry && !lacksExit) continue;

    const message = hasDefinition(element, 'MessageEventDefinition');
    const externalEntry = message && isType(element, 'IntermediateCatchEvent') && externalReceivers.has(element);
    const externalExit = message && isType(element, 'IntermediateThrowEvent') && externalSenders.has(element);
    const missing = [lacksEntry && !externalEntry ? 'entrada' : '', lacksExit && !externalExit ? 'saída' : ''].filter(Boolean);
    if (missing.length) {
      issues.push(finding(element, `Conecte este elemento ao fluxo principal ou de exceção com fluxo de sequência de ${missing.join(' e ')}.`, 'fail'));
    } else {
      issues.push(finding(element, 'A mensagem externa aciona ou encerra este trecho. Confira se ele representa a exceção de correção prevista no guia e se o fluxo executável tem continuidade no Camunda.'));
    }
  }
  return issues;
}

function sendAndWaitPairs(model) {
  const byPair = new Map();
  for (const { flow, from, to } of messageExchanges(model)) {
    const send = isType(flow.sourceRef, 'IntermediateThrowEvent') && hasDefinition(flow.sourceRef, 'MessageEventDefinition');
    const receive = isType(flow.targetRef, 'IntermediateCatchEvent') && hasDefinition(flow.targetRef, 'MessageEventDefinition');
    for (const [element, owner, counterpart, side] of [
      [send && flow.sourceRef, from, to, 'send'],
      [receive && flow.targetRef, to, from, 'receive']
    ]) {
      if (!element || !owner.id || !counterpart.id) continue;
      const key = JSON.stringify([owner.id, counterpart.id]);
      if (!byPair.has(key)) byPair.set(key, { send: new Set(), receive: new Set() });
      byPair.get(key)[side].add(element);
    }
  }

  const pairs = [];
  for (const { send, receive } of byPair.values()) {
    if (send.size !== 1 || receive.size !== 1) continue;
    const [sender] = send;
    const [receiver] = receive;
    if (sender.$parent === receiver.$parent) pairs.push({ sender, receiver });
  }
  return pairs;
}

function inspectSendAndWait(model) {
  return sendAndWaitPairs(model).filter(({ sender, receiver }) =>
    !model.outgoing.get(sender)?.some(flow => flow.targetRef === receiver)
  ).map(({ sender }) => finding(sender, 'Se o envio é seguido pela espera do retorno, confirme a linha de sequência até o evento de recebimento na mesma piscina.'));
}

const correctionText = /\b(?:corrigir|corre(?:ção|ções)|incorret\p{L}*|ajust(?:ar|e|es)|complement(?:ar|ação|ações)|incomplet\p{L}*|faltant\p{L}*|regulariz\p{L}*|retific\p{L}*|saneamento)(?=\P{L}|$)/iu;

function inspectExternalCorrection(model) {
  return messageExchanges(model).filter(({ flow }) => [flow, flow.sourceRef, flow.targetRef].some(element => correctionText.test(labelOf(element))))
    .map(({ flow }) => finding(flow, 'Possível correção externa. Compare com a Figura 11: modele solicitação e devolução da correção como mensagens entre as piscinas e conecte o retorno à reanálise na piscina responsável.'));
}

function inspectExternalPools(model) {
  return collaborations(model).flatMap(collaboration => {
    const participants = collaboration.participants || [];
    if (participants.length < 2) return [];
    const named = participants.filter(pool => !labelOf(pool)).map(pool =>
      finding(pool, 'Identifique a organização ou o participante representado por esta piscina.')
    );
    const detailed = participants.filter(pool => pool.processRef?.flowElements?.some(element => isType(element, 'FlowNode')));
    if (detailed.length > 1) {
      named.push(finding(collaboration, 'Há mais de uma piscina com fluxo detalhado. Identifique a responsável pelo processo e confirme validação formal ou alinhamento com cada participante externo detalhado. Sem esse alinhamento, mostre a piscina externa vazia e indique as trocas por mensagens.'));
    }
    return named;
  });
}

function inspectProcessTitles(model) {
  const checks = [];
  for (const { pool, process } of model.modeledPools) {
    const element = pool || process;
    const label = labelOf(element);
    if (!label) {
      checks.push(finding(element, 'Identifique o processo pelo nome oficial. Comece com um verbo no infinitivo.'));
      continue;
    }
    const firstWord = label.match(/\p{L}+/u)?.[0] || '';
    if (!/(?:ar|er|ir|or|ôr)$/iu.test(firstWord)) {
      checks.push(finding(element, 'Confira se o nome oficial do processo começa com um verbo no infinitivo, por exemplo “Atender demanda da Ouvidoria”.'));
    }
  }
  return checks;
}

function allLanes(laneSet) {
  return (laneSet.lanes || []).flatMap(lane => [lane, ...allLanes(lane.childLaneSet || {})]);
}

const allLaneSets = model => containers(model).flatMap(container => container.laneSets || []);

function inspectLaneLabels(model) {
  return allLaneSets(model).flatMap(allLanes).flatMap(lane => {
    const name = labelOf(lane);
    if (!name) return finding(lane, 'Nomeie a raia com a unidade organizacional, o setor, o cargo ou a função responsável.', 'fail');
    if (/^(?:raia|lane)\s*\d*$/iu.test(name)) return finding(lane, 'Troque o título genérico pelo nome do responsável pelo trabalho nesta raia.');
    return [];
  });
}

function firstActivities(container, model) {
  const queue = (container.flowElements || []).filter(node => isType(node, 'StartEvent'));
  const visited = new Set(queue);
  const activities = [];
  for (const node of queue) {
    if (isType(node, 'Activity')) {
      activities.push(node);
      continue;
    }
    for (const { targetRef } of model.outgoing.get(node) || []) {
      if (visited.has(targetRef)) continue;
      visited.add(targetRef);
      queue.push(targetRef);
    }
  }
  return activities;
}

function inspectLaneOrder(model) {
  const results = [];
  for (const container of containers(model)) {
    const laneSets = container.laneSets || [];
    if (!laneSets.some(set => set.lanes?.length > 1)) continue;
    const [activity, second] = firstActivities(container, model);
    if (!activity || second) continue;

    for (const laneSet of laneSets) {
      const lanes = laneSet.lanes || [];
      if (lanes.length < 2) continue;
      const responsible = lanes.filter(lane => [lane, ...allLanes(lane.childLaneSet || {})].some(part => part.flowNodeRef?.includes(activity)));
      if (responsible.length !== 1) continue;

      const drawn = model.diagrams.flatMap(diagram => {
        const byLane = new Map((diagram.plane?.planeElement || []).filter(item => item.bounds).map(item => [item.bpmnElement, item]));
        const shapes = lanes.map(lane => byLane.get(lane));
        if (shapes.some(shape => !shape)) return [];
        const axis = shapes[0].isHorizontal === false ? 'x' : 'y';
        return [shapes.sort((left, right) => left.bounds[axis] - right.bounds[axis])[0].bpmnElement];
      });
      if (drawn.some(lane => lane !== responsible[0])) {
        results.push(finding(activity, `A primeira atividade está na raia “${labelOf(responsible[0]) || responsible[0].id}”, que aparece depois de outra raia em uma visualização. Confira a ordem de atuação.`));
      }
    }
  }
  return results;
}

const conditionalFlows = model => model.sequenceFlows.filter(flow => flow.conditionExpression);

function inspectConditionalFlows(model) {
  return conditionalFlows(model).flatMap(flow => {
    if (flow.sourceRef?.default === flow) {
      return finding(flow, 'Confira a condição desta saída. O fluxo padrão é escolhido quando as demais condições não são satisfeitas.');
    }
    const expression = flow.conditionExpression;
    if (isType(expression, 'FormalExpression') && !expression.body?.trim()) {
      return finding(flow, 'A expressão deste fluxo condicional está vazia. Registre a condição que ativa a saída.');
    }
    return [];
  });
}

function inspectArtifacts(model) {
  const all = artifacts(model);
  const annotations = all.filter(element => isType(element, 'TextAnnotation'));
  const associations = all.filter(element => isType(element, 'Association'));
  return [
    ...annotations.map(annotation => finding(annotation, 'Confira se a anotação é essencial à leitura. Prefira a documentação da atividade ou a Instrução de Trabalho para orientações e detalhes complementares.')),
    ...associations.filter(association => association.associationDirection !== 'None' && association.associationDirection &&
      [association.sourceRef, association.targetRef].some(ref => isType(ref, 'TextAnnotation'))).map(association =>
      finding(association, 'Para vincular uma anotação ao elemento, use uma associação simples, sem seta de direção.')
    )
  ];
}

const dataTypes = ['DataObject', 'DataObjectReference', 'DataStore', 'DataStoreReference', 'DataInput', 'DataOutput'];
const isData = element => dataTypes.some(type => isType(element, type));
const dataHolders = model => [...model.processes, ...model.activities, ...model.events];

function dataAssociations(model) {
  return dataHolders(model).flatMap(holder => [...(holder.dataInputAssociations || []), ...(holder.dataOutputAssociations || [])]);
}

function hasData(model) {
  return model.flowElements.some(isData) || roots(model).some(isData) || dataHolders(model).some(holder =>
    holder.ioSpecification?.dataInputs?.length || holder.ioSpecification?.dataOutputs?.length || holder.dataInputs?.length || holder.dataOutputs?.length
  );
}

function inspectData(model) {
  const findings = [];
  const simpleLinks = artifacts(model).filter(element => isType(element, 'Association'));
  for (const association of simpleLinks) {
    const endpoints = [association.sourceRef, association.targetRef];
    if (endpoints.some(isData) && endpoints.some(ref => isType(ref, 'Activity') || isType(ref, 'Event'))) {
      findings.push(finding(association, 'Confirme se o vínculo é informativo. Para representar leitura ou geração de dados, prefira associação de dados com seta na direção da informação.'));
    }
  }
  // Modelers may omit the activity-side reference when drawing a data association.
  for (const association of dataAssociations(model)) {
    const externalReference = isType(association, 'DataInputAssociation') ? association.sourceRef?.length : association.targetRef;
    if (!externalReference && association.id) {
      findings.push(finding(association, 'Confira se a associação de dados identifica de onde vem a entrada ou para onde segue o dado gerado.'));
    }
  }
  return findings;
}

export const guideCollaborationUpdates = {
  'fluxos-mensagem': {
    additionalReferences: [guide('§5')],
    description: 'Use fluxo de mensagem para a troca de informações entre piscinas distintas. Dentro da mesma piscina, represente a ordem de execução com fluxo de sequência.'
  },
  'nome-processo': {
    additionalReferences: [guide('§3.1')],
    description: 'Compare o nome oficial da piscina responsável pelo processo com os títulos do cartão do Taiga e do Camunda.'
  }
};

export const guideCollaborationChecks = [
  {
    id: 'continuidade-sequencia', title: 'Continuidade do fluxo de sequência', section: connectorsSection, type: 'assisted',
    reference: guide('§2.4.3 e §5 · Figura 10'),
    description: 'Conecte os elementos do mesmo fluxo com fluxo de sequência, inclusive entre raias da mesma piscina. Use mensagens para a troca entre piscinas.',
    applies: model => continuousNodes(model).length > 0,
    inspect: inspectContinuity
  },
  {
    id: 'continuidade-mensagem', title: 'Continuidade entre envio e espera de retorno', section: connectorsSection, type: 'assisted',
    reference: guide('§2.4.3 · Figura 10'),
    description: 'Quando um evento intermediário envia uma mensagem e o próximo passo é esperar a resposta, ligue o evento de envio ao evento de captura com fluxo de sequência na própria piscina.',
    applies: model => sendAndWaitPairs(model).length > 0,
    inspect: inspectSendAndWait
  },
  {
    id: 'correcao-externa', title: 'Exceção de correção com participante externo', section: connectorsSection, type: 'assisted',
    reference: guide('§2.4.5 · Figura 11'),
    description: 'Quando houver correção externa, confira os eventos de envio e recebimento, a troca de mensagens entre piscinas e a retomada do fluxo após a devolução conforme a Figura 11.',
    applies: model => messageExchanges(model).length > 0,
    reviewWhenClean: true,
    inspect: inspectExternalCorrection
  },
  {
    id: 'expressao-fluxo-condicional', title: 'Expressão do fluxo condicional', section: connectorsSection, type: 'assisted',
    reference: guide('§5'),
    description: 'Confira se cada fluxo condicional tem uma expressão que determina quando a saída é percorrida e se o fluxo padrão fica disponível quando as demais condições não são satisfeitas.',
    applies: model => conditionalFlows(model).length > 0,
    reviewWhenClean: true,
    inspect: inspectConditionalFlows
  },
  {
    id: 'piscinas-externas', title: 'Identificação e detalhamento de piscinas externas', section: poolsSection, type: 'assisted',
    reference: guide('§2.7.1 e §3.1 · Figuras 18 a 20'),
    description: 'Use uma piscina por participante distinto. Mantenha a piscina externa vazia e use fluxos de mensagem para a interação. Detalhe o fluxo externo quando houver validação formal ou alinhamento com esse participante.',
    applies: model => collaborations(model).some(collaboration => collaboration.participants?.length > 1),
    inspect: inspectExternalPools
  },
  {
    id: 'titulo-processo-infinitivo', title: 'Nome do processo no infinitivo', section: poolsSection, type: 'assisted',
    reference: guide('§3.1 · Figura 20'),
    description: 'Identifique o processo da piscina responsável pelo nome oficial, começando com um verbo no infinitivo.',
    applies: model => model.modeledPools.length > 0,
    reviewWhenClean: true,
    inspect: inspectProcessTitles
  },
  {
    id: 'identificacao-raias', title: 'Identificação dos responsáveis nas raias', section: poolsSection, type: 'assisted',
    reference: guide('§3.2 · Figura 21'),
    description: 'Quando usar raias, identifique a unidade organizacional, o setor, o cargo ou a função. Use apenas as raias necessárias para a finalidade da modelagem.',
    applies: model => allLaneSets(model).some(set => set.lanes?.length > 0),
    reviewWhenClean: true,
    inspect: inspectLaneLabels
  },
  {
    id: 'ordem-raias', title: 'Ordem de atuação das raias', section: poolsSection, type: 'assisted',
    reference: guide('§3.2 · Boas práticas'),
    description: 'Organize as raias pela ordem de atuação. A primeira raia deve, de preferência, representar quem realiza a primeira atividade.',
    applies: model => allLaneSets(model).some(set => set.lanes?.length > 1),
    reviewWhenClean: true,
    inspect: inspectLaneOrder
  },
  {
    id: 'anotacoes-associacoes', title: 'Uso de anotações e associações simples', section: dataSection, type: 'assisted',
    reference: guide('§2.5.1, §5 e §7 · Figura 12'),
    description: 'Reserve anotações para o que ajuda a ler o desenho. Guarde orientações complementares na documentação da atividade ou na Instrução de Trabalho. Use associação simples para vincular uma anotação ao modelo.',
    applies: model => artifacts(model).some(element => isType(element, 'TextAnnotation') || isType(element, 'Association')),
    inspect: inspectArtifacts
  },
  {
    id: 'elementos-dados', title: 'Escolha dos elementos de dados', section: dataSection, type: 'manual',
    reference: guide('§6'),
    description: 'Confira o tipo de dado representado. Use objeto de dados para informação manipulada no processo, entrada para um dado exigido, saída para um dado produzido, coleção para uma lista e depósito para um repositório persistente.',
    applies: hasData
  },
  {
    id: 'associacao-dados', title: 'Sentido das associações de dados', section: dataSection, type: 'assisted',
    reference: guide('§5 e §6'),
    description: 'Use uma associação de dados com seta para indicar leitura ou produção de informação. A associação registra o vínculo com os dados e preserva a sequência de execução.',
    applies: model => hasData(model) || dataAssociations(model).length > 0,
    reviewWhenClean: true,
    inspect: inspectData
  },
  {
    id: 'agrupamento-visual', title: 'Agrupamento para leitura do diagrama', section: dataSection, type: 'manual',
    reference: guide('§7'),
    description: 'Use o agrupamento para reunir visualmente elementos relacionados para documentação ou análise. Revise a execução pelas atividades e pelos conectores.',
    applies: model => artifacts(model).some(element => isType(element, 'Group'))
  }
];
