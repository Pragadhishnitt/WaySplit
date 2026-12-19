import { OpenUIClient, type CreateAutofixParams } from "@openuidev/server";
import spec from "../../../generated/spec.json";

// Reads THESYS_API_KEY. Only called when a generation fails validation.
const autofix = new OpenUIClient().chat.createAutofix({ library: spec as unknown as CreateAutofixParams["library"] });

export async function POST(req: Request) {
  const { intent, generation } = await req.json();
  if (typeof generation !== "string" || generation.length > 20000) return new Response("bad input", { status: 400 });
  const result = await autofix.fix({ generation, messages: [{ role: "user", content: String(intent ?? "") }], signal: req.signal });
  return Response.json({ status: result.status, content: result.content });
}
