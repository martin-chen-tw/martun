import { spawn } from "node:child_process";
import { join } from "node:path";
import { outputPrefix } from "./prefix.mts";

const prefix = outputPrefix();
const app = spawn(join(prefix, "Martun.exe"), [], { cwd: prefix, stdio: "inherit" });
app.once("error", error => { console.error(`Could not launch Martun at ${prefix}. ${error.message}`); process.exitCode = 1; });
app.once("exit", status => { process.exitCode = status ?? 1; });
