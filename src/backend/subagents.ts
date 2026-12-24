import {randomUUID} from 'node:crypto';
import type {ChildProcess} from 'node:child_process';
import type {AcpExecutor, Adapter, AdapterContext, ProviderId, ProviderInfo, Run, Session, Settings, TimelineEvent} from '../shared/types';
import {SUBAGENT_SESSION_PREFIX, SUBAGENT_BRIEF, SUBAGENT_LIMITS, subagentActive, subagentCapable, subagentSignedIn, subagentWaitCap, type SubagentEntry, type SubagentRecord} from '../shared/subagents';
import type {RunExecutionActive} from './run-execution';
import {stopOwned} from './process-supervisor';
import {buildEnvironment, redact} from './security';
import type {Store} from './store';

const now = () => new Date().toISOString();
const SESSION_PREFIX = SUBAGENT_SESSION_PREFIX;
const text = (value: unknown, max: number) => typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
const clip = (value: string, max: number) => value.length > max ? value.slice(0, max) + '\n[内容较长，后续已省略]' : value;
/** What a subagent reads when the user continues: the original task, its answer and the conversation since. */
export function replyInput(rule: string, record: SubagentRecord, message: string) {
  let earlier = (record.turns ?? []).slice(0, -1).filter(turn => !turn.error).map(turn => `${turn.role === 'user' ? '用户' : '你'}：${turn.text}`).join('\n\n');
  if (earlier.length > 30000) earlier = '（更早的对话已省略）\n' + earlier.slice(-30000);
  return [rule,
    '用户在 HiveLab 合屋的任务管理里继续和你对话。下面是主代理最初交给你的任务、你当时交回的结果和之后的对话；请接着回答用户这一次的话。',
    `[最初的任务]\n${record.task}`,
    record.result && `[你当时交回的结果]\n${record.result}`,
    earlier && `[之后的对话]\n${earlier}`,
    `[用户现在说]\n${message}`].filter(Boolean).join('\n\n');
}

export interface SubagentHost {
  readonly store: Store;
  readonly active: Map<string, RunExecutionActive>;
  readonly providers: ProviderInfo[];
  readonly alive: boolean;
  adapter(provider: ProviderId): Adapter;
  credentials(sessionId: string): Promise<Record<string, string>>;
  /** Current settings, for a reply that runs after its main turn has ended. */
  settings(): Settings;
  owned(child: ChildProcess): void;
  broadcast(): void;
  /** The HiveLab tools a session sees and their calls, for executors that run tools in process (DeepSeek, GLM API). */
  tools(sessionId: string): {name: string; description?: string; inputSchema?: unknown}[];
  callTool(sessionId: string, name: string, args: unknown, signal?: AbortSignal): Promise<unknown>;
}

/** The final answer is the text after the last top-level tool call; earlier text is commentary. */
class AnswerCollector {
  private segment = ''; private last = '';
  add(kind: TimelineEvent['kind'], value: string, data: any) {
    if (data?.parent_tool_use_id) return;
    if (kind === 'delta') this.segment += value;
    else if (kind === 'message' && data?.source === 'assistant' && data?.role !== 'user') {
      if (data.final && (this.segment.trim() || this.last.trim())) return;
      this.segment = this.segment ? `${this.segment}\n${value}` : value;
    } else if (kind === 'tool') { if (this.segment.trim()) this.last = this.segment; this.segment = ''; }
  }
  get answer() { return (this.segment.trim() || this.last.trim()); }
}

interface Live {
  record: SubagentRecord; adapter: Adapter; children: ChildProcess[]; finished: boolean;
  collector: AnswerCollector; watcher?: NodeJS.Timeout; done: Promise<void>;
}

