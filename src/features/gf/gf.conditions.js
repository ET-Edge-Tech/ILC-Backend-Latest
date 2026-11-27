// Gravity Forms conditional logic ("show this field only if ..."), read from the form itself,
// so staff editing the form in WordPress never breaks it.

const asList = (v) => (Array.isArray(v) ? v : v === undefined || v === null || v === '' ? [] : [v]);

function ruleMatches(rule, values) {
  const answers = asList(values[String(rule.fieldId)]).map(String);
  const target = String(rule.value ?? '');
  switch (rule.operator) {
    case 'is':
      return answers.includes(target);
    case 'isnot':
      return !answers.includes(target);
    case 'contains':
      return answers.some((a) => a.includes(target));
    case 'starts_with':
      return answers.some((a) => a.startsWith(target));
    case 'ends_with':
      return answers.some((a) => a.endsWith(target));
    case '>':
      return answers.some((a) => Number(a) > Number(target));
    case '<':
      return answers.some((a) => Number(a) < Number(target));
    default:
      return false;
  }
}

// True when the field should be shown (and therefore counted and validated).
export function isApplicable(field, values) {
  const logic = field.conditionalLogic;
  if (!logic || !Array.isArray(logic.rules) || logic.rules.length === 0) return true;
  const results = logic.rules.map((r) => ruleMatches(r, values));
  const met = logic.logicType === 'any' ? results.some(Boolean) : results.every(Boolean);
  return logic.actionType === 'hide' ? !met : met;
}
