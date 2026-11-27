import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prioritizeReview, reviewPlanAvailability } from './review-plan.js';

const suggestions = [
  { checkId: 'legendas-eventos', elementId: 'EventoPrivado', title: 'Rótulo confidencial do evento' },
  { checkId: 'fluxo-padrao', elementId: 'DecisaoPrivada', title: 'Rótulo confidencial da decisão' }
];

const checks = [
  { id: 'legendas-eventos', status: 'fail', findings: [{ message: 'Texto confidencial do BPMN' }] },
  { id: 'fluxo-padrao', status: 'fail', findings: [{ message: 'Outro texto confidencial', severity: 'fail' }] }
];

test('prioriza o roteiro pela IA local sem incluir nomes, IDs do diagrama ou texto do arquivo', async () => {
  let destroyed = false;
  const model = {
    async availability() { return 'available'; },
    async create(options) {
      assert.deepEqual(options.expectedOutputs[0].languages, ['en']);
      return {
        async prompt(prompt) {
          assert.match(prompt, /configure the default flow/);
          assert.doesNotMatch(prompt, /confidencial|Privado|Privada/);
          return '```json\n[2, 1]\n```';
        },
        destroy() { destroyed = true; }
      };
    }
  };

  assert.equal(await reviewPlanAvailability(model), 'available');
  assert.deepEqual(await prioritizeReview(suggestions, checks, { model }), [suggestions[1], suggestions[0]]);
  assert.equal(destroyed, true);
});

test('mantém o roteiro local quando o modelo não está disponível ou devolve uma ordem inválida', async () => {
  assert.equal(await reviewPlanAvailability(null), 'unavailable');
  let destroyed = false;
  const model = {
    async create() {
      return {
        async prompt() { return '[2, 2]'; },
        destroy() { destroyed = true; }
      };
    }
  };

  await assert.rejects(prioritizeReview(suggestions, checks, { model }), /ordem incompleta/);
  assert.equal(destroyed, true);
  assert.equal(suggestions[0].checkId, 'legendas-eventos');
});