/** Runs subagents outside the run queue: the main agent is waiting on them, so queueing behind it would deadlock. */
export class Subagents {
  private live = new Map<string, Live>();
  private flushTimer?: NodeJS.Timeout;
  private dirty = new Set<string>();
  private waiters = new Set<() => void>();
  constructor(private host: SubagentHost) {
    // A restart ends every subagent process; keep the record, never resume it.
    for (const record of host.store.list<SubagentRecord>('subagents'))
      if (subagentActive(record.status)) host.store.put('subagents', record.id, {...record, status: 'stopped', error: '应用重启，子代理已停止', completedAt: now(), updatedAt: now()});
  }

  static sessionId(id: string) { return SESSION_PREFIX + id; }
  /** The subagent behind a tool-bridge session id, while it runs. */
  bySession(sessionId: string) {
    if (!sessionId.startsWith(SESSION_PREFIX)) return undefined;
    const live = this.live.get(sessionId.slice(SESSION_PREFIX.length));
    return live && !live.finished ? live : undefined;
  }
  isSubagentSession(sessionId: string) { return sessionId.startsWith(SESSION_PREFIX); }

  private parent(sessionId: string) {
    return [...this.host.active.values()].find(a => a.ctx.session.id === sessionId && !a.stopping);
  }
  private capable(provider: string) { return subagentCapable(provider, this.host.store.get<AcpExecutor>('executors', provider)?.catalogId); }
  private executorName(provider: string) {
    return this.host.providers.find(p => p.id === provider)?.name ?? this.host.store.get<AcpExecutor>('executors', provider)?.name ?? provider;
  }
  /** Main agents of the three verified executors in desk and task work; chat rooms stay conversation-only. */
  eligible(active: RunExecutionActive | undefined) {
    if (!active || active.stopping || active.ctx.conversation === 'room' || active.ctx.session.purpose?.startsWith('room-')) return false;
    return this.capable(active.ctx.run.provider);
  }
  eligibleSession(sessionId: string) { return this.eligible(this.parent(sessionId)); }

  /** Other executors the user allowed for this topic, read fresh so a change applies within the turn.
   *  Each one is listed with whether it is signed in now; only signed-in ones can be sent work. */
  crew(sessionId: string, own: string) {
    const chosen = this.host.store.get<Session>('sessions', sessionId)?.subagentExecutors ?? [];
    return [...new Set(chosen)].filter(id => id !== own && this.capable(id)).map(id => ({
      id, name: this.executorName(id), signedIn: subagentSignedIn(this.host.providers.find(p => p.id === id)),
    }));
  }
  private coordinator(sessionId: string) { return !!this.host.store.get<Session>('sessions', sessionId)?.coordinator; }
  /** The main agent's brief for 总指挥 mode, or nothing when the topic allows no other executor and is not a 合作 topic. */
  crewHint(active: RunExecutionActive | undefined) {
    if (!this.eligible(active)) return '';
    const sessionId = active!.ctx.session.id, own = active!.ctx.run.provider, crew = this.crew(sessionId, own), coordinator = this.coordinator(sessionId);
    if (!crew.length && !coordinator) return '';
    const executors = [`${this.executorName(own)}（executor=${own}，你自己的执行端）`, ...crew.map(c => `${c.name}（executor=${c.id}${c.signedIn ? '' : '，当前未登录'}）`)].join('、');
    if (!coordinator) return `[HiveLab 合屋 总指挥] 用户为本话题允许你把子任务派给其他执行端：${executors}。你是总指挥：拆分任务，用 subagent_start 的 executor 参数派给合适的执行端，用 subagent_wait 收回结果，复核后整合给用户。各执行端的模型见 subagent_models；不指定 executor 时用你自己的执行端。`;
    return `[HiveLab 合屋 合作 · 总指挥]
你是这次合作的总指挥，只做三件事：和用户交接需求、给子代理派发任务、把子代理的结果交回用户。可派发的执行端：${executors}。
- 不要自己做复杂的思考和实际工作：不深入分析、不写代码或长文、不大量阅读文件、不运行耗时命令。凡是需要查找、阅读、分析、编写、修改、核对的部分，一律用 subagent_start 派给子代理。
- 需求不清楚时先向用户确认（可用 ask_user），确认后再派发；不要替用户猜测关键取舍。
- 派发时按任务性质选执行端（executor），task 写清目标、相关路径、已知线索、完成标准和交回格式；互不依赖的子任务同时派出，有依赖的等前一个结果再派。
- 用 subagent_wait 收回结果后，简要转述给用户，注明每条结论来自哪个子代理；子代理之间有矛盾或结论存疑时，再派一个子代理核对，不要自己判断。
- 每个子代理的模型和思考程度由你决定：派发前用 subagent_models 查看各执行端的可选项，每次 subagent_start 都写明 model 和 effort（所选模型没有思考程度可选时省略 effort）。简单检索、批量阅读用轻快的模型和较低思考程度；复杂设计、疑难排查、关键核对用能力强的模型和较高思考程度。你自己这一档思考程度只用于调度，不要照搬给子代理。`;
  }
  /** Resolves the executor a subagent runs on: the main agent's own, or one the user allowed for this topic. */
  private target(sessionId: string, own: string, requested?: string) {
    if (!requested || requested === own || requested.toLowerCase() === this.executorName(own).toLowerCase()) return own;
    const crew = this.crew(sessionId, own), wanted = requested.toLowerCase();
    const found = crew.find(c => c.id.toLowerCase() === wanted) ?? crew.find(c => c.name.toLowerCase() === wanted);
    if (!found) throw Error(crew.length
      ? `用户没有允许本话题调用执行端 ${requested}；可选：${[own, ...crew.map(c => c.id)].join('、')}`
      : `用户没有为本话题允许其他执行端，只能使用你自己的执行端（${own}）`);
    if (!found.signedIn) throw Error(`${found.name} 当前未登录或连接不可用，请换一个执行端，或请用户在成员设置里重新登录`);
    return found.id;
  }

