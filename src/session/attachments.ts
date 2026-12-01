import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import { SessionCommandError } from "./errors.js";

/** Mirrors the API's creation attachment limits so oversized input fails before upload. */
export const sessionAttachmentLimits = {
  maxCount: 10,
  maxFileBytes: 10 * 1024 * 1024,
  maxTotalBytes: 20 * 1024 * 1024,
} as const;

export interface SessionAttachment {
  name: string;
  mediaType: string;
  contents: Uint8Array<ArrayBuffer>;
}

const maximumPromptFileBytes = 1024 * 1024;
const maximumNameLength = 255;

const mediaTypesByExtension: Readonly<Record<string, string>> = {
  ".css": "text/css",
  ".csv": "text/csv",
  ".gif": "image/gif",
  ".htm": "text/html",
  ".html": "text/html",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".js": "text/javascript",
  ".json": "application/json",
  ".md": "text/markdown",
  ".pdf": "application/pdf",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ts": "text/plain",
  ".tsx": "text/plain",
  ".txt": "text/plain",
  ".webp": "image/webp",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
};

export function attachmentMediaType(name: string): string {
  return (
    mediaTypesByExtension[extname(name).toLowerCase()] ??
    "application/octet-stream"
  );
}

/**
 * Reads attachment files in the given order after checking every size limit
 * from file metadata, so no file is loaded when the set is over a limit.
 */
export async function readSessionAttachments(
  paths: readonly string[],
): Promise<SessionAttachment[]> {
  if (paths.length > sessionAttachmentLimits.maxCount) {
    throw new SessionCommandError(
      `Too many attachments: at most ${sessionAttachmentLimits.maxCount} files can be attached.`,
      2,
    );
  }

  const files: { path: string; name: string }[] = [];
  let totalBytes = 0;
  for (const path of paths) {
    const name = basename(path);
    if (name.length === 0 || name.length > maximumNameLength) {
      throw new SessionCommandError(
        `Attachment ${path} must have a file name of 1 to ${maximumNameLength} characters.`,
        2,
      );
    }
    const size = await readRegularFileSize(path, "Attachment");
    if (size > sessionAttachmentLimits.maxFileBytes) {
      throw new SessionCommandError(
        `Attachment ${path} is larger than the 10 MiB per-file limit.`,
        2,
      );
    }
    totalBytes += size;
    files.push({ path, name });
  }
  if (totalBytes > sessionAttachmentLimits.maxTotalBytes) {
    throw new SessionCommandError(
      "Attachments are larger than the 20 MiB total limit.",
      2,
    );
  }

  const attachments: SessionAttachment[] = [];
  for (const file of files) {
    const contents = await readFileBytes(file.path, "Attachment");
    if (contents.byteLength > sessionAttachmentLimits.maxFileBytes) {
      throw new SessionCommandError(
        `Attachment ${file.path} is larger than the 10 MiB per-file limit.`,
        2,
      );
    }
    attachments.push({
      name: file.name,
      mediaType: attachmentMediaType(file.name),
      contents,
    });
  }
  return attachments;
}

/** Reads a UTF-8 prompt file; the caller applies the shared prompt rules. */
export async function readPromptFile(path: string): Promise<string> {
  const size = await readRegularFileSize(path, "Prompt file");
  if (size > maximumPromptFileBytes) {
    throw new SessionCommandError(`Prompt file ${path} is too long.`, 2);
  }
  const contents = await readFileBytes(path, "Prompt file");
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(contents);
  } catch {
    throw new SessionCommandError(
      `Prompt file ${path} is not valid UTF-8 text.`,
      2,
    );
  }
}

async function readRegularFileSize(
  path: string,
  label: "Attachment" | "Prompt file",
): Promise<number> {
  let stats;
  try {
    stats = await stat(path);
  } catch (error) {
    throw fileError(path, label, error);
  }
  if (!stats.isFile()) {
    throw new SessionCommandError(`${label} ${path} is not a file.`, 2);
  }
  return stats.size;
}

async function readFileBytes(
  path: string,
  label: "Attachment" | "Prompt file",
): Promise<Uint8Array<ArrayBuffer>> {
  try {
    const buffer = await readFile(path);
    return new Uint8Array(buffer);
  } catch (error) {
    throw fileError(path, label, error);
  }
}

function fileError(
  path: string,
  label: "Attachment" | "Prompt file",
  error: unknown,
): SessionCommandError {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT") {
    return new SessionCommandError(`${label} ${path} does not exist.`, 2);
  }
  if (code === "EACCES" || code === "EPERM") {
    return new SessionCommandError(`${label} ${path} is not readable.`, 2);
  }
  return new SessionCommandError(`${label} ${path} could not be read.`, 2);
}
