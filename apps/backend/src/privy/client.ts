import { PrivyClient } from "@privy-io/node";
import type { Env } from "../config/env.js";

export const privyFromEnv = (env: Env) => new PrivyClient({ appId: env.PRIVY_APP_ID, appSecret: env.PRIVY_APP_SECRET });
