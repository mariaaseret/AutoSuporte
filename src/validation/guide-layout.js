import { inspectCrossings } from './layout.js';
import { finding, isType, labelOf } from './model.js';

const visual = 'Apresentação visual';
const guide = section => `Guia EPROC-SC · §${section}`;
const observationLimit = 20;
const returnInspectionLimit = 120;
const movementTolerance = 24;
const neutralNames = new Set([
  'none', 'transparent', 'inherit', 'initial', 'unset', 'currentcolor', 'auto',
  'black', 'white', 'gray', 'grey', 'silver', 'gainsboro', 'whitesmoke',
  'dimgray', 'dimgrey', 'darkgray', 'darkgrey', 'lightgray', 'lightgrey'
]);

function validBounds(bounds) {
  return bounds && [bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite) &&
    bounds.width > 0 && bounds.height > 0;
}

function center(bounds) {
  return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
}

function waypoints(edge) {
  const points = edge.waypoint || [];
  return points.length > 1 && points.every(({ x, y }) => Number.isFinite(x) && Number.isFinite(y)) ? points : [];
}

function createView(diagram) {
  const shapes = new Map();
  const edges = [];
  for (const item of diagram.plane?.planeElement || []) {
    const node = item.bpmnElement;
    if (node && validBounds(item.bounds)) shapes.set(node, item);
    if (isType(node, 'SequenceFlow')) {
      const points = waypoints(item);
      if (points.length) edges.push({ flow: node, points, labelBounds: item.label?.bounds });
    }
  }
  return { shapes, edges };
}

function reviewViews(model, inspect, withoutGeometry) {
  const observations = [];
  let inspected = false;

  for (const diagram of model.diagrams) {
    const local = inspect(createView(diagram), diagram);
    if (!local) continue;
    inspected = true;
    const slots = observationLimit - observations.length;
    for (const result of local.slice(0, slots)) {
      observations.push({ ...result, diagramId: diagram.id });
    }
    if (observations.length === observationLimit) break;
  }

  return inspected ? observations : [finding(null, withoutGeometry)];
}

function isChromatic(r, g, b, alpha = 1) {
  if (![r, g, b, alpha].every(Number.isFinite)) return false;
  return (Math.max(r, g, b) - Math.min(r, g, b)) * alpha > 12;
}

function hasColor(value) {
  const color = value.trim().toLowerCase();
  if (neutralNames.has(color)) return false;
  if (/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/u.test(color)) {
    const hex = color.slice(1);
    const pairs = hex.length <= 4 ? Array.from(hex, digit => digit + digit) : hex.match(/../gu);
    const [r, g, b, alpha = 255] = pairs.map(pair => Number.parseInt(pair, 16));
    return isChromatic(r, g, b, alpha / 255);
  }

  const rgb = /^rgba?\((.+)\)$/u.exec(color);
  if (rgb) {
    const [r, g, b, alpha = 1] = rgb[1].trim().split(/[\s,/]+/u).map((component, i) =>
      component.endsWith('%') ? Number.parseFloat(component) * (i < 3 ? 2.55 : 0.01) : Number(component)
    );
    return isChromatic(r, g, b, alpha);
  }

  const hsl = /^hsla?\((.+)\)$/u.exec(color);
  if (hsl) {
    const [, sat, light, alpha = '1'] = hsl[1].trim().split(/[\s,/]+/u);
    const chroma = Number.parseFloat(sat) * (1 - Math.abs(2 * Number.parseFloat(light) / 100 - 1));
    const opacity = alpha.endsWith('%') ? Number.parseFloat(alpha) / 100 : Number(alpha);
    return chroma * opacity > 5;
  }

  return /^(?:[a-z]+)?(?:red|blue|green|yellow|orange|purple|violet|pink|brown|gold|coral|azure|cyan|magenta|teal|navy|lime|maroon|aqua|olive|salmon|turquoise|khaki)$/u.test(color);
}