  list(parentRunId?: string) {
    return this.host.store.list<SubagentRecord>('subagents').filter(r => !parentRunId || r.parentRunId === parentRunId);
  }
  /** Recent records for the window; activity logs are bounded when written. */
  snapshot() { return this.host.store.list<SubagentRecord>('subagents').slice(-120); }

  private save(record: SubagentRecord, immediate = false) {
    record.updatedAt = now();
    if (immediate) { this.host.store.put('subagents', record.id, record); this.dirty.delete(record.id); this.host.broadcast(); return; }
    this.dirty.add(record.id);
    // Streaming text arrives many times a second; the window only needs a steady refresh.
    this.flushTimer ??= setTimeout(() => {
      this.flushTimer = undefined;
      for (const id of this.dirty) { const live = this.live.get(id); if (live) this.host.store.put('subagents', id, live.record); }
      this.dirty.clear();
      if (this.host.alive) this.host.broadcast();
    }, 400);
  }
  private notify() { for (const wake of [...this.waiters]) wake(); }

  private entry(record: SubagentRecord, kind: SubagentEntry['kind'], value: string) {
    if (!value) return;
    const last = record.entries.at(-1);
    if (last && last.kind === kind && (kind === 'text' || kind === 'reasoning')) {
      if (last.text.length < SUBAGENT_LIMITS.entryChars) last.text = clip(last.text + value, SUBAGENT_LIMITS.entryChars);
      return;
    }
    if (kind !== 'text' && kind !== 'reasoning' && !value.trim()) return;
    record.entries.push({at: now(), kind, text: clip(kind === 'tool' ? value.split('\n').slice(0, 6).join('\n') : value, kind === 'tool' ? 600 : SUBAGENT_LIMITS.entryChars)});
    if (record.entries.length > SUBAGENT_LIMITS.entries) record.entries.splice(0, record.entries.length - SUBAGENT_LIMITS.entries);
  }

