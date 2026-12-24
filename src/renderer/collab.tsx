import {t} from './i18n';
import {useEffect, useRef, useState, useSyncExternalStore} from 'react';
import {ArrowLeft, Check, ChevronRight, Network, Plus} from 'lucide-react';
import type {ProviderId, Session, Snapshot} from '../shared/types';
import {subagentActive, subagentCapable, subagentSignedIn} from '../shared/subagents';
import {Avatar, memberIdOf, useTeam} from './members';
import {RoomHeader} from './room-header';
import {RoomView} from './room';
import {collabRoomId} from '../shared/member-workspaces';
import type {Invoke} from './ui';
import './collab.css';

/** The collaboration open on the 合作 page. It outlives the page, so returning shows the same conversation, and the
 *  tool sidebar (任务管理, 侧边对话) reads it as the conversation on screen. */
let openCollab: string | undefined;
const listeners = new Set<() => void>();
const setOpenCollab = (id?: string) => { if (openCollab === id) return; openCollab = id; for (const listen of listeners) listen(); };
const subscribe = (listen: () => void) => { listeners.add(listen); return () => { listeners.delete(listen); }; };
export const useOpenCollab = () => useSyncExternalStore(subscribe, () => openCollab);
/** Opens one collaboration on the 合作 page, from a notice or a search result; the page may not be showing yet. */
export function requestCollab(sessionId: string) { setOpenCollab(sessionId); }

/** 合作: the user names a commander and the signed-in executors it may send subagents to, then talks only with the
 *  commander here. Each collaboration is a topic in the commander's 合作 room, apart from its desk. */
export function CollabView({snapshot, invoke}: {snapshot: Snapshot; invoke: Invoke}) {
  const current = useOpenCollab();
  // A collaboration just started may reach the snapshot a moment after its reply.
  const [awaiting, setAwaiting] = useState<string>();
  const setCurrent = setOpenCollab;
  const open = current ? snapshot.sessions.find(s => s.id === current) : undefined;
  useEffect(() => {
    if (open && awaiting === current) setAwaiting(undefined);
    // A collaboration deleted from the desk leaves the conversation view.
    else if (current && !open && awaiting !== current && snapshot.backendReady) setCurrent(undefined);
  }, [current, !!open, awaiting, snapshot.backendReady]);
  if (current && (open || awaiting === current))
    return <CollabChat key={current} session={open} snapshot={snapshot} invoke={invoke} onBack={() => setCurrent(undefined)}/>;
  return <CollabSetup snapshot={snapshot} invoke={invoke} onOpen={(id, fresh) => { if (fresh) setAwaiting(id); setCurrent(id); }}/>;
}

const executorLabel = (snapshot: Snapshot, id: string) => snapshot.providers.find(p => p.id === id)?.name ?? snapshot.executors?.find(e => e.id === id)?.name ?? id;

