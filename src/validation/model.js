import { BpmnModdle } from 'bpmn-moddle';

const moddle = new BpmnModdle();

const flowReferenceProperties = new Set([
  'sourceRef', 'targetRef', 'processRef', 'attachedToRef', 'flowNodeRef', 'default', 'eventDefinitionRef'
]);
const invalidXml = 'Não foi possível ler o XML como BPMN 2.0. Confira o arquivo ou exporte o diagrama novamente.';

export function isType(element, type) {
  return element?.$instanceOf?.(`bpmn:${type}`) === true;
}

export function labelOf(element) {
  return element?.name?.trim().replace(/\s+/gu, ' ') || '';
}

export function finding(element, message, severity = 'review') {
  return {
    elementId: element?.id || null,
    label: labelOf(element) || element?.id || undefined,
    message,
    severity
  };
}

function collectFlowElements(processes) {
  const queue = [...processes];
  const flowElements = [];

  for (const container of queue) {
    for (const element of container.flowElements || []) {
      flowElements.push(element);

      if (isType(element, 'SubProcess')) {
        queue.push(element);
      }
    }
  }

  return flowElements;
}

function addConnection(connections, endpoint, flow) {
  const linked = connections.get(endpoint) || [];
  linked.push(flow);
  connections.set(endpoint, linked);
}

function listPools(collaborations, processes) {
  const pools = collaborations.flatMap(collaboration => collaboration.participants || []);
  const modeledPools = pools
    .filter(pool => isType(pool.processRef, 'Process'))
    .map(pool => ({ pool, process: pool.processRef }));
  const linkedProcesses = new Set(modeledPools.map(({ process }) => process));

  for (const process of processes) {
    if (!linkedProcesses.has(process)) {
      modeledPools.push({ process });
    }
  }

  return modeledPools;
}

function warningText(warning) {
  if (isReferenceWarning(warning)) {
    const origin = warning.element?.id ? ` em ${warning.element.id}` : '';
    return `Referência não resolvida${origin} para ${warning.value}.`;
  }

  if (warning.message?.startsWith('unsupported document encoding')) {
    return 'A codificação declarada no XML difere de UTF-8. Confira a leitura de caracteres especiais.';
  }

  if (warning.property) {
    const origin = warning.element?.id ? ` em ${warning.element.id}` : '';
    return `O leitor encontrou o atributo adicional ${warning.property}${origin}.`;
  }

  return 'O leitor BPMN encontrou conteúdo adicional que pode afetar a interpretação do arquivo.';
}

function isReferenceWarning(warning) {
  return warning.property && warning.message?.startsWith('unresolved reference');
}

export async function readModel(xml) {
  if (typeof xml !== 'string' || !xml.trim()) {
    throw new Error('O arquivo BPMN está vazio. Selecione um diagrama exportado em BPMN 2.0.');
  }

  let parsed;

  try {
    parsed = await moddle.fromXML(xml, 'bpmn:Definitions', { lax: false });
  } catch (cause) {
    throw new Error(invalidXml, { cause });
  }

  const { rootElement, warnings } = parsed;
  const malformed = warnings.find(warning => warning.error);
  if (malformed) {
    throw new Error(invalidXml, { cause: malformed.error });
  }

  const roots = rootElement.rootElements || [];
  const processes = roots.filter(root => isType(root, 'Process'));

  if (!processes.length) {
    throw new Error('O arquivo não contém um processo BPMN para analisar. Exporte o diagrama com o fluxo do processo.');
  }

  const invalidReference = warnings.find(warning =>
    isReferenceWarning(warning) && flowReferenceProperties.has(warning.property.split(':').at(-1))
  );

  if (invalidReference) {
    throw new Error(`${warningText(invalidReference)} Corrija o arquivo para executar a análise.`);
  }

  const collaborations = roots.filter(root => isType(root, 'Collaboration'));
  const flowElements = collectFlowElements(processes);
  const sequenceFlows = flowElements.filter(element => isType(element, 'SequenceFlow'));
  const messageFlows = collaborations.flatMap(collaboration => collaboration.messageFlows || []);
  const incoming = new Map();
  const outgoing = new Map();

  for (const flow of sequenceFlows) {
    if (!isType(flow.sourceRef, 'FlowNode') || !isType(flow.targetRef, 'FlowNode')) {
      throw new Error(`O fluxo de sequência ${flow.id || 'sem ID'} precisa de origem e destino válidos.`);
    }
    if (flow.sourceRef.$parent !== flow.$parent || flow.targetRef.$parent !== flow.$parent) {
      throw new Error(`O fluxo de sequência ${flow.id || 'sem ID'} precisa conectar elementos do mesmo processo ou subprocesso.`);
    }

    addConnection(outgoing, flow.sourceRef, flow);
    addConnection(incoming, flow.targetRef, flow);
  }

  for (const flow of messageFlows) {
    if (!isType(flow.sourceRef, 'InteractionNode') || !isType(flow.targetRef, 'InteractionNode')) {
      throw new Error(`O fluxo de mensagem ${flow.id || 'sem ID'} precisa de origem e destino válidos.`);
    }
  }

  const nodes = flowElements.filter(element => isType(element, 'FlowNode'));
  const nodesWithDefaultFlow = nodes.filter(element => element.default);
  for (const element of nodesWithDefaultFlow) {
    if (!outgoing.get(element)?.includes(element.default)) {
      throw new Error(`O fluxo padrão de ${element.id || 'um elemento sem ID'} precisa ser uma das suas saídas.`);
    }
  }

  const events = nodes.filter(element => isType(element, 'Event'));
  const temporalEvents = events.filter(event => hasEventDefinition(event, 'TimerEventDefinition'));
  const conditionalEvents = events.filter(event => hasEventDefinition(event, 'ConditionalEventDefinition'));
  const activities = nodes.filter(element => isType(element, 'Activity'));
  const branches = nodes.filter(element => (outgoing.get(element)?.length || 0) > 1);
  const decisionGateways = branches.filter(element =>
    ['ExclusiveGateway', 'InclusiveGateway', 'ComplexGateway'].some(type => isType(element, type))
  );
  const conditionalActivityBranches = activities.filter(element => {
    const exits = outgoing.get(element);
    return exits?.length > 1 && exits.some(flow => flow.conditionExpression);
  });
  const eventBasedBranches = branches.filter(element =>
    isType(element, 'EventBasedGateway') && element.eventGatewayType !== 'Parallel'
  );

  return {
    rootElement,
    diagrams: rootElement.diagrams || [],
    warnings: [...new Set(warnings.map(warningText))],
    processes,
    modeledPools: listPools(collaborations, processes),
    flowElements,
    sequenceFlows,
    messageFlows,
    incoming,
    outgoing,
    events,
    temporalEvents,
    conditionalEvents,
    activities,
    nodesWithDefaultFlow,
    defaultFlowBranches: [...decisionGateways, ...conditionalActivityBranches],
    eventBasedBranches,
    decisionGateways,
    exclusiveSplits: decisionGateways.filter(element => isType(element, 'ExclusiveGateway'))
  };
}

function hasEventDefinition(event, type) {
  const definitions = [...(event.eventDefinitions || []), ...(event.eventDefinitionRef || [])];
  return definitions.some(definition => isType(definition, type));
}