function inspectFillColors(model) {
  return reviewViews(model, ({ shapes }) => {
    if (!shapes.size) return null;
    const results = [];
    for (const [node, shape] of shapes) {
      const extensionFill = Object.entries(shape.$attrs || {}).find(([property, value]) =>
        /^(?:fill|background-color|backgroundColor)$/u.test(property.split(':').at(-1)) &&
        typeof value === 'string'
      )?.[1];
      const fill = shape.get('color:background-color') || shape.get('bioc:fill') || extensionFill;
      if (fill && hasColor(fill)) results.push(finding(node, 'Há preenchimento colorido neste elemento. Confirme se é um destaque temporário de revisão e aplique o padrão neutro para publicação.'));
      if (results.length === observationLimit) break;
    }
    return results;
  }, 'O arquivo não traz as formas do desenho (BPMN DI). Confira visualmente se a versão para publicação usa preenchimentos neutros.');
}

function labelOrientation({ points, labelBounds }) {
  if (!validBounds(labelBounds)) return undefined;
  const label = center(labelBounds);
  const distances = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1];
    const b = points[i];
    const offset = label.y - (a.y + b.y) / 2;
    if (Math.abs(a.y - b.y) <= 3 && Math.abs(a.x - b.x) >= 12 &&
        label.x >= Math.min(a.x, b.x) && label.x <= Math.max(a.x, b.x) &&
        Math.abs(offset) >= 5 && Math.abs(offset) <= labelBounds.height / 2 + 30) distances.push(offset);
  }
  distances.sort((a, b) => Math.abs(a) - Math.abs(b));
  if (!distances.length) return undefined;
  const [closest] = distances;
  const ambiguous = distances.some(offset => Math.sign(offset) !== Math.sign(closest) && Math.abs(offset) - Math.abs(closest) < 8);
  return ambiguous ? undefined : closest < 0 ? 'acima' : 'abaixo';
}

function inspectGatewayLabelSides(model) {
  const decisions = new Set([...model.decisionGateways, ...model.eventBasedBranches]);
  return reviewViews(model, ({ edges }) => {
    const sidesByScope = new Map();
    let hasPosition = false;
    for (const edge of edges) {
      if (!decisions.has(edge.flow.sourceRef) || !labelOf(edge.flow)) continue;
      const side = labelOrientation(edge);
      if (!side) continue;
      hasPosition = true;
      const scope = edge.flow.$parent;
      const group = sidesByScope.get(scope) || new Map();
      if (!group.has(side)) group.set(side, edge.flow);
      sidesByScope.set(scope, group);
    }

    if (!hasPosition) return null;
    const results = [];
    for (const group of sidesByScope.values()) {
      if (group.size < 2) continue;
      for (const [side, flow] of group) {
        results.push(finding(flow, `Esta legenda está ${side} do conector. Há saídas de decisão posicionadas dos dois lados nesta vista. Use o mesmo lado quando o desenho permitir.`));
      }
    }
    return results;
  }, 'O arquivo não informa a posição de legendas sobre trechos horizontais das saídas de decisão. Confira acima ou abaixo no desenho exportado.');
}

function inspectPoolTitlePositions(model) {
  return reviewViews(model, ({ shapes }) => {
    const pools = [...shapes].filter(([node]) => isType(node, 'Participant') && isType(node.processRef, 'Process'));
    if (!pools.length) return null;
    const results = [];
    for (const [pool, shape] of pools) {
      const label = shape.label?.bounds;
      const labelOutsideLeft = validBounds(label) && center(label).x > shape.bounds.x + Math.min(50, shape.bounds.width / 4);
      if (shape.isHorizontal === false || labelOutsideLeft) {
        results.push(finding(pool, 'Confira a posição do nome desta piscina. O exemplo do guia usa a faixa de identificação à esquerda.'));
      }
    }
    return results;
  }, 'O arquivo não informa a posição das formas das piscinas. Confira se o nome do processo está à esquerda no desenho.');
}

function motion(edge, shapes) {
  const source = shapes.get(edge.flow.sourceRef);
  const target = shapes.get(edge.flow.targetRef);
  const a = source ? center(source.bounds) : edge.points[0];
  const b = target ? center(target.bounds) : edge.points.at(-1);
  return { x: b.x - a.x, y: b.y - a.y };
}