function CollabSetup({snapshot, invoke, onOpen}: {snapshot: Snapshot; invoke: Invoke; onOpen: (sessionId: string, fresh?: boolean) => void}) {
  const team = useTeam();
  const catalog = (id: string) => snapshot.executors?.find(e => e.id === id)?.catalogId;
  const info = (id: string) => snapshot.providers.find(p => p.id === id);
  /** Executors that can run subagents, signed in first. */
  const executors = snapshot.providers.filter(p => subagentCapable(p.id, catalog(p.id)))
    .map(p => ({id: p.id, name: p.name, signedIn: subagentSignedIn(p)}))
    .sort((a, b) => Number(b.signedIn) - Number(a.signedIn));
  const commanders = team.members.map(member => {
    const executor = member.card.executor as string, capable = subagentCapable(executor, catalog(executor)), signedIn = subagentSignedIn(info(executor));
    return {member, executor, ready: capable && signedIn, reason: !capable ? t("这个执行端还不能派出子代理") : !signedIn ? t("执行端未登录或不可用") : ''};
  });
  const [leader, setLeader] = useState(() => commanders.find(c => c.ready)?.member.id ?? '');
  const [picked, setPicked] = useState<string[]>([]);
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const lead = commanders.find(c => c.member.id === leader);
  const choices = executors.filter(e => e.id !== lead?.executor);
  const chosen = picked.filter(id => choices.some(c => c.id === id && c.signedIn));
  const toggle = (id: string) => setPicked(old => old.includes(id) ? old.filter(x => x !== id) : [...old, id]);

  async function start() {
    if (!lead?.ready || !chosen.length) return;
    setBusy(true); setError('');
    try {
      const result = await invoke<{sessionId: string}>('collab.start', {memberId: lead.member.id, executors: chosen, title: title.trim()}, t("合作已开始，现在只和总指挥对话。"));
      setTitle('');
      onOpen(result.sessionId, true);
    } catch (cause) { setError((cause as Error).message); } finally { setBusy(false); }
  }

  const sessions = snapshot.sessions.filter(s => s.subagentExecutors?.length && !s.archived && !s.restoredHistoryOnly)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const runOf = (session: Session) => snapshot.runs.filter(run => run.sessionId === session.id);
  const workers = (session: Session) => {
    const runs = new Set(runOf(session).map(run => run.id));
    return (snapshot.subagents ?? []).filter(r => runs.has(r.parentRunId));
  };
  async function adjust(session: Session, id: string) {
    const current = session.subagentExecutors ?? [];
    const next = current.includes(id as ProviderId) ? current.filter(x => x !== id) : [...current, id];
    if (!next.length) return;
    try { await invoke('session.subagentExecutors', {sessionId: session.id, executors: next}, t("可调用的执行端已更新，下一轮生效。")); } catch {}
  }

  return <main className="collab-page" aria-label={t("合作")}>
    <RoomHeader toolbar className="collab-top"><header className="room-head"><div className="room-identity"><span className="room-icon"><Network size={20}/></span><div className="room-title"><h1>{t("合作")}</h1><p>{t("指定一位总指挥，由它拆分任务，派给你选的执行端的子代理完成。")}</p></div></div></header></RoomHeader>
    <div className="collab-body">
      <section className="collab-card" aria-label={t("新合作")}>
        <h2>{t("新合作")}</h2>
        <div className="collab-field"><span className="collab-label">{t("总指挥")}</span>
          <div className="collab-options" role="radiogroup" aria-label={t("总指挥")}>
            {commanders.length ? commanders.map(({member, executor, ready, reason}) =>
              <button key={member.id} type="button" role="radio" aria-checked={leader === member.id} disabled={!ready || busy}
                className={'collab-option glass-content-action' + (leader === member.id ? ' selected' : '')} title={reason || t("{0} · {1}", member.name, executorLabel(snapshot, executor))}
                onClick={() => setLeader(member.id)}>
                <Avatar member={member} size={22} ring={false}/><strong>{member.name}</strong>
              </button>) : <p className="collab-empty">{t("还没有成员，请先在设置里添加。")}</p>}
          </div>
          <small className="collab-note">{t("总指挥只负责交接需求和派发任务，自己用最低思考程度；每个子代理用什么模型和思考程度，由它按任务决定。")}</small>
        </div>
        <div className="collab-field"><span className="collab-label">{t("可调用的执行端")}</span>
          <div className="collab-options" role="group" aria-label={t("可调用的执行端")}>
            {choices.length ? choices.map(e =>
              <button key={e.id} type="button" aria-pressed={chosen.includes(e.id)} disabled={!e.signedIn || busy}
                className={'collab-option collab-executor glass-content-action' + (chosen.includes(e.id) ? ' selected' : '')}
                title={e.signedIn ? t("允许总指挥把子任务派给 {0}", e.name) : t("{0} 未登录或不可用", e.name)} onClick={() => toggle(e.id)}>
                <span className="collab-check" aria-hidden="true">{chosen.includes(e.id) && <Check size={12}/>}</span>
                <span><strong>{e.name}</strong><small>{e.signedIn ? t("已登录") : t("未登录")}</small></span>
              </button>) : <p className="collab-empty">{t("没有其他已连接的执行端。在设置的“连接与版本”里添加后，就能在这里勾选。")}</p>}
          </div>
          <small className="collab-note">{t("总指挥自己的执行端始终可用；子代理只收到总指挥写的任务，不带人物设定。")}</small>
        </div>
        <label className="collab-field"><span className="collab-label">{t("话题名称")}</span>
          <input className="collab-title" value={title} maxLength={80} placeholder={t("合作")} disabled={busy} onChange={e => setTitle(e.target.value)}/>
        </label>
        {error && <p className="collab-error" role="alert">{error}</p>}
        <div className="collab-actions">
          <button type="button" className="button small primary" disabled={busy || !lead?.ready || !chosen.length} onClick={() => void start()}>
            <Plus size={14} aria-hidden="true"/>{busy ? t("正在开始…") : t("开始合作")}</button>
          {!chosen.length && lead?.ready && <small>{t("至少选择一个可调用的执行端")}</small>}
        </div>
      </section>

      <section className="collab-card" aria-label={t("合作记录")}>
        <h2>{t("合作记录")}</h2>
        {sessions.length ? <ul className="collab-list">{sessions.map(session => {
          const member = team.ofSession(session), list = workers(session), running = list.filter(r => subagentActive(r.status)).length;
          const busyNow = runOf(session).some(run => run.status === 'running' || run.status === 'queued');
          return <li key={session.id} className="collab-row">
            <button type="button" className="collab-row-main glass-content-action" onClick={() => onOpen(session.id)} title={t("继续和总指挥 {0} 对话", member.name)}>
              <Avatar member={member} size={26} ring={false}/>
              <span className="collab-row-text"><strong>{session.title}</strong>
                <small>{t("总指挥：{0}", member.name)} · {busyNow ? t("进行中") : t("空闲")} · {running ? t("{0} 个子代理运行中", running) : t("共 {0} 个子代理", list.length)}</small></span>
              <ChevronRight size={16} aria-hidden="true"/>
            </button>
            <div className="collab-row-executors" aria-label={t("可调用的执行端")}>
              {executors.filter(e => e.id !== session.provider).map(e => {
                const on = session.subagentExecutors!.includes(e.id);
                return <button key={e.id} type="button" aria-pressed={on} className={'collab-chip' + (on ? ' selected' : '') + (e.signedIn ? '' : ' offline')}
                  disabled={on && session.subagentExecutors!.length === 1}
                  title={on ? (session.subagentExecutors!.length === 1 ? t("至少保留一个可调用的执行端") : t("不再允许调用 {0}", e.name)) : t("允许调用 {0}", e.name)}
                  onClick={() => void adjust(session, e.id)}>{e.name}{!e.signedIn && on ? t("（未登录）") : ''}</button>;
              })}
            </div>
          </li>;
        })}</ul> : <p className="collab-empty">{t("还没有合作。选好总指挥和执行端后开始第一次合作。")}</p>}
      </section>
    </div>
  </main>;
}

