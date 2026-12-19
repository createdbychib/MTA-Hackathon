import { pool } from "./stack.ts";
import { seed } from "./seed.ts";
if (process.env.E2E_FRESH) console.log("seeded", JSON.stringify(await seed(pool)));
