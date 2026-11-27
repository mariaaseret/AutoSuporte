import { isType, labelOf, readModel } from './validation/model.js';

const MAX_SUGGESTIONS = 6;
const LABEL_LIMIT = 120;

const activityVerbs = new Map([
  ['análise', 'Analisar'], ['aprovação', 'Aprovar'], ['cadastro', 'Cadastrar'],
  ['conferência', 'Conferir'], ['elaboração', 'Elaborar'], ['emissão', 'Emitir'],
  ['envio', 'Enviar'], ['publicação', 'Publicar'], ['recebimento', 'Receber'],
  ['registro', 'Registrar'], ['rejeição', 'Rejeitar'], ['solicitação', 'Solicitar'],
  ['triagem', 'Triar'], ['validação', 'Validar']
]);

const activityParticiples = new Map([
  ['analisar', 'analisad'], ['aprovar', 'aprovad'], ['cadastrar', 'cadastrad'],
  ['conferir', 'conferid'], ['emitir', 'emitid'], ['enviar', 'enviad'],
  ['publicar', 'publicad'], ['receber', 'recebid'], ['registrar', 'registrad'],
  ['rejeitar', 'rejeitad'], ['solicitar', 'solicitad'], ['validar', 'validad']
]);

const objectAgreement = new Map([
  ['a', 'a'], ['as', 'as'], ['o', 'o'], ['os', 'os'], ['complementação', 'a'],
  ['documentação', 'a'], ['documento', 'o'], ['documentos', 'os'], ['ofício', 'o'],
  ['parecer', 'o'], ['pedido', 'o'], ['processo', 'o'], ['requerimento', 'o'],
  ['resposta', 'a'], ['solicitação', 'a']
]);

const oppositeAdjectives = new Map([
  ['completo', 'incompleto'], ['completa', 'incompleta'], ['completos', 'incompletos'],
  ['completas', 'incompletas'], ['válido', 'inválido'], ['válida', 'inválida'],
  ['válidos', 'inválidos'], ['válidas', 'inválidas']
]);

function shorten(text) {
  return text.length > LABEL_LIMIT ? `${text.slice(0, LABEL_LIMIT - 1).trimEnd()}…` : text;
}

function locator(element) {
  return { elementId: element?.id, label: shorten(labelOf(element) || element?.id || '') };
}

function withEvidence(details, found, checkId) {
  return {
    ...details,
    rationale: details.rationale || shorten(found.message || ''),
    checkId,
    elementId: found.elementId,
    label: shorten(found.label || found.elementId || ''),
    source: 'checklist'
  };
}

function defaultFlow(found, node, model) {
  if (isType(node, 'EventBasedGateway') || found.message?.startsWith('Registre o caminho esperado na documentação deste gateway')) {
    if (found.severity !== 'fail') {
      return {
        title: 'Confira a alternativa documentada',
        action: 'Compare o nome registrado na documentação do gateway com as saídas desenhadas. Confirme se o evento que aciona essa saída corresponde ao cenário usual.',
        rationale: 'O gateway tem um caminho esperado documentado.'
      };
    }

    return {
      title: 'Documente o caminho esperado por evento',
      action: 'Identifique o evento que aciona o cenário usual. Registre na documentação do gateway o nome da saída que representa esse cenário.',
      rationale: 'Neste gateway, o evento que ocorre determina o caminho seguido.',
      draft: 'Caminho esperado: [nome da saída]'
    };
  }

  if (found.severity === 'fail') {
    const alternatives = model?.outgoing.get(node) || [];
    const branchLabels = alternatives.slice(0, 4).map((flow) => {
      const name = labelOf(flow);
      if (name) return `“${shorten(name)}”`;
      const destination = labelOf(flow.targetRef);
      return destination ? `saída para “${shorten(destination)}”` : `“${shorten(flow.id || 'saída sem legenda')}”`;
    });
    if (alternatives.length > 4) branchLabels.push('outras saídas');

    return {
      title: 'Defina a saída padrão',
      action: 'Confirme com o responsável pelo processo qual saída é o caminho esperado e marque-a como fluxo padrão no modelador. Se o diagrama for executável, simule o caso em que as demais condições não são atendidas.',
      rationale: branchLabels.length ? `Saídas da decisão: ${branchLabels.join(', ')}.` : undefined
    };
  }

  const name = labelOf(node);
  return {
    title: 'Valide o caminho marcado como padrão',
    action: 'Percorra a saída padrão até seu primeiro resultado e confirme com o responsável se ela representa o cenário esperado. Compare com um caso que aciona uma saída alternativa.',
    rationale: name ? `A saída “${shorten(name)}” está marcada como fluxo padrão.` : undefined
  };
}

