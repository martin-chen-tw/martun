import { resolve } from "node:path";
import { parseArgs } from "node:util";

export function outputPrefix(): string {
  const { values } = parseArgs({ options: { prefix: { type: "string" } } });
  return resolve(values.prefix ?? "dist/martun-php");
}
