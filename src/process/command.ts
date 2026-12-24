import { exec, execFile } from "node:child_process";
import { promisify } from "node:util";

export const execFileAsync = promisify(execFile);
const execAsync = promisify(exec);

export interface CommandOptions {
  cwd: string;
  timeout?: number;
}

export type CommandRunner = (
  command: string,
  args: readonly string[],
  options: CommandOptions,
) => Promise<string>;

export const runCommand: CommandRunner = async (command, args, options) => {
  const settings = {
    cwd: options.cwd,
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
    timeout: options.timeout ?? 15_000,
    windowsHide: true,
  } as const;
  const { stdout } =
    process.platform === "win32"
      ? await execAsync(windowsCommandLine(command, args), settings)
      : await execFileAsync(command, [...args], settings);
  return stdout;
};

export function windowsCommandLine(
  command: string,
  args: readonly string[],
): string {
  return [command, ...args].map(quoteWindowsArgument).join(" ");
}

function quoteWindowsArgument(value: string): string {
  if (/["%\p{Cc}]/u.test(value)) {
    throw new Error(`Argument cannot be passed to a Windows shell: ${value}`);
  }
  if (/^[\w\-./:=@\\]+$/u.test(value)) return value;
  return `"${value.replace(/\\+$/u, (slashes) => slashes.repeat(2))}"`;
}