function endEventDraft(activity) {
  if (!isType(activity, 'Activity')) return undefined;
  const label = labelOf(activity).replace(/\s+\([^()]+\)$/u, '');
  const match = /^(\p{L}+) (\p{L}+(?:[ -]\p{L}+)*)$/u.exec(label);
  if (!match) return undefined;

  const stem = activityParticiples.get(match[1].toLowerCase());
  const object = match[2];
  const words = object.toLowerCase().split(' ');
  const agreement = objectAgreement.get(words[0]);
  const simpleObject = words.length === 1 || (words.length <= 3 && ['a', 'as', 'o', 'os'].includes(words[0]));
  if (!stem || !agreement || !simpleObject) return undefined;
  return `${object.charAt(0).toUpperCase()}${object.slice(1)} ${stem}${agreement}`;
}

function eventLabel(_found, event, model) {
  if (isType(event, 'StartEvent')) {
    return {
      title: 'Nomeie o gatilho de início',
      action: 'Pergunte o que já aconteceu quando este fluxo começa. Use essa resposta como legenda.',
      draft: '[Gatilho observado], por exemplo “Solicitação recebida” se esse for o início real do processo.'
    };
  }

  if (isType(event, 'EndEvent')) {
    const predecessors = model?.incoming.get(event) || [];
    const activity = predecessors.length === 1 ? predecessors[0].sourceRef : undefined;
    const draft = endEventDraft(activity);
    return {
      title: 'Dê nome ao resultado deste caminho',
      action: 'Use a legenda para registrar o estado atingido ao encerrar este caminho. Confirme se o rascunho representa o resultado real.',
      rationale: labelOf(activity) ? `A atividade imediatamente anterior é “${shorten(labelOf(activity))}”.` : undefined,
      draft
    };
  }

  return {
    title: 'Explique o que acontece no evento',
    action: 'Identifique o que o evento sinaliza, como uma mensagem recebida, uma condição atendida ou um prazo vencido. Descreva o fato observável na legenda.'
  };
}

function decisionLabel(_found, node) {
  const flow = isType(node, 'SequenceFlow') ? node : undefined;
  const gateway = flow?.sourceRef || node;
  const question = labelOf(gateway);
  const option = labelOf(flow).toLowerCase().replace(/[^\p{L}]/gu, '');
  const match = /^(?:[ao]s? )?(\p{L}+)(?: (está|estão))? (\p{L}+)\?$/iu.exec(question);
  const opposite = match && oppositeAdjectives.get(match[3].toLowerCase());
  let draft;
  if (opposite && option === 'sim') draft = question.slice(0, -1);
  if (opposite && ['não', 'nao'].includes(option)) draft = `${question.slice(0, -match[3].length - 1)}${opposite}`;
  return {
    title: 'Escreva a condição desta saída',
    action: 'Descreva a condição que leva a este caminho de forma compreensível por si só. Confirme se a legenda vale para todos os casos da saída.',
    rationale: question ? `A decisão está identificada como “${shorten(question)}”.` : undefined,
    draft
  };
}

function activityLabel(_found, node) {
  const current = labelOf(node);
  const nominal = /^(\p{L}+) (de|da|do|das|dos) (.+)$/iu.exec(current);
  const verb = nominal && activityVerbs.get(nominal[1].toLowerCase());
  const articles = { de: '', da: 'a ', do: 'o ', das: 'as ', dos: 'os ' };
  const draft = verb ? `${verb} ${articles[nominal[2].toLowerCase()]}${nominal[3]}` : undefined;
  return {
    title: current ? 'Reescreva a tarefa como ação' : 'Descreva a ação da tarefa',
    action: 'Escreva a ação no infinitivo e indique seu objeto. Preserve o nome do sistema entre parênteses quando ele for usado na tarefa.',
    rationale: draft ? `O título atual começa com o substantivo “${nominal[1]}”.` : undefined,
    draft: draft && shorten(draft)
  };
}

