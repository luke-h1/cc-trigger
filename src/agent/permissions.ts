const RISKY_COMMANDS: { pattern: RegExp; reason: string }[] = [
  { pattern: /\brm\s+(-\w*[rf]\w*\s+)+/, reason: "recursive or forced delete" },
  { pattern: /\bgit\s+push\b/, reason: "pushes to a remote" },
  { pattern: /\bgit\s+reset\s+--hard\b/, reason: "discards local changes" },
  { pattern: /\bgit\s+clean\s+-\w*f/, reason: "deletes untracked files" },
  { pattern: /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(ba|z)?sh\b/, reason: "pipes a download into a shell" },
  { pattern: /\bsudo\b/, reason: "runs as root" },
  { pattern: /\b(npm|pnpm|yarn)\s+publish\b/, reason: "publishes a package" },
  { pattern: /\b(mkfs|dd\s+if=)/, reason: "writes to a disk device" },
];

export function riskReason(command: string): string | undefined {
  return RISKY_COMMANDS.find(({ pattern }) => pattern.test(command))?.reason;
}
