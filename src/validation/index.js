import Linter from 'bpmnlint/lib/linter';
import { definitions, publicMetadata } from './checklist.js';
import { labelOf, readModel } from './model.js';

const pluginName = 'bpmnlint-plugin-eproc';
const ruleName = id => `eproc/${id}`;

export const checklist = definitions.map(publicMetadata);

function applies(check, model) {
  return check.applies ? check.applies(model) : true;
}

async function runRules(model) {
  const rules = new Map(definitions
    .filter(check => check.type !== 'manual' && applies(check, model))
    .map(check => [check.id, check]));

  const linter = new Linter({
    config: {
      rules: Object.fromEntries([...rules.keys()].map(id => [ruleName(id), 'warn']))
    },
    resolver: {
      resolveRule(packageName, id) {
        const rule = rules.get(id);
        if (packageName !== pluginName || !rule) {
          return undefined;
        }

        return () => ({
          check(node, reporter) {
            if (node === model.rootElement) {
              for (const { elementId, message, label, severity, diagramId } of rule.inspect(model)) {
                reporter.report(elementId, message, { label, severity, diagramId });
              }
            }
          }
        });
      }
    }
  });

  return linter.lint(model.rootElement);
}

export async function validateBpmn(xml) {
  const model = await readModel(xml);
  const reports = await runRules(model);
  const warnings = [...model.warnings];

  const checks = definitions.map(check => {
    const metadata = publicMetadata(check);

    if (!applies(check, model)) {
      return { ...metadata, status: 'na', findings: [] };
    }

    if (check.type === 'manual') {
      return { ...metadata, status: 'review', findings: check.inspect?.(model) || [] };
    }

    const ruleReports = reports[ruleName(check.id)] || [];
    if (ruleReports.some(report => report.category === 'rule-error')) {
      warnings.push(`A análise automática de “${check.title}” não foi concluída. Confira o critério manualmente.`);
      return { ...metadata, status: 'review', findings: [] };
    }

    const findings = ruleReports.map(({ id, message, label, severity, diagramId }) => ({
      elementId: id,
      label,
      message,
      severity,
      ...(diagramId ? { diagramId } : {})
    }));

    let status = 'pass';
    if (findings.some(finding => finding.severity === 'fail')) {
      status = 'fail';
    } else if (findings.length || check.reviewWhenClean) {
      status = 'review';
    }

    return { ...metadata, status, findings };
  });

  return {
    checks,
    warnings,
    diagramCount: model.diagrams.length,
    processCount: model.processes.length,
    processNames: [...new Set(model.modeledPools.map(({ pool, process }) => labelOf(pool) || labelOf(process)).filter(Boolean))],
    elementCount: model.flowElements.length
  };
}