function isLeftward({ x, y }) {
  return x < -movementTolerance && Math.abs(x) >= 0.85 * Math.abs(y);
}

function isReturn({ sourceRef, targetRef }, outgoing) {
  const seen = new Set([targetRef]);
  const pending = [targetRef];
  while (pending.length) {
    const current = pending.pop();
    if (current === sourceRef) return true;
    for (const { targetRef: next } of outgoing.get(current) || []) {
      if (!seen.has(next)) {
        seen.add(next);
        pending.push(next);
      }
    }
  }
  return false;
}

function inspectReadingDirection(model) {
  return reviewViews(model, ({ edges, shapes }) => {
    if (!edges.length) return null;
    const results = [];
    let checkedReturns = 0;
    for (const edge of edges) {
      const delta = motion(edge, shapes);
      const left = isLeftward(delta);
      const up = delta.y < -movementTolerance && Math.abs(delta.x) <= movementTolerance;
      if (!left && !up) continue;
      if (++checkedReturns > returnInspectionLimit) {
        results.push(finding(null, 'Há muitos trechos em sentido oposto à leitura principal. Confira o restante do desenho visualmente.'));
        break;
      }
      if (isReturn(edge.flow, model.outgoing)) continue;
      const direction = left ? 'à esquerda' : 'acima';
      results.push(finding(edge.flow, `O próximo elemento fica ${direction} neste trecho. Confira se é uma exceção deliberada ou se o fluxo pode seguir da esquerda para a direita e de cima para baixo.`));
      if (results.length === observationLimit) break;
    }
    return results;
  }, 'O arquivo não traz o traçado dos fluxos de sequência (BPMN DI). Confira a direção de leitura visualmente.');
}

function inspectLeftReturns(model) {
  return reviewViews(model, ({ edges, shapes }) => {
    if (!edges.length) return null;
    const results = [];
    let checkedReturns = 0;
    for (const edge of edges) {
      if (!isLeftward(motion(edge, shapes))) continue;
      if (++checkedReturns > returnInspectionLimit) {
        results.push(finding(null, 'Há muitas setas para a esquerda. Confira no desenho se as restantes representam retrabalho.'));
        break;
      }
      if (isReturn(edge.flow, model.outgoing)) {
        results.push(finding(edge.flow, 'A seta retorna a um ponto anterior à esquerda. Confirme se esse retorno representa retrabalho e fica claro para quem lê o diagrama.'));
      }
      if (results.length === observationLimit) break;
    }
    return results;
  }, 'O arquivo não traz o traçado dos fluxos de sequência (BPMN DI). Observe se as setas que retornam à esquerda correspondem a retrabalho.');
}

function segments(points) {
  const result = [];
  for (let i = 1; i < points.length; i++) {
    const dx = points[i].x - points[i - 1].x;
    const dy = points[i].y - points[i - 1].y;
    const length = Math.hypot(dx, dy);
    if (length < 7) continue;
    const axis = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
    result.push({ axis, direction: Math.sign(axis === 'x' ? dx : dy), length });
  }
  return result;
}

function inspectZigzags(model) {
  return reviewViews(model, ({ edges }) => {
    if (!edges.length) return null;
    const results = [];
    for (const edge of edges) {
      const path = segments(edge.points);
      if (path.length < 3) continue;

      const previousDirection = new Map();
      let reversals = 0;
      let turns = 0;
      let preceding;
      for (const { axis, direction, length } of path) {
        if (preceding && preceding !== axis) turns++;
        if (length >= 15 && previousDirection.has(axis) && previousDirection.get(axis) !== direction) reversals++;
        if (length >= 15) previousDirection.set(axis, direction);
        preceding = axis;
      }
      if (reversals || turns > 3) {
        results.push(finding(edge.flow, 'O conector alterna direções ou contorna elementos. Confira se há espaço para um traçado mais direto.'));
      }
      if (results.length === observationLimit) break;
    }
    return results;
  }, 'O arquivo não traz o traçado dos fluxos de sequência (BPMN DI). Confira visualmente se há zigue-zagues desnecessários.');
}