  models(sessionId: string) {
    const parent = this.parent(sessionId);
    if (!this.eligible(parent)) throw Error('当前任务不能派出子代理');
    const provider = parent!.ctx.run.provider, settings = this.defaults(parent!);
    const options = (id: string) => (this.host.providers.find(p => p.id === id)?.modelOptions ?? []).map(({id, label, efforts, defaultEffort, isDefault, description}) => ({id, label, efforts, defaultEffort, isDefault, description}));
    const own = options(provider);
    return {
      executor: this.executorName(provider), executorId: provider,
      current: {model: settings.models[provider] || undefined, effort: settings.efforts[provider] || undefined},
      models: own,
      executors: this.crew(sessionId, provider).map(c => ({
        id: c.id, name: c.name, signedIn: c.signedIn,
        current: {model: settings.models[c.id] || undefined, effort: settings.efforts[c.id] || undefined},
        models: options(c.id),
      })),
      ...(this.coordinator(sessionId)
        ? {chooseRequired: true, note: '合作中由你为每个子代理决定模型和思考程度：派发时必须写 model；所选模型列出思考程度时还必须写 effort。没有模型列表的执行端可省略 model。'}
        : {note: own.length ? '省略 model/effort 时沿用该执行端的当前设置。' : '这个执行端没有报告模型列表；可省略 model 沿用当前设置。'}),
    };
  }

  /** Defaults a subagent inherits: the main turn's settings, except under a 合作 commander, whose own lowered thinking
   *  level must not pass to the workers. */
  private defaults(parent: RunExecutionActive) {
    return this.coordinator(parent.ctx.session.id) ? this.host.settings() : parent.ctx.settings;
  }
  /** Under a 合作 commander the main agent decides every subagent's model and thinking level, wherever the executor
   *  lists them; elsewhere they may be omitted and follow the current settings. */
  private chooseModel(provider: ProviderId, parent: RunExecutionActive, model?: string, effort?: string) {
    const options = this.host.providers.find(p => p.id === provider)?.modelOptions ?? [], base = this.defaults(parent);
    const required = this.coordinator(parent.ctx.session.id);
    if (required && options.length && !model) throw Error(`合作中由你决定子代理的模型：请写 model。${this.executorName(provider)} 可选：${options.map(o => o.id).join('、')}`);
    let chosen = model ?? base.models[provider] ?? undefined;
    let option = chosen ? options.find(o => o.id === chosen || o.aliases?.includes(chosen!)) : options.find(o => o.isDefault);
    if (model && options.length && !option) throw Error(`没有模型 ${model}；可选：${options.map(o => o.id).join('、')}`);
    if (model && option) chosen = option.id;
    if (required && option?.efforts.length && !effort) throw Error(`合作中由你决定子代理的思考程度：请写 effort。${option.label} 可选：${option.efforts.join('、')}`);
    let chosenEffort = effort ?? (model ? undefined : base.efforts[provider] ?? undefined);
    if (chosenEffort && option?.efforts.length && !option.efforts.includes(chosenEffort)) {
      if (effort) throw Error(`${option.label} 不支持思考程度 ${effort}；可选：${option.efforts.join('、')}`);
      chosenEffort = undefined;
    }
    return {model: chosen || undefined, effort: chosenEffort || undefined};
  }

