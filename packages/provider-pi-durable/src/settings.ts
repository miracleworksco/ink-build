import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as Schema from "effect/Schema";

export const driverKind = ProviderDriverKind.make("piDurable");

/** Safe, actionable reasons to refuse a turn before admitting anything. */
export class ConversationUnavailable extends Schema.TaggedError<ConversationUnavailable>()(
  "ConversationUnavailable",
  { message: Schema.String },
) {}
export const isConversationUnavailable = Schema.is(ConversationUnavailable);

// The operator owns both the model list and the socket. No URL, credential,
// executable, arbitrary provider options or model discovery in client settings.
const WorkspaceModel = Schema.Struct({
  provider: Schema.Literals(["ink-private", "ink-anthropic", "ink-openai"]),
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  context: Schema.Int.check(Schema.isGreaterThan(0)),
  output: Schema.Int.check(Schema.isGreaterThan(0)),
});
export type WorkspaceModel = typeof WorkspaceModel.Type;
export const PiDurableSettings = Schema.Struct({
  enabled: Schema.Boolean,
  models: Schema.Array(WorkspaceModel),
});
export type PiDurableSettings = typeof PiDurableSettings.Type;

export function slug(model: WorkspaceModel) {
  return model.provider + "/" + model.id;
}
