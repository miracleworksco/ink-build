import { msg } from "gt-react";
import { INK_UI_FEATURES } from "~/ink/features";

export const DEFAULT_COMPOSER_PLACEHOLDER = INK_UI_FEATURES.codeWorkflow
  ? msg("Ask anything. @ files, $ skills, / commands")
  : msg("Ask anything...");
