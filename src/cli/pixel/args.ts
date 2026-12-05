/** Command-line arguments: a command, positional values and `--key value` options (`--flag` alone = "1"). */

export interface Args {
  command: string;
  positional: string[];
  options: Map<string, string>;
}

export function parseArgs(argv: string[]): Args {
  const [command = "", ...rest] = argv.filter((arg) => arg !== "--");
  const positional: string[] = [];
  const options = new Map<string, string>();
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg.startsWith("--")) {
      const next = rest[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        options.set(arg.slice(2), next);
        i++;
      } else options.set(arg.slice(2), "1");
    } else positional.push(arg);
  }
  return { command, positional, options };
}
