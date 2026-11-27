const criterionContext = {
  'inicio-piscina': 'Add a start event to the main process flow',
  'fim-piscina': 'Add an end event to the main process flow',
  'legendas-eventos': 'Name the process events so their outcomes are clear',
  'legendas-gateways': 'Name decision branches with distinct conditions',
  'rotulos-atividades': 'Give unnamed activities a clear action',
  'eventos': 'Check event types and their relationship to preceding tasks',
  'infinitivo-atividades': 'Standardize task names using action verbs',
  'sistema-atividades': 'Identify the system used for each relevant activity',
  'eventos-temporais': 'Give timer events an exact waiting period',
  'eventos-condicionais': 'State what triggers the conditional event',
  'fluxos-mensagem': 'Check that message flows represent exchanges between participants',
  'fluxo-padrao': 'Check the expected branch and configure the default flow for a nonparallel decision',
  'direcao-leitura': 'Check the reading direction of the diagram',
  'cruzamento-fluxos': 'Inspect and reduce crossings between sequence flows',
  'ziguezague': 'Simplify the layout to avoid unnecessary reversals',
  'visualizacoes-alternativas': 'Assess whether reviewers need an alternate view',
  'tarefa-gateway': 'Identify the preceding task which determines the outcome of a decision',
  'nome-processo': 'Compare the process name in the diagram and external records',
  'cartao-taiga': 'Verify the completeness of the external work item',
  'it-atualizada': 'Verify the latest version of the work instructions',
  'macroprocessos-it': 'Confirm the work instructions identify the parent processes',
  'link-diagrama-it': 'Verify the diagram viewing link in the work instructions',
  'descricao-atividades-it': 'Check that the work instructions list the activities in sequence',
  'versoes-it': 'Confirm how work instruction versions are counted'
};

const modelOptions = {
  expectedInputs: [{ type: 'text', languages: ['en'] }],
  expectedOutputs: [{ type: 'text', languages: ['en'] }]
};

export async function reviewPlanAvailability(model = globalThis.LanguageModel) {
  try {
    if (typeof model?.create !== 'function' || typeof model.availability !== 'function') return 'unavailable';
    return await model.availability(modelOptions);
  } catch {
    return 'unavailable';
  }
}

export async function prioritizeReview(suggestions, checks, { model = globalThis.LanguageModel, signal, onDownload } = {}) {
  const byId = new Map(checks.map((check) => [check.id, check]));
  // Send only fixed English criterion descriptions and counts to the device model.
  // The result is a permutation of local suggestions, which retain their Portuguese wording.
  const candidates = suggestions.map((suggestion, index) => {
    const check = byId.get(suggestion.checkId);
    return {
      number: index + 1,
      action: criterionContext[suggestion.checkId] ?? 'Inspect the wording or presentation of the diagram',
      status: check?.status === 'fail' ? 'confirmed issue' : 'review recommendation',
      observedFindings: check?.findings.length ?? 0,
      linkedElement: Boolean(suggestion.elementId)
    };
  });
  const session = await model.create({ ...modelOptions, signal, monitor: onDownload });
  try {
    const prompt = [
      'You are ordering the steps of a manual BPMN review. Prioritize confirmed issues and use dependencies to minimize rework. Prefer reviewing process flow and branch logic before labels that depend on them, and settle the process before reviewing dependent documents.',
      'Use the observed findings and the presence of a linked element to decide which actions are most specific. Include every candidate exactly once. Return only a JSON array of candidate numbers, most useful first.',
      JSON.stringify(candidates)
    ].join('\n');
    const response = await session.prompt(prompt, { signal });
    const json = response.trim().replace(/^```(?:json)?\s*|\s*```$/gi, '');
    const order = JSON.parse(json);
    if (!Array.isArray(order) || order.length !== candidates.length || new Set(order).size !== candidates.length ||
        order.some((number) => !Number.isInteger(number) || number < 1 || number > candidates.length)) {
      throw new Error('O modelo devolveu uma ordem incompleta.');
    }
    return order.map((number) => suggestions[number - 1]);
  } finally {
    session.destroy();
  }
}
