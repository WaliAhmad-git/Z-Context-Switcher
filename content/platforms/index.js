/**
 * Z Context Switcher — Platform Registry
 * Maps platform IDs to their config objects.
 *
 * Import this wherever you need to look up a platform config by ID.
 */

import { claudeConfig }      from './claude.js';
import { chatgptConfig }     from './chatgpt.js';
import { geminiConfig }      from './gemini.js';
import { perplexityConfig }  from './perplexity.js';

/** @type {Record<string, import('./types.js').PlatformConfig>} */
export const PLATFORM_CONFIGS = {
  claude:     claudeConfig,
  chatgpt:    chatgptConfig,
  gemini:     geminiConfig,
  perplexity: perplexityConfig,
};

/**
 * Get the config for a given platform ID.
 * Returns null if the platform is unsupported.
 *
 * @param {string} platformId
 * @returns {import('./types.js').PlatformConfig|null}
 */
export function getPlatformConfig(platformId) {
  return PLATFORM_CONFIGS[platformId] ?? null;
}
