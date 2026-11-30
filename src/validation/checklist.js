import { inspectCrossings } from './layout.js';
import { finding, isType, labelOf } from './model.js';
import { guideCollaborationChecks, guideCollaborationUpdates } from './guide-collaboration.js';
import { guideLanguageChecks, guideLanguageUpdates } from './guide-language.js';
import { guideLayoutChecks, guideLayoutUpdates } from './guide-layout.js';

const diagram = 'Diagrama';
const practices = 'Boas práticas';
const documents = 'Taiga e IT';
const checklistItem = item => `Página 2 · Check-list, item ${item}`;
const practiceItem = item => `Página 2 · Melhores práticas, item ${item}`;

const binaryAnswer = /^(?:sim|nao|sim nao|nao sim)$/u;
const genericTime = /^(?:aguardar prazo|aguardar periodo|quando chegar a data)$/u;
const systemInParentheses = /\(\s*[^()\s][^()]*\)/u;

function normalizedLabel(element) {
  return labelOf(element).toLowerCase().normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\d]+/gu, ' ')
    .trim();
}

function missingEventFindings(model, eventType, eventName) {
  const withoutEvent = model.modeledPools.filter(({ process }) =>
    !process.flowElements?.some(element => isType(element, eventType))
  );

  return withoutEvent.map(({ pool, process }) => finding(
    pool || process,
    `Inclua pelo menos um evento ${eventName} no fluxo principal desta ${pool ? 'piscina' : 'modelagem'}.`,
    'fail'
  ));
}

function checkExclusiveLabels(model) {
  const findings = [];

  for (const gateway of model.exclusiveSplits) {
    if (binaryAnswer.test(normalizedLabel(gateway))) {
      findings.push(finding(gateway, 'Use uma legenda que identifique a decisão. Substitua “Sim/Não” pela condição avaliada.', 'fail'));
    }

    for (const flow of model.outgoing.get(gateway)) {
      if (!labelOf(flow)) {
        findings.push(finding(flow, 'Acrescente uma legenda que explicite a condição desta saída do gateway exclusivo.', 'fail'));
      } else if (binaryAnswer.test(normalizedLabel(flow))) {
        findings.push(finding(flow, 'Substitua “Sim/Não” por uma condição que identifique este caminho.', 'fail'));
      }
    }
  }

  return findings;
}

function inspectProcessNames(model) {
  const findings = [];

  for (const { pool, process } of model.modeledPools) {
    const poolName = labelOf(pool);
    const processName = labelOf(process);

    if (pool && !poolName) {
      findings.push(finding(pool, 'A piscina não tem nome no arquivo. Confira o título que deve constar no Taiga e no Camunda.'));
    } else if (poolName && processName && poolName !== processName) {
      findings.push(finding(pool, `O nome da piscina é “${poolName}” e o do processo no XML é “${processName}”. Confira os títulos no Taiga e no Camunda.`));
    }
  }

  return findings;
}

function inspectActivityInfinitives(model) {
  return model.activities.filter(element => {
    const firstWord = labelOf(element).toLowerCase().match(/\p{L}+/u)?.[0];
    return firstWord && !/(?:ar|er|ir|or|ôr)$/u.test(firstWord);
  }).map(element => finding(element, 'Confira se o primeiro termo do nome é um verbo no infinitivo.'));
}

function genericTimeEvents(model) {
  return [...new Set([...model.temporalEvents, ...model.conditionalEvents])]
    .filter(event => genericTime.test(normalizedLabel(event)));
}

function owningPool(endpoint, collaboration) {
  const participants = collaboration?.participants || [];
  if (participants.includes(endpoint)) {
    return endpoint;
  }

  let owner = endpoint?.$parent;
  while (owner && !isType(owner, 'Process')) {
    owner = owner.$parent;
  }

  if (!owner) {
    return undefined;
  }

  const pools = participants.filter(participant => participant.processRef === owner);
  return pools.length === 1 ? pools[0] : undefined;
}

