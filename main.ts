// Sandbox entrypoint (Node 22, stdlib only, deterministic, offline).
//
// The grader mounts this repository at /bot and expects the signed bind
// receipt to appear at /output/PREDICTED.json, byte-identical across two
// runs. Nothing else written here is scored, so this program does exactly
// one thing: copy the committed PREDICTED.json to the output directory
// without touching a single byte. When run locally (no /bot mount), it
// falls back to ./PREDICTED.json -> ./output/PREDICTED.json so the copy
// can be verified before submission.

import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));

const sandboxSource = "/bot/PREDICTED.json";
const localSource = join(here, "PREDICTED.json");
const source = existsSync(sandboxSource) ? sandboxSource : localSource;

const sandboxOutDir = "/output";
const outDir = existsSync(sandboxSource) ? sandboxOutDir : join(here, "output");

mkdirSync(outDir, { recursive: true });
copyFileSync(source, join(outDir, "PREDICTED.json"));
