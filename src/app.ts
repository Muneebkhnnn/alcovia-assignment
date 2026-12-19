/** HTTP layer: envelope validation, dispatch, GET /tools, POST /reset. No business rules here. */
import express, { type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { ROLES, identify, missingStudentId } from "./access";
import { ToolError, fail } from "./errors";
import type { Store } from "./store";
import { TOOLS, type Tool } from "./tools";

const Envelope = z.object({
  caller_id: z.string().min(1).max(64),
  role: z.enum(ROLES),
  args: z.unknown().optional(),
});

const ERROR_CODES = {
  forbidden: "The caller is not allowed to do this or see this. Do not retry with other ids; tell the user you cannot help with it.",
  not_found: "The thing asked for does not exist (or the data has nothing for it). Do not guess a replacement.",
  invalid_request: "A bad argument, or a business rule refused the action. Read message, fix the argument or relay the reason to the user.",
  needs_clarification: "The request is ambiguous. Ask the user the question in message, then call again.",
};

const issueText = (e: z.ZodError): string =>
  e.issues.map((i) => (i.path.length ? `${i.path.join(".")}: ${i.message}` : i.message)).join("; ");

/** Models often send null for "not provided". Treating it as absent. */
const dropNulls = (o: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== null));

function runTool(store: Store, tool: Tool, body: unknown): unknown {
  const env = Envelope.safeParse(body);
  if (!env.success) fail("invalid_request", `Request must be {"caller_id": string, "role": "teen"|"parent"|"coach", "args": object}. ${issueText(env.error)}`);
  const who = identify(store, env.data.caller_id, env.data.role); // identity first: strangers learn nothing else

  const rawArgs = env.data.args ?? {};
  if (typeof rawArgs !== "object" || Array.isArray(rawArgs)) fail("invalid_request", "'args' must be a JSON object.");
  const args = dropNulls(rawArgs as Record<string, unknown>);

  const sid = args["student_id"];
  if (tool.needsStudent && (sid === undefined || (typeof sid === "string" && sid.trim() === ""))) missingStudentId(store, who);

  const parsed = tool.schema.safeParse(args);
  if (!parsed.success) fail("invalid_request", issueText(parsed.error));
  return tool.run({ store, who }, parsed.data);
}

export function createApp(store: Store) {
  const app = express();
  const tools = new Map(TOOLS.map((t) => [t.name, t]));
  app.use(express.json({ limit: "100kb", type: () => true }));

  app.get("/tools", (_req, res) => {
    res.json({
      tools: TOOLS.map((t) => {
        const { $schema: _omit, ...input_schema } = z.toJSONSchema(t.schema, { target: "draft-7" }) as Record<string, unknown>;
        return { name: t.name, description: t.description, input_schema };
      }),
      error_codes: ERROR_CODES,
      conventions: [
        "Every call needs the authenticated caller_id and role; the service decides what that caller may see. Never try to act for someone else.",
        "Responses are {ok:true,data} or {ok:false,error:{code,message}}. Always check ok before telling the user anything.",
        "All times are IST (+05:30). The current time is fixed by the dataset, not the system clock.",
        "If the data does not support an answer, say so. Do not fill the gap with a guess.",
      ],
    });
  });

  app.post("/tools/:name", (req: Request, res: Response) => {
    const tool = tools.get(String(req.params.name));
    if (!tool) return void res.status(404).json({ ok: false, error: { code: "not_found", message: `Unknown tool '${req.params.name}'. GET /tools lists the available tools.` } });
    try {
      res.json({ ok: true, data: runTool(store, tool, req.body) });
    } catch (e) {
      if (!(e instanceof ToolError)) throw e;
      res.json({ ok: false, error: { code: e.code, message: e.message } }); // tool-level outcomes are HTTP 200
    }
  });

  app.post("/reset", (_req, res) => {
    store.reset();
    res.json({ ok: true, data: { reset: true } });
  });

  app.use((_req, res) => void res.status(404).json({ ok: false, error: { code: "not_found", message: "No such endpoint." } }));

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: Error & { type?: string }, _req: Request, res: Response, _next: NextFunction) => {
    if (err.type === "entity.parse.failed") return void res.status(400).json({ ok: false, error: { code: "invalid_request", message: "Body is not valid JSON." } });
    if (err.type === "entity.too.large") return void res.status(413).json({ ok: false, error: { code: "invalid_request", message: "Body is too large." } });
    console.error(err);
    res.status(500).json({ ok: false, error: { code: "internal_error", message: "Unexpected server error." } });
  });

  return app;
}
