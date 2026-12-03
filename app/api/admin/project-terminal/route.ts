import { connect } from "node:net";
import { cookies } from "next/headers";
import { ADMIN_SESSION_COOKIE, originIsSameSite, validateAdminSession } from "@/lib/admin-auth";
import { readChatBody } from "@/lib/admin-chat-proxy";

export const runtime = "nodejs";
const reply = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });

export async function POST(request: Request) {
  if (!validateAdminSession((await cookies()).get(ADMIN_SESSION_COOKIE)?.value)) return reply({ error: "Требуется вход администратора." }, 401);
  if (!originIsSameSite(request)) return reply({ error: "Запрос с другого сайта запрещён." }, 403);
  let payload: string;
  let gitAction = false;
  const patchLimit = 8 * 1024 * 1024;
  try {
    const { projectId, action, command, size, patch, message, offset } = JSON.parse(await readChatBody(request.body, patchLimit * 6 + 4096));
    if (typeof projectId !== "string" || !/^[a-f0-9-]{36}$/.test(projectId) || !["open", "read", "command", "interrupt", "diff", "workingDiff", "apply", "commit", "history"].includes(action)) throw new Error();
    if (action === "command" && (typeof command !== "string" || command.length > 8192 || !command.trim())) throw new Error();
    if (size !== undefined && (!size || !Number.isInteger(size.columns) || size.columns < 1 || size.columns > 2000 || !Number.isInteger(size.rows) || size.rows < 1 || size.rows > 1000)) throw new Error();
    gitAction = ["diff", "workingDiff", "apply", "commit", "history"].includes(action);
    if (action === "apply" && (typeof patch !== "string" || !patch.trim() || Buffer.byteLength(patch) > patchLimit)) return reply({ error: "Нужен патч до 8 МиБ." }, 400);
    if (action === "commit" && (typeof message !== "string" || !message.trim() || message.length > 500)) throw new Error();
    payload = JSON.stringify({ projectId, action, command, size, patch, message, offset }) + "\n";
  } catch { return reply({ error: "Некорректный запрос." }, 400); }
  try {
    const result = await new Promise<{ screen?: string; error?: string }>((resolve, reject) => {
      const socket = connect("/run/vcobs-terminal/terminal.sock");
      let text = "";
      socket.setEncoding("utf8").setTimeout(gitAction ? 100000 : 9000);
      socket.on("connect", () => socket.end(payload));
      socket.on("data", chunk => { text += chunk; if (text.length > (gitAction ? patchLimit * 6 + 4096 : 2_000_000)) socket.destroy(new Error("Output limit")); });
      socket.on("timeout", () => socket.destroy(new Error("Timeout")));
      socket.on("error", reject);
      socket.on("end", () => { try { resolve(JSON.parse(text)); } catch (error) { reject(error); } });
    });
    return reply(result, result.error ? 409 : 200);
  } catch { return reply({ error: "Терминал Asus недоступен." }, 503); }
}
