const config = require('../config');

const isOpenAICompatible = () => Boolean(config.llmBaseUrl);

function llmHeaders() {
  const headers = { 'Content-Type': 'application/json' };
  if (config.llmApiKey) headers['Salad-Api-Key'] = config.llmApiKey;
  return headers;
}

async function configuredModelAvailable() {
  if (isOpenAICompatible()) {
    const res = await fetch(`${config.llmBaseUrl}/models`, {
      headers: llmHeaders(),
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return false;
    const data = await res.json();
    return (data.data || []).some((m) => m.id === config.llmModel);
  }

  const res = await fetch(`${config.ollamaUrl}/api/tags`, {
    signal: AbortSignal.timeout(10000),
  });
  if (!res.ok) return false;
  const data = await res.json();
  return (data.models || []).some((m) => m.name === config.ollamaModel || m.name.startsWith(config.ollamaModel + ':'));
}

/**
 * Check if the configured model exists in Ollama.
 * Polls /api/tags until found or timeout.
 */
async function waitForModel(timeoutMs = 300000) {
  const start = Date.now();
  const modelName = config.llmModel;

  while (Date.now() - start < timeoutMs) {
    try {
      if (await configuredModelAvailable()) {
        console.log(`Configured LLM model "${modelName}" is available.`);
        return true;
      }
    } catch {
      // Provider not ready yet
    }
    console.log(`Waiting for configured LLM model "${modelName}"...`);
    await new Promise((r) => setTimeout(r, 5000));
  }

  console.error(`Timeout waiting for configured LLM model "${modelName}" after ${timeoutMs}ms`);
  return false;
}

/**
 * Quick liveness check (does not wait for the model).
 */
async function isAvailable() {
  try {
    return await configuredModelAvailable();
  } catch {
    return false;
  }
}

/**
 * Generate a text completion using Ollama.
 * Returns the response text or null on failure.
 *
 * `keep_alive: "30m"` keeps the model loaded across a long CPU batch.
 * `num_predict: 220` is enough for 2-3 sentences and is much faster than 512 on CPU.
 */
async function generate(prompt, { timeout = 120000, system } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);

  try {
    if (isOpenAICompatible()) {
      const messages = [];
      if (system) messages.push({ role: 'system', content: system });
      messages.push({ role: 'user', content: prompt });

      const res = await fetch(`${config.llmBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: llmHeaders(),
        body: JSON.stringify({
          model: config.llmModel,
          messages,
          stream: false,
          max_tokens: 220,
          temperature: 0.2,
          chat_template_kwargs: { enable_thinking: false },
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        console.error(`Configured LLM generate returned ${res.status}`);
        return null;
      }

      const data = await res.json();
      return data.choices?.[0]?.message?.content || null;
    }

    const body = {
      model: config.ollamaModel,
      prompt,
      stream: false,
      keep_alive: '30m',
      options: {
        num_predict: 220,
        temperature: 0.2,
        num_ctx: 2048,
      },
    };
    if (system) body.system = system;

    const res = await fetch(`${config.ollamaUrl}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    if (!res.ok) {
      console.error(`Ollama generate returned ${res.status}`);
      return null;
    }

    const data = await res.json();
    return data.response || null;
  } catch (err) {
    console.error('Ollama generate error:', err.message);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { waitForModel, isAvailable, generate };