/** The conversation with the commander alone. It lives in the commander's 合作 room, apart from its desk: this view
 *  makes the collaboration current in that room, then shows the room without its topic bar. */
function CollabChat({session, snapshot, invoke, onBack}: {session?: Session; snapshot: Snapshot; invoke: Invoke; onBack: () => void}) {
  const team = useTeam();
  const member = session ? team.ofSession(session) : undefined, memberId = session ? memberIdOf(session) : '';
  const roomId = collabRoomId(memberId), threadId = session ? `desk-topic-${session.id}` : '';
  const room = snapshot.rooms?.find(r => r.roomId === roomId);
  const aligned = !!session && room?.currentThreadId === threadId;
  const [error, setError] = useState('');
  const tried = useRef<string | undefined>(undefined);
  async function align() {
    if (!session) return;
    setError('');
    try { await invoke('collab.open', {sessionId: session.id}); } catch (cause) { setError((cause as Error).message); }
  }
  // Re-align once each time the room shows another topic (another collaboration of the same commander was opened).
  useEffect(() => {
    if (!session || aligned) return;
    const from = room?.currentThreadId ?? 'none';
    if (tried.current === from) return;
    tried.current = from; void align();
  }, [session?.id, aligned, room?.currentThreadId]);

  const executors = session ? [session.provider, ...(session.subagentExecutors ?? [])] : [];
  const subbar = <div className="collab-chat-bar">
    <button type="button" className="button small quiet" onClick={onBack}><ArrowLeft size={14} aria-hidden="true"/>{t("合作列表")}</button>
    <span className="collab-chat-crew" aria-label={t("可派发的执行端")}>{t("可派发：")}{executors.map((id, index) =>
      <span key={id} className="collab-chip selected">{executorLabel(snapshot, id)}{index === 0 ? t("（总指挥）") : ''}</span>)}</span>
  </div>;
  return <main className="collab-page collab-chat-page" aria-label={t("合作对话")}>
    {aligned && session && member
      ? <RoomView key={threadId} snapshot={snapshot} invoke={invoke} roomId={roomId}
          personal={{kind: 'desk', memberId, title: t("合作 · {0}", session.title), hint: t("只和总指挥 {0} 对话：它交接需求、派发任务，具体工作由子代理完成。", member.name), subbar}}/>
      : <div className="collab-switching" role="status">
          {error ? <p className="collab-error">{error}</p> : <p>{t("正在打开和总指挥的对话…")}</p>}
          <div className="collab-actions">{error && <button type="button" className="button small primary" onClick={() => void align()}>{t("重试")}</button>}<button type="button" className="button small quiet" onClick={onBack}><ArrowLeft size={14} aria-hidden="true"/>{t("合作列表")}</button></div>
        </div>}
  </main>;
}
