import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import type { Model, Api } from "@earendil-works/pi-ai";
import type { WorkspaceModel } from "./settings.ts";

const bridge = "http://127.0.0.1:9020";

// The built-in metadata knows which models have compulsory thinking. Never
// install a built-in provider (it could discover credentials or a public URL).
function descriptor(choice: WorkspaceModel): Model<Api> {
  const { provider, id, name, context, output } = choice;
  const common = {
    provider,
    id,
    name,
    contextWindow: context,
    maxTokens: output,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  if (provider === "ink-private") {
    return {
      ...common,
      baseUrl: bridge + "/v1",
      api: "openai-completions",
      input: ["text"],
      reasoning: false,
      compat: { supportsDeveloperRole: false, supportsStore: false, maxTokensField: "max_tokens" },
    };
  }
  const claude = provider === "ink-anthropic";
  const source = (claude ? anthropicProvider() : openaiProvider())
    .getModels()
    .find((m) => m.id === id);
  return {
    ...source,
    ...common,
    api: claude ? "anthropic-messages" : "openai-responses",
    baseUrl: claude ? bridge : bridge + "/v1",
    input: ["text", "image"],
    reasoning: source?.reasoning ?? false,
    compat: {
      ...source?.compat,
      supportsMidConvoEffort: false,
      supportsMidConvoToolChanges: false,
      supportsAdditionalTools: false,
      // Fable normally requests a second model on refusal. Only the selected
      // model is authorized and priced by the operator.
      allowedFallbackModels: [],
    },
  };
}

// Keep the operator's narrow gateway contract. Responses requires explicit
// message types for inline input. It has no provider-side conversation state.
function inlineInput(payload: unknown) {
  if (
    !payload ||
    typeof payload !== "object" ||
    !("input" in payload) ||
    !Array.isArray(payload.input)
  )
    return payload;
  return {
    ...payload,
    input: payload.input.map((item) =>
      item.role && !item.type ? { ...item, type: "message" } : item,
    ),
  };
}

export function workspaceModels(choice: WorkspaceModel) {
  // Pi reports and skips failing hooks. Require a positive admission from
  // the durable hook on this exact request before the SDK can send it.
  const authorized = new WeakSet<object>();
  const models = createModels();
  const model = descriptor(choice);
  const api =
    model.api === "anthropic-messages"
      ? anthropicMessagesApi({ claudeCodeToolNames: false })
      : model.api === "openai-responses"
        ? openAIResponsesApi()
        : openAICompletionsApi();
  const provider = createProvider({
    id: choice.provider,
    baseUrl: model.baseUrl,
    auth: {
      apiKey: {
        name: "Workspace socket",
        async resolve() {
          return { auth: { apiKey: "workspace" } };
        },
      },
    },
    models: [model],
    api,
  });
  models.setProvider({
    ...provider,
    streamSimple(m, messages, options) {
      return provider.streamSimple(m, messages, {
        ...options,
        maxRetries: 0,
        maxTokens: choice.output,
        async onPayload(raw) {
          const payload = await options?.onPayload?.(raw, m);
          if (!payload || typeof payload !== "object" || !authorized.delete(payload))
            throw new Error("This model call has no fresh admission.");
          return model.api === "openai-responses" ? inlineInput(payload) : payload;
        },
      });
    },
  });
  return { models, reasoning: model.reasoning, authorized };
}