function inspectMessageFlows(model) {
  return model.messageFlows.flatMap(flow => {
    const from = owningPool(flow.sourceRef, flow.$parent);
    const to = owningPool(flow.targetRef, flow.$parent);

    if (!from || !to) {
      return finding(flow, 'Confirme se a mensagem representa uma troca entre piscinas diferentes.');
    }

    return from === to
      ? finding(flow, 'O fluxo de mensagem liga elementos da mesma piscina. Confira o tipo de conector.', 'fail')
      : [];
  });
}

function inspectDefaultFlows(model) {
  return [
    ...model.defaultFlowBranches.filter(element => !element.default).map(element => finding(
      element,
      'Defina uma das saídas como fluxo padrão e confira se ela representa o caminho esperado do processo.',
      'fail'
    )),
    ...model.nodesWithDefaultFlow.map(({ default: flow }) =>
      finding(flow, 'Confira se este fluxo padrão representa o caminho esperado do processo.')
    ),
    ...model.eventBasedBranches.map(element => {
      const hasExpectedPath = element.documentation?.some(({ text }) =>
        text?.split(/\r?\n/u).some(line => /^caminho esperado\s*:\s*\S/iu.test(line.trim()))
      );
      if (hasExpectedPath) {
        return finding(element, 'Confira se o caminho esperado documentado corresponde a uma saída acionada por evento.');
      }

      return finding(
        element,
        'Registre o caminho esperado na documentação deste gateway, em uma linha com “Caminho esperado: nome da saída”. A escolha da saída neste gateway é determinada pelos eventos.',
        'fail'
      );
    })
  ];
}