  async start(sessionId: string, args: any) {
    const parent = this.parent(sessionId);
    if (!this.eligible(parent)) throw Error('当前任务不能派出子代理（只在工位与任务中可用，聊天室不能派出）');
    const pctx = parent!.ctx, own = pctx.run.provider;
    const provider = this.target(sessionId, own, text(args?.executor, 120)) as ProviderId;
    const task = text(args?.task, SUBAGENT_LIMITS.taskChars + 1);
    if (!task) throw Error('task 不能为空');
    if (task.length > SUBAGENT_LIMITS.taskChars) throw Error(`task 超过 ${SUBAGENT_LIMITS.taskChars} 字，请精简或改为指明文件路径`);
    const write = args?.write === true;
    if (write && !pctx.session.writeMode) throw Error('本会话只读，不能派出可写入的子代理');
    if (write && this.host.providers.find(p => p.id === provider)?.capabilities.write === false) throw Error(`${this.executorName(provider)} 不能修改文件，只能派出只读子代理；需要改文件请换一个执行端`);
    if (write && pctx.run.planMode && this.host.store.get<Run>('runs', pctx.run.id)?.planProposal?.status !== 'approved') throw Error('计划还没有批准，现在只能派出只读的子代理');
    const siblings = this.list(pctx.run.id), running = siblings.filter(r => subagentActive(r.status));
    if (running.length >= SUBAGENT_LIMITS.running) throw Error(`本轮已有 ${running.length} 个子代理在运行，请先用 subagent_wait 取回结果`);
    if (write && running.some(r => r.write)) throw Error('已有一个可写入的子代理在运行；同时只允许一个，避免互相改写');
    const {model, effort} = this.chooseModel(provider, parent!, text(args?.model, 120), text(args?.effort, 40));
    const id = randomUUID(), index = siblings.length + 1;
    const record: SubagentRecord = {
      id, index, parentRunId: pctx.run.id, parentSessionId: sessionId, provider,
      ...(provider !== own ? {executorName: this.executorName(provider)} : {}),
      title: text(args?.title, 60) ?? task.split('\n')[0].slice(0, 40),
      task, write, model, effort, status: 'running', createdAt: now(), updatedAt: now(), entries: [], cwd: pctx.cwd,
    };
    const adapter = this.host.adapter(provider as ProviderId);
    let finishedResolve!: () => void;
    const live: Live = {record, adapter, children: [], finished: false, collector: new AnswerCollector(), done: new Promise<void>(resolve => { finishedResolve = resolve; })};
    this.live.set(id, live);
    this.save(record, true);
    pctx.emit('status', `已派出子代理 #${index}${record.executorName ? `（${record.executorName}）` : ''}：${record.title}`, {hivelabSubagent: {id, phase: 'started'}}, 'derived');
    void this.execute(live, {kind: 'main', parent: parent!}).finally(() => {
      live.finished = true; clearInterval(live.watcher); finishedResolve();
      this.save(record, true); this.notify();
      const still = this.host.active.get(record.parentRunId);
      if (still && !still.stopping) still.ctx.emit('status', `子代理 #${index} ${record.status === 'completed' ? '已完成' : record.status === 'stopped' ? '已停止' : '失败'}：${record.title}`, {hivelabSubagent: {id, phase: record.status}}, 'derived');
      void this.reap(live);
    });
    return {id, index, title: record.title, executor: provider, model: model ?? '执行端默认', effort: effort ?? '模型默认', write, status: 'running', next: '用 subagent_wait 取回结果'};
  }

  /** The user continues the conversation with a finished subagent from 任务管理. Each message runs as its own turn on
   *  the same executor, model and folder, and receives the original task, the earlier answers and the conversation so
   *  far. It needs no main turn, so it works after the main agent has finished; approvals are declined because nobody
   *  is waiting in the main turn to grant them. */
  async reply(id: string, message: unknown) {
    const said = text(message, SUBAGENT_LIMITS.taskChars + 1);
    if (!said) throw Error('请先写下要对子代理说的话。');
    if (said.length > SUBAGENT_LIMITS.taskChars) throw Error(`内容超过 ${SUBAGENT_LIMITS.taskChars} 字，请精简。`);
    const running = this.live.get(id);
    if (running && !running.finished) throw Error('子代理还在运行，请等它完成或先停止。');
    const stored = this.host.store.get<SubagentRecord>('subagents', id);
    if (!stored) throw Error('子代理不存在');
    const cwd = stored.cwd ?? this.host.store.get<Session>('sessions', stored.parentSessionId)?.workspace;
    if (!cwd) throw Error('找不到这个子代理的工作目录，无法继续对话。');
    const previous = {status: stored.status, error: stored.error, completedAt: stored.completedAt};
    const record: SubagentRecord = {...stored, status: 'running', error: undefined, completedAt: undefined, activity: '正在回复',
      turns: [...(stored.turns ?? []), {role: 'user' as const, text: said, at: now()}].slice(-SUBAGENT_LIMITS.turns)};
    const adapter = this.host.adapter(record.provider as ProviderId);
    let finishedResolve!: () => void;
    const live: Live = {record, adapter, children: [], finished: false, collector: new AnswerCollector(), done: new Promise<void>(resolve => { finishedResolve = resolve; })};
    this.live.set(id, live);
    this.save(record, true);
    const settings = this.host.settings();
    void this.execute(live, {kind: 'reply', cwd, message: said, settings, env: buildEnvironment(settings)}).finally(() => {
      live.finished = true; finishedResolve();
      // The reply's outcome is its turn; the subagent's own state (and the result the main agent took) stays as it was.
      Object.assign(record, previous, {activity: undefined, completedAt: now()});
      this.save(record, true); this.notify();
      void this.reap(live);
    });
    return {id, status: 'running'};
  }

