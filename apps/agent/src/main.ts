import { agentFromEnv, quoteDepsFromEnv } from "./config.js";
import { createMonktraderServer } from "./server.js";

const port = Number(process.env.PORT ?? 8790);
const quote = quoteDepsFromEnv();
createMonktraderServer({ agent: agentFromEnv(), quote, allowOrigin: process.env.MONK_ALLOWED_ORIGIN || undefined }).listen(port, () => {
  console.log(`monktrader agent on :${port}, ${quote.campaigns.length} venue campaign(s)`);
});