const builders = new Map([
  ['fluxo-padrao', defaultFlow],
  ['legendas-gateways', decisionLabel],
  ['legendas-eventos', eventLabel],
  ['rotulos-atividades', activityLabel],
  ['inicio-piscina', () => ({
    title: 'Identifique o fato que inicia o fluxo',
    action: 'Pergunte o que dá origem ao processo nesta piscina e ligue o evento de início à primeira atividade. Confira se algum fluxo alternativo começa de outra forma.'
  })],
  ['fim-piscina', () => ({
    title: 'Feche os caminhos do processo',
    action: 'Siga as saídas de cada decisão até o fim e modele o resultado de cada caminho. Dê uma legenda ao evento final de cada resultado distinto.'
  })],
  ['eventos-temporais', () => ({
    title: 'Dê um marco ao prazo',
    action: 'Confirme a unidade, a duração e o fato a partir do qual o prazo começa a contar. Use o prazo real na legenda.',
    draft: '“[Quantidade e unidade de tempo] após [fato que dispara a contagem]”.'
  })],
  ['infinitivo-atividades', activityLabel],
  ['tarefa-gateway', () => ({
    title: 'Identifique quem determina a condição',
    action: 'Rastreie a tarefa que apura os dados usados pela decisão. Confirme se o diagrama mostra essa tarefa antes das alternativas e se o seu título explica a verificação.'
  })],
  ['sistema-atividades', () => ({
    title: 'Identifique o sistema na tarefa',
    action: 'Confirme com a raia responsável se a tarefa usa algum sistema. Quando usar, acrescente o nome reconhecido pela equipe ao título.',
    draft: '“[Verbo] [objeto da tarefa] ([nome do sistema])”.'
  })]
]);

export async function suggestReview(analysis, xml) {
  const model = xml ? await readModel(xml).catch(() => null) : null;
  const nodes = new Map(model?.flowElements.map((element) => [element.id, element]));
  const checks = new Map(analysis.checks.map((check) => [check.id, check]));
  const suggestions = [];
  const usedElements = new Set();

  function add(suggestion) {
    if (suggestion.elementId && usedElements.has(suggestion.elementId)) return false;
    if (suggestion.elementId) usedElements.add(suggestion.elementId);
    suggestions.push(suggestion);
    return true;
  }

  for (const severity of ['fail', 'review']) {
    for (const [criterion, build] of builders) {
      const check = checks.get(criterion);
      if (!check || !['fail', 'review'].includes(check.status)) continue;
      for (const found of check.findings) {
        const signal = found.severity || check.status;
        if (signal !== severity) continue;
        if (add(withEvidence(build(found, nodes.get(found.elementId), model), found, criterion))) break;
      }
      if (suggestions.length === MAX_SUGGESTIONS) return suggestions;
    }
  }

  for (const activity of model?.activities || []) {
    if (usedElements.has(activity.id)) continue;
    const proposed = activityLabel(undefined, activity);
    if (!proposed.draft) continue;
    add({ ...proposed, ...locator(activity), checkId: 'infinitivo-atividades', source: 'sugestao' });
    if (suggestions.length === MAX_SUGGESTIONS) return suggestions;
  }

  if (checks.get('nome-processo')?.status === 'review') {
    const name = analysis.processNames?.[0];
    add({
      title: 'Confira os títulos em uma única rodada',
      action: 'Abra a piscina, o cartão do Taiga e o diagrama no Camunda lado a lado. Compare o título e depois confira se o link da Instrução de Trabalho abre o mesmo diagrama em modo de visualização.',
      rationale: name ? `O arquivo apresenta o título “${shorten(name)}”.` : 'O título do processo precisa ser conferido nos registros usados pela equipe.',
      checkId: 'nome-processo',
      source: 'sugestao'
    });
  }

  return suggestions;
}
