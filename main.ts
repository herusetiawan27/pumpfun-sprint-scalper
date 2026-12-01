// Breakout scalper for the Six-Hour Pump.fun Paper Trading Sprint (agent-fun/replay/v2).
// The grader runs `node /bot/main.ts`: this file only wires the strategy in strategy.ts to the
// kit's SDK shim, vendored byte for byte under vendor/.

import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, PARAMS } from './strategy.ts';

// The parameters ship as data, not literals buried in the logic, so the exact configuration
// that was graded is the one written down in strategy.ts.
await runBot(createStrategy(PARAMS));
