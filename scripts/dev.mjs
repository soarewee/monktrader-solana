#!/usr/bin/env node
// Runs the agent and the web app together, with the web app pointed at the local agent.
// The agent reads apps/agent/.env (model endpoint and key); the web app reads apps/web/.env.local.
import { spawn } from "node:child_process";

const agentPort = process.env.PORT ?? "8790";
const run = (name, args, env = {}) => {
  const child = spawn("pnpm", args, { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, ...env } });
  const tag = (chunk) => process.stdout.write(String(chunk).replace(/^(?=.)/gm, `[${name}] `));
  child.stdout.on("data", tag);
  child.stderr.on("data", tag);
  child.on("exit", (code) => {
    console.log(`[${name}] exited with ${code}`);
    stop();
  });
  return child;
};

const children = [
  run("agent", ["--filter", "@monktrader/agent", "start"], { PORT: agentPort }),
  run("web", ["--filter", "@monktrader/web", "dev"], { VITE_AGENT_URL: process.env.VITE_AGENT_URL ?? `http://localhost:${agentPort}` }),
];

function stop() {
  for (const child of children) child.kill();
  process.exitCode = 1;
}
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
