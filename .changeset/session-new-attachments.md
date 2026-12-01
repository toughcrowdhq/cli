---
"@toughcrowd/cli": minor
---

Add `--prompt-file` and repeatable `--attach` to `session new`, so a session can start from a prompt in a file and include supporting files for the agent. A missing prompt now reports `Prompt is required. Pass <prompt> or use --prompt-file <path>.` (exit code 2 is unchanged).
