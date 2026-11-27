import { finding, isType } from './model.js';

const segmentLimit = 750;
const findingLimit = 20;

function sequenceSegments(diagram) {
  const segments = [];

  for (const edge of diagram.plane?.planeElement || []) {
    if (!isType(edge.bpmnElement, 'SequenceFlow')) {
      continue;
    }

    const points = edge.waypoint || [];
    for (let index = 1; index < points.length; index += 1) {
      const a = points[index - 1];
      const b = points[index];
      if (a.x !== b.x || a.y !== b.y) {
        segments.push({ flow: edge.bpmnElement, a, b });
      }
    }
  }

  return segments;
}

function side(a, b, point) {
  return Math.sign((b.x - a.x) * (point.y - a.y) - (b.y - a.y) * (point.x - a.x));
}

function crosses(left, right) {
  // Ignore shared route vertices and overlapping segments. Both need visual confirmation.
  return side(left.a, left.b, right.a) * side(left.a, left.b, right.b) === -1 &&
    side(right.a, right.b, left.a) * side(right.a, right.b, left.b) === -1;
}

export function inspectCrossings(model) {
  const findings = [];

  for (const diagram of model.diagrams) {
    const segments = sequenceSegments(diagram);

    if (segments.length > segmentLimit) {
      findings.push(finding(null, 'Encontramos muitas conexões para sugerir cruzamentos. Revise esse desenho visualmente.'));
      continue;
    }

    const pairedFlows = new Set();

    for (let index = 0; index < segments.length; index += 1) {
      const left = segments[index];
      for (let other = index + 1; other < segments.length; other += 1) {
        const right = segments[other];
        if (left.flow === right.flow || !left.flow.id || !right.flow.id || !crosses(left, right)) {
          continue;
        }

        const pair = [left.flow.id, right.flow.id].sort().join(' ');
        if (!pairedFlows.has(pair)) {
          pairedFlows.add(pair);
          const related = right.flow.name?.trim() || right.flow.id;
          findings.push(finding(left.flow, `Possível cruzamento com o fluxo “${related}”.`));
        }

        if (findings.length >= findingLimit) {
          findings.push(finding(null, 'Há outras conexões no arquivo. Confira também os trechos sem indicação.'));
          return findings;
        }
      }
    }
  }

  return findings;
}