  private async execute(live: Live, source: {kind: 'main'; parent: RunExecutionActive} | {kind: 'reply'; cwd: string; message: string; settings: AdapterContext['settings']; env: AdapterContext['env']}) {
    const {record, adapter} = live, provider = record.provider;
    const pctx = source.kind === 'main' ? source.parent.ctx : undefined;
    const cwd = pctx ? pctx.cwd : (source as {cwd: string}).cwd, baseSettings = pctx ? pctx.settings : (source as {settings: AdapterContext['settings']}).settings;
    const parentSession = pctx?.session ?? this.host.store.get<Session>('sessions', record.parentSessionId);
    const subSession = Subagents.sessionId(record.id);
    // The watcher ends a subagent with its main turn: no orphan keeps working after the answer. A reply has no main turn.
    if (source.kind === 'main') live.watcher = setInterval(() => {
      const active = this.host.active.get(record.parentRunId);
      if (!this.host.alive || !active || active.stopping) void this.stop(record.id, '主代理本轮已结束，子代理随之停止');
    }, 1000);
    try {
      const started = now();
      const session: Session = {
        id: subSession, projectId: parentSession?.projectId ?? pctx?.run.projectId, provider: provider as ProviderId,
        title: record.title, createdAt: record.createdAt, updatedAt: started, revision: 1,
        writeMode: record.write, workspace: cwd, workspaceKind: parentSession?.workspaceKind,
        ...(record.executorName ? {} : {memberId: parentSession?.memberId}),
      } as Session;
      const run: Run = {
        id: source.kind === 'main' ? record.id : `${record.id}:${record.turns?.length ?? 0}`, sessionId: subSession, projectId: session.projectId, provider: provider as ProviderId, revision: 1,
        status: 'running', input: source.kind === 'main' ? record.task : source.message, createdAt: started, updatedAt: started, bootId: pctx?.run.bootId, delivery: 'prepared',
        requestedConfig: {model: record.model, effort: record.effort, modelSource: 'session', effortSource: 'session', capturedAt: started},
      } as Run;
      const credentials = await this.host.credentials(subSession);
      const ctx: AdapterContext = {
        run, session, cwd,
        settings: {...baseSettings, models: {...baseSettings.models, [provider]: record.model}, efforts: {...baseSettings.efforts, [provider]: record.effort}},
        env: {...(pctx ? pctx.env : (source as {env: AdapterContext['env']}).env), ...credentials},
        persona: SUBAGENT_BRIEF,
        emit: (kind, value, data) => {
          if (live.finished) return;
          live.collector.add(kind, value, data);
          const shown = kind === 'delta' || (kind === 'message' && (data as any)?.source === 'assistant') ? 'text'
            : kind === 'reasoning' ? 'reasoning' : kind === 'tool' ? 'tool' : kind === 'warning' ? 'warning' : kind === 'error' ? 'error'
            : kind === 'status' || kind === 'progress' || kind === 'plan' ? 'status' : undefined;
          if (!shown || (data as any)?.parent_tool_use_id) return;
          if (shown === 'text' && kind === 'message' && record.entries.at(-1)?.kind === 'text' && (data as any)?.final) return;
          this.entry(record, shown, redact(value));
          record.activity = shown === 'tool' ? value.split('\n')[0].slice(0, 120) : shown === 'text' ? '正在撰写回答' : shown === 'reasoning' ? '正在思考' : value.split('\n')[0].slice(0, 120) || record.activity;
          this.save(record);
        },
        approve: (request) => {
          if (live.finished) return Promise.reject(Error('子代理已结束'));
          if (!pctx) return Promise.reject(Error('继续对话时不能申请权限；需要更多权限请让主代理重新派出子代理'));
          return pctx.approve({...request, title: `子代理 #${record.index}${record.executorName ? `（${record.executorName}）` : ''}「${record.title}」：${request.title}`});
        },
        // In-process API members call HiveLab tools directly; the bridge limits a subagent to reading tools.
        operationTools: () => this.host.tools(subSession) as any,
        callOperation: (name, args, signal) => live.finished ? Promise.reject(Error('子代理已结束')) : this.host.callTool(subSession, name, args, signal),
        persistNativeSession: () => {},
        markDelivery: () => {},
        registerProcess: (child) => {
          this.host.owned(child);
          if (live.finished || record.status === 'stopping') { void stopOwned(child, 1000).catch(() => {}); return; }
          live.children.push(child);
        },
        recordConfig: (value) => {
          if (value.model && !record.model) record.model = value.model;
          if (value.effort && !record.effort) record.effort = value.effort;
        },
      };
      const rule = `${record.write ? '本任务允许修改工作目录中的文件；只改任务需要的部分。' : '本任务只读：不要修改文件，也不要运行会改变文件的命令。'}\n工作目录：${cwd}`;
      const input = source.kind === 'main' ? `${rule}\n\n[任务]\n${record.task}` : replyInput(rule, record, source.message);
      if (record.status === 'stopping') { record.status = 'stopped'; record.completedAt = now(); return; }
      const result = await adapter.start(ctx, input);
      // Claude and Codex (and an added Claude account) return the final answer as the summary; DSH and other ACP
      // programs return a status line there, so their streamed answer comes first.
      const summaryIsAnswer = provider === 'claude' || provider === 'codex' || this.host.store.get<AcpExecutor>('executors', provider)?.catalogId === 'claude';
      const answer = (summaryIsAnswer ? text(result.summary, 1e6) : '') || live.collector.answer || (summaryIsAnswer ? '' : text(result.summary, 1e6) ?? '');
      if ((record.status as string) === 'stopping' || result.stopped) { record.status = 'stopped'; record.error ??= '已停止'; }
      else if (result.failure) { record.status = 'failed'; record.error = result.failure.message; }
      else if (!answer) { record.status = 'failed'; record.error = result.unknown ? (result.unknownReason ?? '执行结果未确认') : '子代理没有返回回答'; }
      else record.status = 'completed';
      if (source.kind === 'main') { if (answer) record.result = clip(answer, SUBAGENT_LIMITS.resultChars); }
      else record.turns = [...(record.turns ?? []), answer && record.status === 'completed'
        ? {role: 'assistant' as const, text: clip(answer, SUBAGENT_LIMITS.resultChars), at: now()}
        : {role: 'assistant' as const, text: record.error ?? '没有回答', at: now(), error: true}].slice(-SUBAGENT_LIMITS.turns);
    } catch (error) {
      record.status = record.status === 'stopping' ? 'stopped' : 'failed';
      record.error = redact((error as Error).message);
      if (source.kind === 'reply') record.turns = [...(record.turns ?? []), {role: 'assistant' as const, text: record.error, at: now(), error: true}].slice(-SUBAGENT_LIMITS.turns);
    } finally {
      record.completedAt = now();
      if ((record.status as string) === 'stopping' || record.status === 'running') record.status = 'stopped';
      record.activity = undefined;
    }
  }

