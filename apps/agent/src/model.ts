// Model selection: DeepSeek V4.1 Flash hosted by Mistral (La Plateforme) via @ai-sdk/mistral, reasoning effort none by default (as good as low in the eval, about twice as fast).
// Never OpenAI or Anthropic. Without MISTRAL_API_KEY the scripted mock model runs (dev and tests).
import { createMistral } from '@ai-sdk/mistral'
import type { LanguageModelV4 } from '@ai-sdk/provider'
import type { AgentConfig } from './config.ts'
import { devScript } from './dev-script.ts'
import { scriptedModel } from './scripted-model.ts'

export function createModel(config: AgentConfig): LanguageModelV4 {
  if (!config.mistralApiKey) return scriptedModel(devScript, 'dev-mock')
  return createMistral({ apiKey: config.mistralApiKey, baseURL: config.mistralBaseUrl })(config.model) as LanguageModelV4
}

/**
 * Provider options of every call: Mistral's `reasoningEffort`. DeepSeek V4.1 Flash accepts none | low | high; Mistral 5
 * rejects `none` (400), so its lowest level is used.
 */
export function providerOptions(config: AgentConfig): { mistral: { reasoningEffort: string } } | undefined {
  if (!config.mistralApiKey) return undefined
  const reasoningEffort = config.reasoningEffort === 'none' && config.model.startsWith('mistral-5') ? 'low' : config.reasoningEffort
  return { mistral: { reasoningEffort } }
}

export const usesMockModel = (config: AgentConfig) => !config.mistralApiKey
