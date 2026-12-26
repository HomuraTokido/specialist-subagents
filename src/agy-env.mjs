// Use only the environment explicitly inherited by this process.
// The health check never launches a model or performs a paid request.
export function agyEnv(_bin, { env = process.env } = {}) {
  return env;
}

export function geminiKeyAvailable() {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}