  private async reap(live: Live) {
    try { await live.adapter.stop(); } catch {}
    try { await live.adapter.dispose?.(); } catch {}
    await Promise.all(live.children.map(child => stopOwned(child, 2000).catch(() => {})));
    this.live.delete(live.record.id);
  }

  async stop(id: string, reason = '已停止', sessionId?: string) {
    const live = this.live.get(id);
    if (sessionId && live && live.record.parentSessionId !== sessionId) throw Error('只能停止自己派出的子代理');
    if (!live || live.finished) {
      const record = this.host.store.get<SubagentRecord>('subagents', id);
      if (!record) throw Error('子代理不存在');
      return {id, status: record.status};
    }
    if (live.record.status === 'running') {
      live.record.status = 'stopping'; live.record.error = reason; live.record.activity = '正在停止';
      this.save(live.record, true);
      try { await live.adapter.stop(); } catch {}
      await Promise.all(live.children.map(child => stopOwned(child, 2000).catch(() => {})));
    }
    await Promise.race([live.done, new Promise(resolve => setTimeout(resolve, 5000))]);
    return {id, status: live.record.status};
  }

  /** Stops every subagent of a run, for a stopped or finished main turn. */
  async stopRun(runId: string, reason: string) {
    await Promise.all([...this.live.values()].filter(l => l.record.parentRunId === runId && !l.finished).map(l => this.stop(l.record.id, reason)));
  }
  async close() { await Promise.all([...this.live.keys()].map(id => this.stop(id, '应用正在退出'))); }

