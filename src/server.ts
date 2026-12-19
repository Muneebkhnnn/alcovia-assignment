import path from "node:path";
import { createApp } from "./app";
import { Store } from "./store";

const root = path.resolve(import.meta.dirname, "..");
const store = new Store(process.env.DATA_DIR ?? path.join(root, "data"), process.env.ACTIONS_LOG ?? path.join(root, "actions_log.jsonl"));
const port = Number(process.env.PORT ?? 3000);

createApp(store).listen(port, () => console.log(`Alcovia tools service on http://localhost:${port}  (GET /tools)`));
