import { preserveDiagnostic } from "../telemetry-context.js";
import { ApiClientError } from "../api/errors.js";
import { apiKeyEnvironmentVariable } from "../auth/credentials.js";
import { AuthCommandError } from "../auth/errors.js";
import { createSession } from "./api.js";
import { readPromptFile, readSessionAttachments } from "./attachments.js";
import { ConfigError, readConfig } from "../config.js";
import { listAgentProfiles, validateSelection } from "../agent-profile.js";
import { SessionCommandError } from "./errors.js";
import {
  resolveCreateSessionInputs,
  type CreationEnvironment,
} from "./inputs.js";
import { printHumanCreatedSession, printJsonCreatedSession } from "./output.js";
import {
  resolveAuthenticatedSessionApiRuntime,
  type SessionRuntime,
} from "./runtime.js";

export interface CreateSessionRuntime extends SessionRuntime {
  env?: SessionRuntime["env"] & CreationEnvironment;
  readGitOrigin(): Promise<string | null>;
  createIdempotencyKey(): string;
}

export interface CreateSessionCommandOptions {
  prompt?: string;
  promptFile?: string;
  attach?: readonly string[];
  repo?: string;
  profile?: string;
  model?: string;
  reasoningEffort?: string;
  noDefaults?: boolean;
  baseBranch?: string;
  title?: string;
  issueId?: string;
  json?: boolean;
}

export async function create(
  runtime: CreateSessionRuntime,
  options: CreateSessionCommandOptions,
): Promise<void> {
  try {
    const config =
      options.noDefaults === true ? undefined : await readConfig(runtime.env);
    const inputs = await resolveCreateSessionInputs({
      prompt: await readPromptOption(options),
      repo: options.repo,
      profile: options.profile,
      model: options.model,
      reasoningEffort: options.reasoningEffort,
      config: config?.session,
      noDefaults: options.noDefaults,
      baseBranch: options.baseBranch,
      title: options.title,
      env: runtime.env,
      readGitOrigin: () => runtime.readGitOrigin(),
    });
    const attachments = await readSessionAttachments(options.attach ?? []);
    const apiRuntime = await resolveAuthenticatedSessionApiRuntime(runtime);
    if (
      inputs.agentProfile?.source === "configuration" ||
      inputs.model?.source === "configuration" ||
      inputs.reasoningEffort?.source === "configuration"
    ) {
      try {
        validateSelection(await listAgentProfiles(apiRuntime), {
          profile: inputs.agentProfile?.value,
          model: inputs.model?.value,
          reasoningEffort: inputs.reasoningEffort?.value,
        });
      } catch (error) {
        if (error instanceof ApiClientError) {
          throw error;
        }
        const message =
          error instanceof Error
            ? error.message
            : "configured session selection is invalid.";
        throw new SessionCommandError(
          `${message} It came from machine-local configuration; use an explicit flag or \`toughcrowd config unset\` to change it.`,
        );
      }
    }
    const idempotencyKey = readIdempotencyKey(runtime.createIdempotencyKey());
    const result = await createSession({
      ...apiRuntime,
      idempotencyKey,
      prompt: inputs.prompt,
      repository: inputs.repository.value,
      agentProfile: inputs.agentProfile?.value,
      model: inputs.model?.value,
      reasoningEffort: inputs.reasoningEffort?.value,
      baseBranch: inputs.baseBranch,
      title: inputs.title,
      issueId: options.issueId,
      attachments,
    });

    if (options.json === true) {
      printJsonCreatedSession(runtime.stdout, result);
    } else {
      printHumanCreatedSession(runtime.stdout, result.session);
    }
  } catch (error) {
    throw formatCreateFailure(error);
  }
}

async function readPromptOption(
  options: Pick<CreateSessionCommandOptions, "prompt" | "promptFile">,
): Promise<string> {
  if (options.prompt != null && options.promptFile != null) {
    throw new SessionCommandError(
      "Use either <prompt> or --prompt-file, not both.",
      2,
    );
  }
  if (options.promptFile != null) {
    return readPromptFile(options.promptFile);
  }
  if (options.prompt == null) {
    throw new SessionCommandError(
      "Prompt is required. Pass <prompt> or use --prompt-file <path>.",
      2,
    );
  }
  return options.prompt;
}

function readIdempotencyKey(value: string): string {
  const key = value.trim();
  if (key.length === 0 || key.length > 200) {
    throw new SessionCommandError(
      "Could not create session: failed to generate an idempotency key.",
    );
  }
  return key;
}

function formatCreateFailure(error: unknown): Error {
  return preserveDiagnostic(error, formatCreateFailureDiagnostic(error));
}

function formatCreateFailureDiagnostic(error: unknown): Error {
  if (
    error instanceof SessionCommandError ||
    error instanceof AuthCommandError ||
    error instanceof ConfigError
  ) {
    return error;
  }

  if (error instanceof ApiClientError) {
    if (error.kind === "canceled") {
      return new SessionCommandError("Session creation canceled.", 130);
    }
    if (error.kind === "timeout") {
      return new SessionCommandError(
        "Could not create session: the API request timed out.",
      );
    }
    if (error.kind === "network") {
      return new SessionCommandError(
        "Could not create session: could not reach the Tough Crowd API.",
      );
    }
    if (
      error.kind === "api" &&
      (error.status === 401 || error.code === "authentication-required")
    ) {
      return new SessionCommandError(
        `Authentication failed: ${error.message} Run \`toughcrowd auth login\` or set ${apiKeyEnvironmentVariable}.`,
      );
    }
    if (
      error.kind === "api" &&
      (error.status === 404 || error.code === "not-found")
    ) {
      return new SessionCommandError(
        "Could not create session: repository is not available. Check --repo and your GitHub connection.",
      );
    }
    if (error.status != null && error.status >= 500) {
      return new SessionCommandError(
        "Could not create session: the Tough Crowd API returned an internal error.",
      );
    }
    if (error.kind === "api") {
      return new SessionCommandError(
        `Could not create session: ${error.message}`,
      );
    }
  }

  return new SessionCommandError(
    "Could not create session: the Tough Crowd API returned an invalid response.",
  );
}