const originalChecklist = [
  {
    id: 'inicio-piscina',
    title: 'Evento de início por piscina',
    section: diagram,
    type: 'automatic',
    reference: practiceItem(1),
    description: 'Confira se cada piscina com fluxo modelado tem ao menos um evento de início no nível principal.',
    inspect: model => missingEventFindings(model, 'StartEvent', 'de início')
  },
  {
    id: 'fim-piscina',
    title: 'Evento de fim por piscina',
    section: diagram,
    type: 'automatic',
    reference: practiceItem(1),
    description: 'Confira se cada piscina com fluxo modelado tem ao menos um evento de fim no nível principal.',
    inspect: model => missingEventFindings(model, 'EndEvent', 'de fim')
  },
  {
    id: 'legendas-eventos',
    title: 'Legendas dos eventos',
    section: diagram,
    type: 'automatic',
    reference: checklistItem(3),
    description: 'Inclua uma legenda em cada evento do fluxo.',
    applies: model => model.events.length > 0,
    inspect: model => model.events.filter(event => !labelOf(event)).map(event =>
      finding(event, 'Inclua uma legenda que explique o que acontece neste evento.', 'fail')
    )
  },
  {
    id: 'legendas-gateways',
    title: 'Legendas dos gateways exclusivos',
    section: diagram,
    type: 'automatic',
    reference: checklistItem(3),
    description: 'Descreva as condições nas saídas de decisão dos gateways exclusivos. Use legendas específicas para cada caminho.',
    applies: model => model.exclusiveSplits.length > 0,
    inspect: checkExclusiveLabels
  },
  {
    id: 'rotulos-atividades',
    title: 'Nomes das atividades',
    section: diagram,
    type: 'automatic',
    reference: checklistItem(5),
    description: 'Dê um nome a cada atividade, incluindo subprocessos e tarefas de chamada.',
    applies: model => model.activities.length > 0,
    inspect: model => model.activities.filter(element => !labelOf(element)).map(element =>
      finding(element, 'Dê um nome que descreva o trabalho realizado nesta atividade.', 'fail')
    )
  },
  {
    id: 'eventos',
    title: 'Tipos de evento e coerência das legendas',
    section: diagram,
    type: 'manual',
    reference: 'Página 2 · Check-list, itens 2 e 3',
    description: 'Confira a adequação dos tipos de evento de início, intermediário e de fim, e a relação das legendas com a atividade anterior, quando houver.',
    applies: model => model.events.length > 0
  },
  {
    id: 'infinitivo-atividades',
    title: 'Verbo no infinitivo e abreviações',
    section: diagram,
    type: 'assisted',
    reviewWhenClean: true,
    reference: checklistItem(5),
    description: 'Comece os nomes das atividades com um verbo no infinitivo e evite abreviações.',
    applies: model => model.activities.length > 0,
    inspect: inspectActivityInfinitives
  },
  {
    id: 'sistema-atividades',
    title: 'Sistema usado na atividade',
    section: diagram,
    type: 'assisted',
    reviewWhenClean: true,
    reference: checklistItem(5),
    description: 'Indique entre parênteses o sistema utilizado e confirme a aplicabilidade em cada atividade.',
    applies: model => model.activities.length > 0,
    inspect: model => model.activities.filter(element => !systemInParentheses.test(labelOf(element))).map(element =>
      finding(element, 'Confira se esta atividade usa um sistema e, quando aplicável, indique qual entre parênteses.')
    )
  },
  {
    id: 'eventos-temporais',
    title: 'Prazo nos eventos temporais',
    section: diagram,
    type: 'assisted',
    reviewWhenClean: true,
    reference: 'Página 2 · Evento condicional temporal',
    description: 'Expresse a condição temporal objetivamente. Informe o período de tempo, preferencialmente em dias, meses ou anos.',
    applies: model => model.temporalEvents.length > 0 || genericTimeEvents(model).length > 0,
    inspect: model => genericTimeEvents(model).map(event =>
      finding(event, 'A legenda descreve um prazo genérico. Informe quando o evento ocorre, por exemplo “Prazo de 5 dias”.', 'fail')
    )
  },
  {
    id: 'eventos-condicionais',
    title: 'Descrição dos eventos condicionais',
    section: diagram,
    type: 'manual',
    reference: 'Página 2 · Evento condicional',
    description: 'Confira se a legenda descreve a ação de forma concisa, por exemplo “Assinaturas coletadas”.',
    applies: model => model.conditionalEvents.length > 0,
    inspect: model => model.conditionalEvents.map(event =>
      finding(event, 'Confira se a legenda expressa de forma concisa o que precisa acontecer.')
    )
  },
  {
    id: 'fluxos-mensagem',
    title: 'Fluxos de mensagem entre piscinas',
    section: diagram,
    type: 'assisted',
    reference: 'Página 1 · Conectores, fluxo de mensagem',
    description: 'Use fluxo de mensagem para representar uma troca de informações entre piscinas.',
    applies: model => model.messageFlows.length > 0,
    inspect: inspectMessageFlows
  },
  {
    id: 'fluxo-padrao',
    title: 'Fluxo padrão e caminho esperado',
    section: diagram,
    type: 'assisted',
    reference: 'Página 1 · Conectores, fluxo padrão · Regra complementar do AutoSuporte',
    description: 'Defina um fluxo padrão nas decisões ou atividades com múltiplas saídas condicionais. Nas decisões baseadas em eventos, documente o caminho esperado no gateway.',
    applies: model => model.defaultFlowBranches.length > 0 || model.nodesWithDefaultFlow.length > 0 || model.eventBasedBranches.length > 0,
    inspect: inspectDefaultFlows
  },
  {
    id: 'direcao-leitura',
    title: 'Direção de leitura',
    section: practices,
    type: 'manual',
    reference: practiceItem(2),
    description: 'Confira se a leitura segue, sempre que possível, da esquerda para a direita e de cima para baixo.',
    applies: model => model.flowElements.length > 0
  },
  {
    id: 'cruzamento-fluxos',
    title: 'Cruzamentos de fluxos de sequência',
    section: practices,
    type: 'assisted',
    reviewWhenClean: true,
    reference: practiceItem(3),
    description: 'Evite cruzar fluxos de sequência. Revise as interseções sugeridas e observe o restante do desenho.',
    applies: model => model.sequenceFlows.length > 1,
    inspect: inspectCrossings
  },
  {
    id: 'ziguezague',
    title: 'Disposição dos elementos',
    section: practices,
    type: 'manual',
    reference: practiceItem(4),
    description: 'Confira se os elementos estão dispostos de forma contínua, evitando zigue-zagues desnecessários.',
    applies: model => model.sequenceFlows.length > 1
  },
  {
    id: 'visualizacoes-alternativas',
    title: 'Visualizações para diferentes públicos',
    section: practices,
    type: 'manual',
    reference: practiceItem(5),
    description: 'Avalie quais visualizações do processo atendem aos objetivos e às necessidades de cada público.'
  },
  {
    id: 'tarefa-gateway',
    title: 'Tarefa anterior à decisão',
    section: practices,
    type: 'assisted',
    reviewWhenClean: true,
    reference: practiceItem(6),
    description: 'Inclua uma tarefa que determine as condições antes do gateway de decisão. Confira se as legendas dos caminhos refletem essas condições.',
    applies: model => model.decisionGateways.length > 0,
    inspect: model => model.decisionGateways.filter(gateway =>
      !model.incoming.get(gateway)?.some(flow => isType(flow.sourceRef, 'Task') || isType(flow.sourceRef, 'CallActivity'))
    ).map(gateway => finding(gateway, 'Nenhuma tarefa está ligada diretamente a este gateway. Confira onde as condições da decisão são determinadas.'))
  },
  {
    id: 'nome-processo',
    title: 'Mesmo nome no Taiga, no Camunda e na piscina',
    section: documents,
    type: 'manual',
    reference: checklistItem(1),
    description: 'Compare o nome do processo no cartão do Taiga, no Camunda e na piscina do diagrama.',
    inspect: inspectProcessNames
  },
  {
    id: 'cartao-taiga',
    title: 'Cartão do Taiga preenchido',
    section: documents,
    type: 'manual',
    reference: checklistItem(4),
    description: 'Preencha e confira os campos do cartão do Taiga antes de enviar o diagrama para revisão.'
  },
  {
    id: 'it-atualizada',
    title: 'Instrução de Trabalho atualizada',
    section: documents,
    type: 'manual',
    reference: checklistItem(6),
    description: 'Confira se a Instrução de Trabalho (IT) corresponde à versão atual disponível no link do Taiga.'
  },
  {
    id: 'macroprocessos-it',
    title: 'Macroprocessos no cabeçalho da IT',
    section: documents,
    type: 'manual',
    reference: checklistItem(7),
    description: 'Confira no PPN o macroprocesso do Governo. Preencha o macroprocesso do órgão conforme a Cadeia de Valor ou deixe esse campo em branco quando o órgão ainda não a tiver.'
  },
  {
    id: 'link-diagrama-it',
    title: 'Link do diagrama para visualização',
    section: documents,
    type: 'manual',
    reference: checklistItem(8),
    description: 'Abra o link na IT para verificar se ele aponta para o diagrama correto com permissão de visualização.'
  },
  {
    id: 'descricao-atividades-it',
    title: 'Descrição numerada das atividades na IT',
    section: documents,
    type: 'manual',
    reference: checklistItem(9),
    description: 'Confira se a IT descreve e numera as atividades do diagrama. Mantenha os eventos sem numeração.'
  },
  {
    id: 'versoes-it',
    title: 'Contagem de versões da IT',
    section: documents,
    type: 'manual',
    reference: checklistItem(10),
    description: 'Conte as versões da Instrução de Trabalho a partir da publicação.'
  }
];

const extensions = [guideLanguageUpdates, guideLayoutUpdates, guideCollaborationUpdates];

export const definitions = [
  ...originalChecklist.map((check) => {
    const updates = extensions.map((extension) => extension[check.id]).filter(Boolean);
    return {
      ...check,
      ...Object.assign({}, ...updates),
      reference: `Checklist original · ${check.reference}`,
      additionalReferences: [...new Set(updates.flatMap((change) => change.additionalReferences || []))]
    };
  }),
  ...guideLanguageChecks,
  ...guideLayoutChecks,
  ...guideCollaborationChecks
];

export function publicMetadata({ id, title, section, type, reference, additionalReferences = [], description }) {
  return { id, title, section, type, reference, additionalReferences, description };
}
