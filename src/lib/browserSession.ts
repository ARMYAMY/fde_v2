// One immutable identity per loaded document. A real session change starts a fresh
// document, so old React callbacks, forms and query caches cannot attach to the next user.
export interface SessionUser {
  id: number;
  username: string;
  displayName: string | null;
  role: string;
  passwordChangeOnly?: boolean;
}
interface Session {
  epoch: string;
  user: SessionUser | null;
  token: string;
  migrated?: boolean;
}
interface RecordState {
  session: Session;
  loginAttempt: string | null;
}

const notification = 'fde:session-change';
const lifetime = new AbortController();
let pinned: Session;
let database: IDBDatabase;
let leaving = false;

function newId() {
  return Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('');
}

function initialState(): RecordState {
  const token = localStorage.getItem('ai_fde_token');
  let user: SessionUser | null = null;
  try { user = JSON.parse(localStorage.getItem('ai_fde_user') || 'null'); } catch { /* old incomplete session */ }
  const valid = !!token && !!user && Number.isInteger(user.id) && typeof user.username === 'string';
  return { session: { epoch: newId(), user: valid ? user : null, token: valid ? token! : '', migrated: valid }, loginAttempt: null };
}

// IndexedDB serializes read/compare/write across tabs, including on the existing HTTP origin.
function state(update?: (value: RecordState) => RecordState): Promise<RecordState> {
  return new Promise((resolve, reject) => {
    const tx = database.transaction('auth', update ? 'readwrite' : 'readonly');
    const store = tx.objectStore('auth');
    const read = store.get('current');
    let value: RecordState;
    let problem: unknown;
    read.onsuccess = () => {
      try {
        value = read.result ?? initialState();
        if (update) {
          const next = update(value);
          if (!read.result || next !== value) store.put(next, 'current');
          value = next;
        }
      } catch (error) { problem = error; tx.abort(); }
    };
    tx.oncomplete = () => resolve(value);
    tx.onabort = () => reject(problem ?? tx.error ?? new Error('无法读取登录状态'));
  });
}

function go(session: Session, message?: 'passwordChanged' | 'sessionChanged') {
  if (leaving) return;
  leaving = true;
  lifetime.abort();
  const path = !session.user ? '/login' : session.user.passwordChangeOnly ? '/account' : '/customers';
  // Commit the route and the new document together. A hash-only change followed by
  // reload briefly exposes the new route to the old document's authorization guard.
  const url = new URL(window.location.href);
  const marker = newId();
  url.searchParams.set('_fde_transition', marker);
  url.hash = path;
  sessionStorage.setItem('fde:arrival', JSON.stringify({marker, epoch:session.epoch, message}));
  window.location.replace(url.href);
}

function checkLegacy(s: RecordState): RecordState {
  if (s.session.migrated && localStorage.getItem('ai_fde_token') !== s.session.token) {
    return { session: {epoch:newId(), user:null, token:''}, loginAttempt:null };
  }
  return s;
}

function retireLegacy() {
  if (pinned.migrated && localStorage.getItem('ai_fde_token') === pinned.token) {
    localStorage.removeItem('ai_fde_token');
    localStorage.removeItem('ai_fde_user');
  }
}

async function synchronize() {
  const current = (await state(pinned.migrated ? checkLegacy : undefined)).session;
  if (current.epoch !== pinned.epoch) go(current, current.user ? 'sessionChanged' : undefined);
}

export async function initializeSession() {
  database = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open('fde-browser-session', 1);
    open.onupgradeneeded = () => open.result.createObjectStore('auth');
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  pinned = (await state(checkLegacy)).session;
  const url = new URL(window.location.href);
  if (url.searchParams.has('_fde_transition')) {
    const marker = url.searchParams.get('_fde_transition');
    const arrival = JSON.parse(sessionStorage.getItem('fde:arrival') || 'null');
    const message = arrival?.marker === marker && arrival.epoch === pinned.epoch ? arrival.message : null;
    sessionStorage.removeItem('fde:arrival');
    url.searchParams.delete('_fde_transition');
    history.replaceState({usr:message ? { [message]:true } : null}, '', url);
  }
  window.addEventListener('storage', e => {
    if (e.key === notification || e.key === null || (pinned.migrated && e.key === 'ai_fde_token')) void synchronize();
  });
  window.addEventListener('focus', () => void synchronize());
  window.addEventListener('pageshow', () => void synchronize());
  document.addEventListener('visibilitychange', () => { if (!document.hidden) void synchronize(); });
  await synchronize();
  return !leaving;
}

export function session() { return pinned; }
export const sessionSignal = lifetime.signal;

export async function assertCurrentSession() {
  if (leaving) throw new DOMException('登录状态已变化', 'AbortError');
  await synchronize();
  if (leaving) throw new DOMException('登录状态已变化', 'AbortError');
}

export async function beginLogin() {
  const attempt = newId();
  await state(s => {
    if (s.session.epoch !== pinned.epoch || leaving) throw new Error('登录状态已变化，请重试');
    return { ...s, loginAttempt: attempt };
  });
  return attempt;
}

export async function finishLogin(attempt: string, token: string, user: SessionUser) {
  const result = await state(s => {
    if (s.loginAttempt !== attempt || s.session.epoch !== pinned.epoch) throw new Error('已有更新的登录操作');
    return { session: {epoch: attempt, token, user}, loginAttempt: null };
  });
  retireLegacy();
  localStorage.setItem(notification, result.session.epoch);
  go(result.session);
}

export async function endSession(message?: 'passwordChanged') {
  const epoch = newId();
  const result = await state(s => s.session.epoch === pinned.epoch
    ? { session: {epoch, user:null, token:''}, loginAttempt:null } : s);
  if (result.session.epoch === epoch) {
    retireLegacy();
    localStorage.setItem(notification, epoch);
    go(result.session, message);
  } else go(result.session, 'sessionChanged');
}

// Called for business RPC batches and project files. The identity is fixed before
// batching, throughout body consumption, and for every step of a multi-file queue.
export async function sessionFetch(input: RequestInfo | URL, init: RequestInit = {}) {
  await assertCurrentSession();
  const headers = new Headers(init.headers);
  if (pinned.token) headers.set('Authorization', 'Bearer ' + pinned.token);
  const signal = init.signal ? AbortSignal.any([init.signal, sessionSignal]) : sessionSignal;
  const response = await fetch(input, { ...init, headers, signal });
  await assertCurrentSession();
  if (response.status === 401 && pinned.token) await endSession();
  return response;
}
