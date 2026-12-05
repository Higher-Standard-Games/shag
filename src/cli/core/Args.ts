/**
 * Command-line options for the generator tools: `--name value` pairs
 * anywhere on the command line.
 */

/** The value after `--name`, or undefined when the option is not given. */
export function cliOption(name: string, argv: readonly string[] = process.argv): string | undefined {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
}

/** The value after `--name`, or `fallback` when the option (or its value) is missing. */
export function cliOptionOr(name: string, fallback: string, argv: readonly string[] = process.argv): string {
  return cliOption(name, argv) ?? fallback;
}