function inspectHappyPath(model) {
  const defaults = new Set(model.nodesWithDefaultFlow.map(node => node.default));
  if (!defaults.size && model.flowElements.some(node => (model.outgoing.get(node)?.length || 0) > 1)) {
    return [finding(null, 'Identifique o caminho esperado com quem executa o processo. Confira se o desenho o apresenta em linha reta quando possível.')];
  }

  return reviewViews(model, ({ edges }) => {
    const candidates = defaults.size ? edges.filter(edge => defaults.has(edge.flow)) : edges;
    if (!candidates.length) return null;
    const results = [];
    for (const edge of candidates) {
      const path = segments(edge.points);
      const transverse = new Set(path.filter(({ length }) => length > 16).map(({ axis }) => axis));
      if (transverse.size > 1) {
        const description = defaults.size ? 'Este fluxo padrão tem uma mudança de eixo' : 'Este trecho do fluxo linear tem uma mudança de eixo';
        results.push(finding(edge.flow, `${description}. Confirme se o caminho esperado pode ficar reto e alinhado.`));
      }
      if (results.length === observationLimit) break;
    }
    return results;
  }, 'O arquivo não traz o traçado do caminho esperado (BPMN DI). Confira o alinhamento visualmente.');
}

function laneMembership(shapes) {
  const memberships = new Map();
  for (const node of shapes.keys()) {
    if (!isType(node, 'Lane')) continue;
    for (const flowNode of node.flowNodeRef || []) {
      let lanes = memberships.get(flowNode);
      if (!lanes) {
        lanes = new Set();
        memberships.set(flowNode, lanes);
      }
      lanes.add(node);
    }
  }
  return memberships;
}

function placementCandidates(model, edges, shapes) {
  const memberships = laneMembership(shapes);
  const candidates = [];
  for (const { flow } of edges) {
    const { sourceRef: source, targetRef: target } = flow;
    if (isType(source, 'Gateway') || isType(target, 'Gateway') ||
        isType(source, 'BoundaryEvent') || isType(target, 'BoundaryEvent') ||
        model.outgoing.get(source)?.length !== 1 || model.incoming.get(target)?.length !== 1) continue;
    const start = shapes.get(source)?.bounds;
    const end = shapes.get(target)?.bounds;
    if (!start || !end) continue;
    const originLanes = memberships.get(source);
    const destinationLanes = memberships.get(target);
    if (originLanes?.size !== destinationLanes?.size ||
        (originLanes && [...originLanes].some(lane => !destinationLanes.has(lane)))) continue;

    const startCenter = center(start);
    const endCenter = center(end);
    const dx = endCenter.x - startCenter.x;
    const dy = endCenter.y - startCenter.y;
    const horizontal = Math.abs(dx) >= Math.abs(dy);
    const primary = Math.abs(horizontal ? dx : dy);
    const offset = Math.abs(horizontal ? dy : dx);
    const margin = horizontal ? (start.width + end.width) / 2 : (start.height + end.height) / 2;
    if (primary <= margin || offset > primary / 2) continue;
    candidates.push({ flow, horizontal, offset, gap: primary - margin });
  }
  return candidates;
}

function inspectPlacement(model) {
  return reviewViews(model, ({ edges, shapes }) => {
    if (!edges.length || !shapes.size) return null;
    const candidates = placementCandidates(model, edges, shapes);
    const preceding = new Map(candidates.map(edge => [edge.flow.targetRef, edge]));
    const results = [];
    for (const entry of candidates) {
      if (entry.offset >= 14) {
        results.push(finding(entry.flow, 'As formas nas extremidades deste trecho estão desalinhadas. Confira o eixo dos elementos consecutivos na mesma raia.'));
      } else {
        const before = preceding.get(entry.flow.sourceRef);
        if (before && before.offset < 14 && before.horizontal === entry.horizontal &&
            Math.abs(before.gap - entry.gap) >= 36 && Math.max(before.gap, entry.gap) >= 2.4 * Math.min(before.gap, entry.gap)) {
          results.push(finding(before.gap > entry.gap ? before.flow : entry.flow, 'O espaçamento entre elementos consecutivos varia bastante neste trecho. Confira a consistência visual quando houver espaço disponível.'));
        }
      }
      if (results.length === observationLimit) break;
    }
    return results;
  }, 'O arquivo não traz as formas e os fluxos do desenho (BPMN DI). Confira alinhamento e espaçamento visualmente.');
}

