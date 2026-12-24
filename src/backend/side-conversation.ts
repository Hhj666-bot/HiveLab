import type { MemberProfile, RoomMessage, Session } from "../shared/types";

/** One side question for a member, answered beside the main conversation and never written into it.
 *  Each question runs in its own short-lived, read-only session that is removed afterwards, like a topic summary. */
export interface SideConversationHost {
  members: () => MemberProfile[];
  userName: () => string;
  /** The open topic of a room or desk, oldest first. */
  history: (roomId: string) => Promise<{ title?: string; messages: RoomMessage[] }>;
  lounge: () => Promise<{ id: string }>;
  createSession: (projectId: string, member: MemberProfile, title: string) => Session;
  send: (sessionId: string, prompt: string) => Promise<{ runId: string }>;
  waitForReply: (runId: string, sessionId: string) => Promise<Pick<RoomMessage, "text" | "status" | "error">>;
  stopRun: (runId: string) => Promise<unknown>;
  settle: (sessionId: string) => Promise<void>;
  deleteSession: (sessionId: string) => Promise<unknown>;
}
export interface SideTurn { role: "user" | "assistant"; text: string }
const LIMITS = { question: 8000, turns: 20, turnChars: 6000, transcript: 40000 };

export function sidePrompt(input: { userName: string; memberName: string; title?: string; transcript: string; truncated: boolean; turns: SideTurn[]; question: string }) {
  const earlier = input.turns.map((turn) => `${turn.role === "user" ? input.userName : input.memberName}：${turn.text}`).join("\n\n");
  return [
    "[HiveLab 合屋 侧边对话]",
    `${input.userName}在主对话旁边打开了一个侧边对话，想就主对话的内容单独问你。侧边对话不会写进主对话，其他成员也看不到。`,
    "直接回答问题，不要使用工具，不要读写文件，不要继续或代替主对话里的任务。",
    input.transcript
      ? `主对话${input.title ? `「${input.title}」` : ""}的记录${input.truncated ? "（很长，只提供了最近的部分）" : ""}：\n${input.transcript}`
      : "主对话目前没有可参考的记录。",
    earlier && `侧边对话此前的问答：\n${earlier}`,
    `${input.userName}现在的问题：\n${input.question}`,
  ].filter(Boolean).join("\n\n");
}

export class SideConversation {
  private running = new Map<string, string>();
  constructor(private host: SideConversationHost) {}
  async ask(params: Record<string, unknown>) {
    const question = typeof params.question === "string" ? params.question.trim() : "";
    if (!question) throw new Error("请先写下问题。");
    if (question.length > LIMITS.question) throw new Error(`问题太长，请控制在 ${LIMITS.question} 字以内。`);
    const requestId = typeof params.requestId === "string" && params.requestId ? params.requestId.slice(0, 80) : "";
    const member = this.host.members().find((item) => item.id === params.memberId);
    if (!member) throw new Error("请选择一位成员来回答。");
    const turns = (Array.isArray(params.history) ? params.history : [])
      .filter((turn): turn is SideTurn => !!turn && (turn.role === "user" || turn.role === "assistant") && typeof turn.text === "string")
      .slice(-LIMITS.turns).map((turn) => ({ role: turn.role, text: turn.text.slice(0, LIMITS.turnChars) }));
    const userName = this.host.userName(), names = new Map(this.host.members().map((item) => [item.id, item.name]));
    let transcript = "", title: string | undefined, truncated = false;
    if (typeof params.roomId === "string" && params.roomId) {
      const history = await this.host.history(params.roomId);
      title = history.title;
      transcript = history.messages
        .filter((item) => !item.system && !item.contextOnly && item.status !== "speaking" && item.status !== "passed" && item.text.trim())
        .map((item) => `${item.author === "user" ? userName : item.authorName ?? names.get(item.author) ?? item.author}：${item.text}`)
        .join("\n\n");
      truncated = transcript.length > LIMITS.transcript;
      if (truncated) transcript = transcript.slice(-LIMITS.transcript);
    }
    const prompt = sidePrompt({ userName, memberName: member.name, title, transcript, truncated, turns, question });
    const project = await this.host.lounge();
    const session = this.host.createSession(project.id, member, `侧边对话 · ${member.name}`.slice(0, 60));
    try {
      const sent = await this.host.send(session.id, prompt);
      if (requestId) this.running.set(requestId, sent.runId);
      const result = await this.host.waitForReply(sent.runId, session.id);
      if (result.status !== "done")
        throw new Error(result.status === "stopped" ? "已停止回答。" : `${member.name} 没能回答${result.error ? `：${result.error}` : "。"}`);
      return { text: result.text.trim(), memberId: member.id, memberName: member.name };
    } finally {
      if (requestId) this.running.delete(requestId);
      await this.host.settle(session.id);
      await this.host.deleteSession(session.id).catch(() => {});
    }
  }
  async stop(params: Record<string, unknown>) {
    const runId = this.running.get(String(params.requestId ?? ""));
    if (!runId) return { stopped: false };
    await this.host.stopRun(runId);
    return { stopped: true };
  }
}
