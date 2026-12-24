import {createRoot} from 'react-dom/client';
import {CollabView} from '../../src/renderer/collab';
import {TeamProvider, makeTeam} from '../../src/renderer/members';
import type {MemberProfile, Snapshot} from '../../src/shared/types';
import '../../src/renderer/styles.css';

const capabilities = {steer: false, cancel: 'native', streaming: true, write: true, history: true};
const members = [
  {id: 'm-lead', name: '指挥甲', executor: 'codex', color: '#336699', motto: ''},
  {id: 'm-help', name: '助手乙', executor: 'claude', color: '#aa5533', motto: ''},
  {id: 'm-chat', name: '闲聊丙', executor: 'deepseek', color: '#669944', motto: ''},
  {id: 'm-off', name: '离线丁', executor: 'dsh', color: '#886644', motto: ''},
] as MemberProfile[];
const at = new Date(Date.now() - 60000).toISOString();
const empty = location.search.includes('empty');
const snapshot = {
  backendReady: true, members, removedMembers: [],
  providers: [
    {id: 'codex', name: 'Codex', available: true, auth: 'subscription', detail: '', capabilities},
    {id: 'claude', name: 'Claude', available: true, auth: 'subscription', detail: '', capabilities},
    {id: 'dsh', name: 'DSH', available: false, auth: 'none', detail: '', capabilities},
    {id: 'deepseek', name: 'DeepSeek', available: true, auth: 'api', detail: '', capabilities},
  ],
  executors: [], projects: [],
  sessions: empty ? [] : [{id: 's-collab', projectId: 'p', provider: 'codex', memberId: 'm-lead', title: '接口重构合作', createdAt: at, updatedAt: at, revision: 1, writeMode: true, subagentExecutors: ['claude', 'dsh']}],
  runs: empty ? [] : [{id: 'r-main', sessionId: 's-collab', provider: 'codex', status: 'running', createdAt: at, updatedAt: at}],
  subagents: empty ? [] : [
    {id: 'a1', index: 1, parentRunId: 'r-main', parentSessionId: 's-collab', provider: 'claude', executorName: 'Claude', title: '检索', task: 't', write: false, status: 'running', createdAt: at, updatedAt: at, entries: []},
    {id: 'a2', index: 2, parentRunId: 'r-main', parentSessionId: 's-collab', provider: 'codex', title: '核对', task: 't', write: false, status: 'completed', createdAt: at, updatedAt: at, entries: []},
  ],
} as unknown as Snapshot;
const calls: any[] = [];
(window as any).collabCalls = calls;
const invoke: any = async (method: string, params: unknown) => { calls.push({method, params}); return method === 'collab.start' ? {sessionId: 's-new', threadId: 'desk-topic-s-new', roomId: 'desk:m-lead'} : {}; };
createRoot(document.getElementById('root')!).render(<TeamProvider value={makeTeam(members)}>
  <div style={{height: '100vh', display: 'flex'}}><CollabView snapshot={snapshot} invoke={invoke}/></div>
</TeamProvider>);