function inspectGuideCrossings(model) {
  return reviewViews(model, ({ edges }, diagram) => edges.length > 1 ? inspectCrossings({ diagrams: [diagram] }) : null,
    'O arquivo não traz o traçado de dois ou mais fluxos de sequência na mesma vista. Confira visualmente se ocorrem cruzamentos desnecessários.');
}

const hasSequenceFlow = model => model.sequenceFlows.length > 0;

export const guideLayoutUpdates = {
  'direcao-leitura': {
    type: 'assisted', reviewWhenClean: true, additionalReferences: [guide('2.4.1')],
    description: 'Confira a leitura da esquerda para a direita e de cima para baixo. Justifique os desvios nos trechos que exigirem outra disposição.',
    applies: hasSequenceFlow, inspect: inspectReadingDirection
  },
  'cruzamento-fluxos': {
    additionalReferences: [guide('2.4.2')], inspect: inspectGuideCrossings
  },
  ziguezague: {
    title: 'Traçado direto dos conectores',
    type: 'assisted', reviewWhenClean: true, additionalReferences: [guide('2.4.2')],
    description: 'Evite zigue-zagues em fluxos de sequência. Teste outra disposição das raias ou piscinas quando puder simplificar o traçado.',
    applies: hasSequenceFlow, inspect: inspectZigzags
  }
};

export const guideLayoutChecks = [
  {
    id: 'cores-preenchimento', title: 'Preenchimentos neutros', section: visual,
    type: 'assisted', reference: guide('2.1.3'),
    description: 'Use preenchimentos neutros. Reserve as cores para destaques de revisão.',
    applies: model => model.flowElements.length > 0, inspect: inspectFillColors
  },
  {
    id: 'posicao-legendas-gateways', title: 'Posição das legendas nas saídas dos gateways', section: visual,
    type: 'assisted', reviewWhenClean: true, reference: guide('2.3.2'),
    description: 'Mantenha as legendas das saídas de decisão na mesma posição em relação aos conectores, acima ou abaixo, ao longo de cada vista do processo.',
    applies: model => model.decisionGateways.length > 0 || model.eventBasedBranches.length > 0, inspect: inspectGatewayLabelSides
  },
  {
    id: 'caminho-feliz-alinhado', title: 'Caminho esperado em linha reta', section: visual,
    type: 'assisted', reviewWhenClean: true, reference: guide('2.4.1'),
    description: 'Indique o caminho esperado e mantenha-o em linha reta sempre que a disposição do processo permitir.',
    applies: hasSequenceFlow, inspect: inspectHappyPath
  },
  {
    id: 'alinhamento-espacamento', title: 'Alinhamento e espaçamento dos elementos', section: visual,
    type: 'assisted', reviewWhenClean: true, reference: guide('2.4.2'),
    description: 'Alinhe atividades e eventos ao longo de trechos contínuos e mantenha um espaçamento visualmente uniforme.',
    applies: hasSequenceFlow, inspect: inspectPlacement
  },
  {
    id: 'retorno-retrabalho', title: 'Setas para a esquerda em retornos', section: visual,
    type: 'assisted', reference: guide('2.4.4'),
    description: 'Use as setas que retornam para a esquerda para representar retrabalho e confira a legibilidade do retorno.',
    applies: hasSequenceFlow, inspect: inspectLeftReturns
  },
  {
    id: 'posicao-titulo-piscina', title: 'Nome à esquerda da piscina', section: visual,
    type: 'assisted', reference: guide('3.1'),
    description: 'Posicione o nome do processo ou subprocesso à esquerda da piscina modelada.',
    applies: model => model.modeledPools.some(({ pool }) => pool), inspect: inspectPoolTitlePositions
  }
];
