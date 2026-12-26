// Read per invocation so an embedding host may supply an explicit policy.
// Existing installations keep batch-only refinement and normal project context.
const defaults = { refineByAge: false, compactContext: false };

function enabled(name, fallback) {
  const value = process.env[name]?.trim().toLowerCase();
  return value ? value === '1' || value === 'true' : fallback;
}

export const timeRefineEnabled = () =>
  enabled('SPECIALIST_SUBAGENTS_REFINE_BY_AGE', defaults.refineByAge);
export const compactContextEnabled = () =>
  enabled('SPECIALIST_SUBAGENTS_COMPACT_CONTEXT', defaults.compactContext);
