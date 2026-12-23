/** What the publish dialog calls the codes and licenses it is given. */
import { msg } from "gt-react";

import { DEFAULT_LICENSE } from "./inkPublish.logic";

export const ALL_RIGHTS_RESERVED = "All rights reserved";
export const LICENSES = [
  {
    id: DEFAULT_LICENSE,
    about: msg("Open hardware. Anyone may use, change and sell it if they keep your notices."),
  },
  {
    id: "CERN-OHL-S-2.0",
    about: msg("Open hardware. Anyone may use it, and must share their changes the same way."),
  },
  { id: "CC-BY-4.0", about: msg("Anyone may use and change it with credit to you.") },
  { id: "MIT", about: msg("A short, permissive license written for software.") },
  { id: "CC0-1.0", about: msg("You give up your rights. Anyone may do anything with it.") },
  {
    id: ALL_RIGHTS_RESERVED,
    about: msg("People can look at it, but have no permission to use it."),
  },
];

export const LEFT_OUT: Readonly<Record<string, string>> = {
  ignored: msg("Ignored by Git"),
  hidden: msg("Hidden files stay on this computer"),
  agent: msg("Instructions for agents"),
  kind: msg("Not a kind of file designs are made of"),
  link: msg("Links outside the published files"),
  repository: msg("Another Git repository"),
  "not-text": msg("Not a text file"),
  "too-large": msg("Too large"),
  "same-name": msg("Differs from another file only by case"),
  name: msg("A name some computers can’t use"),
};

/** What Ink Cloud's secret check (ink/platform/app/src/secrets.ts) calls each kind. */
export const SECRET_KINDS: Readonly<Record<string, string>> = {
  "private-key": msg("Private key"),
  "aws-key": msg("AWS key"),
  "github-token": msg("GitHub token"),
  "anthropic-key": msg("Anthropic key"),
  "openai-key": msg("OpenAI key"),
  "slack-token": msg("Slack token"),
  "stripe-live-key": msg("Stripe live key"),
  "google-api-key": msg("Google API key"),
  "google-service-account": msg("Google service account"),
  "npm-token": msg("npm token"),
  "ink-api-key": msg("Ink API key"),
  "url-password": msg("Password in a web address"),
  "env-file": msg("Environment file value"),
};
