import { AiProviderInterface } from "../../domain/contracts.mjs";
import { GroqProviderAdapter } from "./groq-provider.mjs";
import { GeminiProviderAdapter } from "./gemini-provider.mjs";

/**
 * Open/Closed Provider Registry.
 * New AI providers can be registered without modifying conversational logic.
 */
class ProviderRegistry {
  constructor() {
    /** @type {Map<string, AiProviderInterface>} */
    this.adapters = new Map();
    this.register(new GroqProviderAdapter());
    this.register(new GeminiProviderAdapter());
  }

  register(adapter) {
    if (!(adapter instanceof AiProviderInterface)) {
      throw new Error("Provider adapter must extend AiProviderInterface.");
    }
    this.adapters.set(adapter.code.toLowerCase(), adapter);
  }

  get(code) {
    const key = String(code ?? "").trim().toLowerCase();
    return this.adapters.get(key) ?? null;
  }

  has(code) {
    return this.adapters.has(String(code ?? "").trim().toLowerCase());
  }

  listCodes() {
    return Array.from(this.adapters.keys());
  }
}

export const providerRegistry = new ProviderRegistry();