  async wait(sessionId: string, args: any, signal?: AbortSignal) {
    const parent = this.parent(sessionId);
    if (!parent) throw Error('当前任务已结束');
    const ids: string[] = Array.isArray(args?.ids) && args.ids.length ? args.ids.map(String)
      : this.list(parent.ctx.run.id).filter(r => subagentActive(r.status) || !r.delivered).map(r => r.id);
    const records = () => ids.map(id => this.live.get(id)?.record ?? this.host.store.get<SubagentRecord>('subagents', id));
    const unknown = ids.filter((id, i) => { const r = records()[i]; return !r || r.parentSessionId !== sessionId; });
    if (unknown.length) throw Error(`不是本会话派出的子代理：${unknown.join('、')}`);
    if (!ids.length) return {subagents: [], note: '没有待取回的子代理'};
    const cap = subagentWaitCap(parent.ctx.run.provider, this.host.store.get<AcpExecutor>('executors', parent.ctx.run.provider)?.catalogId), seconds = Math.max(0, Math.min(cap, Number(args?.seconds ?? cap) || 0));
    const settled = () => { const list = records(); return args?.any ? list.some(r => r && !subagentActive(r.status)) : list.every(r => r && !subagentActive(r.status)); };
    if (!settled() && seconds > 0) await new Promise<void>(resolve => {
      const finish = () => { clearTimeout(timer); this.waiters.delete(check); signal?.removeEventListener('abort', finish); resolve(); };
      const check = () => { if (settled()) finish(); };
      const timer = setTimeout(finish, seconds * 1000);
      this.waiters.add(check); signal?.addEventListener('abort', finish, {once: true});
    });
    const result = records().map(r => {
      const record = r!;
      if (!subagentActive(record.status) && !record.delivered) {
        record.delivered = true;
        const live = this.live.get(record.id);
        if (live) live.record.delivered = true;
        this.host.store.put('subagents', record.id, {...this.host.store.get<SubagentRecord>('subagents', record.id) ?? record, delivered: true});
      }
      return subagentActive(record.status)
        ? {id: record.id, index: record.index, title: record.title, status: 'running', activity: record.activity}
        : {id: record.id, index: record.index, title: record.title, status: record.status, executor: record.provider, model: record.model, effort: record.effort, ...(record.result ? {result: record.result} : {}), ...(record.error && record.status !== 'completed' ? {error: record.error} : {})};
    });
    this.host.broadcast();
    const running = result.filter(r => r.status === 'running').length;
    return {subagents: result, ...(running ? {note: `${running} 个子代理仍在运行，可再次调用 subagent_wait 继续等待`} : {})};
  }
}
