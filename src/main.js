import './styles.css';
import { icons } from './icons.js';
import { isFirebaseConfigured } from './firebase-config.js';
import {
  initStorage,
  subscribe,
  getUser,
  getRecord,
  getSyncState,
  saveChallengeResult,
  saveDraftAnswers,
  loadDraftAnswers,
  clearDraftAnswers,
  signInWithGoogle,
  signInWithEmail,
  signUpWithEmail,
  requestPasswordReset,
  signOutUser,
  resolveGuestMerge,
  exportProgressJson,
  importProgressJson,
  resetAllProgressToZero,
  mapAuthError,
} from './storage.js';

const LETTERS = ['A', 'B', 'C'];
const PAGE_SIZE = 30;
const MAX_BACKUP_BYTES = 512 * 1024;

const state = {
  index: [],
  challengeCache: new Map(),
  loadingData: true,
  loadError: null,

  // View state: 'home' | 'practice' | 'feedback'
  view: 'home',
  currentChallenge: null,
  answers: {},          // { 23: 'A', ... }
  lastResult: null,     // { score, total, answers, completedAt }
  copyFallbackText: '',
  resolvedLangMode: 'both', // 'both' | 'en' | 'es'

  // Home state
  filter: 'pending',    // 'pending' | 'completed' | 'errors' | 'all'
  search: '',
  visibleCount: PAGE_SIZE,

  // UI state
  theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  authTab: 'login',     // 'login' | 'signup' | 'forgot'
  authBusy: false,
  authMessage: null,    // { type: 'error' | 'success', text: string, showOpenInBrowser?: boolean }
  showPassword: false,
  lastUid: null,
  toastTimer: null,
};

const appEl = document.getElementById('app');

let contentRootEl = null;
let modalRootEl = null;
let accountDialogEl = null;
let resetDialogEl = null;
let mergeDialogEl = null;
let activeDialogType = null; // 'account' | 'reset' | 'merge' | null
let lastRenderedAccountKey = '';
let ariaAnnouncerEl = null;
let ariaAnnounceTimer = null;

/* ==========================================================================
   Helpers
   ========================================================================== */

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDate(iso) {
  if (!iso) return '';
  try {
    return new Intl.DateTimeFormat('es-MX', {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
    }).format(new Date(iso));
  } catch {
    return '';
  }
}

function showToast(msg) {
  let toast = document.getElementById('app-toast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'app-toast';
    toast.className = 'toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    document.body.appendChild(toast);
  }
  toast.textContent = msg;
  toast.classList.add('show');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => toast.classList.remove('show'), 2800);
}

function setTheme(theme) {
  state.theme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = state.theme;
  const meta = document.getElementById('meta-theme-color');
  if (meta) meta.content = state.theme === 'dark' ? '#111315' : '#F8F6F1';
  try {
    localStorage.setItem('exaver2_theme', state.theme);
  } catch {}
  renderContent();
}

function isCompleted(id) {
  return getRecord(id)?.status === 'completed';
}

function hasErrors(id) {
  const rec = getRecord(id);
  return rec?.status === 'completed' && (rec.score ?? 8) < (rec.total ?? 8);
}

function getNextPendingItem() {
  return state.index.find((item) => !isCompleted(item.id)) || state.index[0] || null;
}

function getStats() {
  const total = state.index.length;
  let completed = 0;
  let perfect = 0;
  let withErrors = 0;
  let scoreSum = 0;
  let possibleSum = 0;

  for (const item of state.index) {
    const rec = getRecord(item.id);
    if (rec?.status === 'completed') {
      completed++;
      const s = rec.score ?? 0;
      const t = rec.total ?? 8;
      scoreSum += s;
      possibleSum += t;
      if (s === t) perfect++;
      else withErrors++;
    }
  }

  const pending = total - completed;
  const pctDone = total ? Math.round((completed / total) * 100) : 0;
  const avgPct = possibleSum ? Math.round((scoreSum / possibleSum) * 100) : 0;
  const avgScore = completed ? (scoreSum / completed).toFixed(1) : '—';

  return { total, completed, pending, perfect, withErrors, pctDone, avgPct, avgScore };
}

function getFilteredItems() {
  const q = state.search.trim().toLowerCase();
  return state.index.filter((item) => {
    const done = isCompleted(item.id);
    const err = hasErrors(item.id);
    if (state.filter === 'pending' && done) return false;
    if (state.filter === 'completed' && !done) return false;
    if (state.filter === 'errors' && !err) return false;
    if (q) {
      const hay = `${item.id} reto ${item.id} ${item.title.toLowerCase()} ${item.format}`;
      return hay.includes(q);
    }
    return true;
  });
}

function getPlainTextAnswers(challenge, answers) {
  const lines = [`Mis respuestas — reto ${challenge.id} EXAVER 2 (tres opciones):`];
  for (const q of challenge.questions) {
    const chosen = answers[String(q.number)];
    if (chosen) {
      const idx = LETTERS.indexOf(chosen);
      const word = idx >= 0 ? q.options[idx] : '';
      lines.push(`${q.number}. ${chosen} — ${word}`);
    } else {
      lines.push(`${q.number}. [sin responder]`);
    }
  }
  return lines.join('\n');
}

function optionNeedsStacked(options) {
  const maxLen = Math.max(...options.map((o) => o.length));
  const totalLen = options.reduce((acc, o) => acc + o.length, 0);
  return maxLen >= 11 || totalLen >= 25;
}

function summarizeBrief(q) {
  const keyIdx = LETTERS.indexOf(q.key);
  const keyExp = q.explanations[keyIdx] || '';
  const firstSentence = keyExp.split(/(?<=[.!?])\s+/)[0] || keyExp;
  const others = LETTERS.filter((l) => l !== q.key).map((l) => {
    const idx = LETTERS.indexOf(l);
    return `${l} (${q.options[idx]})`;
  });
  return `${firstSentence} Se descartan ${others.join(' y ')}.`;
}

function getUserChipLabel(user) {
  if (!user) return 'Local';
  const rawName = (user.displayName || '').trim();
  if (rawName && rawName !== 'Estudiante') {
    return rawName.split(/\s+/)[0].slice(0, 14);
  }
  if (user.email) {
    return user.email.split('@')[0].slice(0, 14);
  }
  return 'Cuenta';
}

function getUserInitials(user) {
  const name = (user?.displayName || user?.email || 'U').trim();
  const parts = name.split(/\s+/);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return name.slice(0, 2).toUpperCase();
}

function isEmbeddedFrame() {
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

/* ==========================================================================
   Dialog Light-Dismiss Fallback & Accessible Form Validation Sync
   ========================================================================== */

function attachClosedByFallback(dialog) {
  if (!dialog || 'closedBy' in HTMLDialogElement.prototype) return;
  if (dialog.getAttribute('closedby') !== 'any') return;
  const outside = (e) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  let pressedOutside = false;
  dialog.addEventListener('pointerdown', (e) => {
    pressedOutside = outside(e);
  });
  dialog.addEventListener('pointerup', (e) => {
    if (pressedOutside && outside(e)) dialog.close();
  });
}

function ensureAriaAnnouncer() {
  if (ariaAnnouncerEl) return ariaAnnouncerEl;
  ariaAnnouncerEl = document.createElement('div');
  ariaAnnouncerEl.setAttribute('aria-live', 'polite');
  ariaAnnouncerEl.className = 'sr-only';
  document.body.appendChild(ariaAnnouncerEl);
  return ariaAnnouncerEl;
}

function initFormValidationA11y(form) {
  if (!form) return;
  const supportsUserInvalid = CSS.supports('selector(:user-invalid)');
  const dirtyState = new WeakMap();
  const announcer = ensureAriaAnnouncer();

  const linkError = (el, shown) => {
    const errorId = el.dataset.error;
    if (!errorId) return;
    const ids = (el.getAttribute('aria-describedby') || '')
      .split(/\s+/)
      .filter((id) => id && id !== errorId);
    if (shown) ids.push(errorId);
    if (ids.length) el.setAttribute('aria-describedby', ids.join(' '));
    else el.removeAttribute('aria-describedby');
  };

  const updateField = (el, announce = false) => {
    if (!el.matches?.('input')) return;
    const invalid = supportsUserInvalid
      ? el.matches(':user-invalid')
      : (() => {
          const st = dirtyState.get(el);
          if (!st || !(st.hasInteracted && st.hasBlurred)) return false;
          return !el.validity.valid;
        })();

    if (!supportsUserInvalid) {
      el.classList.toggle('user-invalid-fallback', invalid);
    }
    el.setAttribute('aria-invalid', invalid ? 'true' : 'false');
    linkError(el, invalid);

    if (invalid && announce && el.dataset.error) {
      const errNode = document.getElementById(el.dataset.error);
      if (errNode) {
        clearTimeout(ariaAnnounceTimer);
        announcer.textContent = '';
        ariaAnnounceTimer = setTimeout(() => {
          announcer.textContent = errNode.textContent.trim();
        }, 450);
      }
    }
  };

  form.querySelectorAll('input').forEach((el) => {
    el.setAttribute('aria-invalid', 'false');
  });

  form.addEventListener(
    'blur',
    (e) => {
      if (!e.target.matches?.('input')) return;
      const st = dirtyState.get(e.target) || { hasInteracted: false, hasBlurred: false };
      st.hasBlurred = true;
      dirtyState.set(e.target, st);
      updateField(e.target, true);
    },
    true
  );

  form.addEventListener('input', (e) => {
    if (!e.target.matches?.('input')) return;
    const st = dirtyState.get(e.target) || { hasInteracted: false, hasBlurred: false };
    st.hasInteracted = true;
    dirtyState.set(e.target, st);
    updateField(e.target, false);
  });

  form.addEventListener(
    'invalid',
    (e) => {
      if (!e.target.matches?.('input')) return;
      dirtyState.set(e.target, { hasInteracted: true, hasBlurred: true });
      updateField(e.target, false);
    },
    true
  );
}

/* ==========================================================================
   Data Loading & Routing
   ========================================================================== */

let masterBundlePromise = null;

function ensureMasterBundle() {
  if (!masterBundlePromise) {
    masterBundlePromise = fetch('./data/challenges.json')
      .then((res) => {
        if (!res.ok) throw new Error(`challenges.json HTTP ${res.status}`);
        return res.json();
      })
      .then((list) => {
        if (Array.isArray(list)) {
          for (const item of list) {
            state.challengeCache.set(Number(item.id), item);
          }
        }
        return state.challengeCache;
      })
      .catch(() => null);
  }
  return masterBundlePromise;
}

async function loadChallenge(id) {
  const num = Number(id);
  if (state.challengeCache.has(num)) return state.challengeCache.get(num);

  await ensureMasterBundle();
  if (state.challengeCache.has(num)) return state.challengeCache.get(num);

  const meta = state.index.find((i) => i.id === num);
  const file = meta?.file || `reto-${String(num).padStart(3, '0')}.json`;
  const res = await fetch(`./data/challenges/${file}`);
  if (!res.ok) throw new Error(`No se pudo cargar el reto ${num} (HTTP ${res.status})`);
  const data = await res.json();
  state.challengeCache.set(num, data);
  return data;
}

async function openChallenge(id, mode = 'practice') {
  state.copyFallbackText = '';
  try {
    const challenge = await loadChallenge(id);
    state.currentChallenge = challenge;

    if (mode === 'feedback') {
      const rec = getRecord(id);
      if (rec?.answers) {
        state.answers = { ...rec.answers };
        state.lastResult = computeResult(
          challenge,
          state.answers,
          rec.completedAt,
          rec.acceptedAlternatives || null
        );
        state.view = 'feedback';
        history.replaceState(null, '', `#/reto/${id}/feedback`);
        window.scrollTo({ top: 0, behavior: 'auto' });
        renderContent();
        return;
      }
    }

    state.answers = loadDraftAnswers(id);
    state.lastResult = null;
    state.view = 'practice';
    history.replaceState(null, '', `#/reto/${id}`);
    window.scrollTo({ top: 0, behavior: 'auto' });
    renderContent();
  } catch (e) {
    showToast(e.message || 'Error al cargar el reto');
  }
}

function goHome() {
  state.view = 'home';
  state.currentChallenge = null;
  state.answers = {};
  state.lastResult = null;
  state.copyFallbackText = '';
  history.replaceState(null, '', '#/');
  window.scrollTo({ top: 0, behavior: 'auto' });
  renderContent();
}

function computeResult(challenge, answers, completedAt, acceptedAlternatives = null) {
  let score = 0;
  const details = challenge.questions.map((q) => {
    const userChoice = answers[String(q.number)] || null;
    const isCorrect =
      userChoice === q.key ||
      Boolean(acceptedAlternatives && acceptedAlternatives[String(q.number)] === userChoice);
    if (isCorrect) score++;
    return {
      question: q,
      userChoice,
      isCorrect,
    };
  });
  return {
    score,
    total: challenge.questions.length,
    pct: Math.round((score / challenge.questions.length) * 100),
    details,
    completedAt: completedAt || new Date().toISOString(),
  };
}

async function handleRoute() {
  const hash = window.location.hash || '#/';
  const fbMatch = hash.match(/^#\/reto\/(\d+)\/feedback$/);
  const prMatch = hash.match(/^#\/reto\/(\d+)$/);
  if (fbMatch) {
    await openChallenge(Number(fbMatch[1]), 'feedback');
  } else if (prMatch) {
    await openChallenge(Number(prMatch[1]), 'practice');
  } else {
    state.view = 'home';
    renderContent();
  }
}

/* ==========================================================================
   Rendering: Header, Home, Practice, Feedback
   ========================================================================== */

function renderHeader() {
  const user = getUser();
  const syncState = getSyncState();
  const syncLabel = getUserChipLabel(user);
  const chipTitle = user
    ? `Cuenta: ${user.email || user.displayName} (${syncState.syncStatus === 'error' ? 'error de sincronización' : 'Cloud Firestore'})`
    : 'Modo Local — toca para iniciar sesión o gestionar respaldos';

  return `
    <header class="topbar">
      <div class="topbar-inner">
        <button class="brand-btn" id="btn-go-home" type="button" aria-label="Ir al inicio de EXAVER 2">
          ${icons.brand}
          <span class="brand-text">
            <span class="brand-name">EXAVER 2</span>
            <span class="brand-sub">Paper One · Part 5</span>
          </span>
        </button>
        <div class="topbar-actions">
          <button
            class="sync-chip"
            id="btn-open-sync"
            type="button"
            aria-label="${escapeHtml(chipTitle)}"
            title="${escapeHtml(chipTitle)}"
          >
            <span class="sync-dot ${user ? 'online' : ''}"></span>
            <span class="sync-label">${escapeHtml(syncLabel)}</span>
          </button>
          <button
            class="reset-chip"
            id="btn-open-reset-zero"
            type="button"
            aria-label="Resetear todos los ejercicios a cero"
            title="Resetear todo desde cero (0 de 181)"
          >
            ${icons.refresh}
            <span>Resetear</span>
          </button>
          <button
            class="icon-btn"
            id="btn-toggle-theme"
            type="button"
            aria-label="${state.theme === 'dark' ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'}"
            title="${state.theme === 'dark' ? 'Modo claro' : 'Modo oscuro'}"
          >
            ${state.theme === 'dark' ? icons.sun : icons.moon}
          </button>
        </div>
      </div>
    </header>
  `;
}

function renderHome() {
  const stats = getStats();
  const nextItem = getNextPendingItem();
  const filtered = getFilteredItems();
  const slice = filtered.slice(0, state.visibleCount);
  const remaining = filtered.length - slice.length;

  const nextLabel = nextItem
    ? isCompleted(nextItem.id)
      ? 'Repasar reto'
      : 'Siguiente reto pendiente'
    : 'Completado';

  return `
    <main class="main">
      <section class="card home-hero" aria-labelledby="hero-title">
        ${nextItem ? `
          <p class="hero-eyebrow">${nextLabel} · Reto ${nextItem.id}</p>
          <h1 class="hero-title" id="hero-title">${escapeHtml(nextItem.title)}</h1>
          <div class="hero-meta">
            <span class="meta-pill">Huecos 23–30</span>
            <span class="meta-pill">${nextItem.wordCount} palabras</span>
            <span class="meta-pill">${nextItem.format.toUpperCase()}</span>
          </div>
          <div class="hero-actions">
            <button class="btn btn-primary" type="button" data-open-reto="${nextItem.id}" id="btn-start-next">
              Comenzar reto ${nextItem.id} ${icons.arrowRight}
            </button>
            ${stats.withErrors > 0 ? `
              <button class="btn btn-secondary" type="button" id="btn-filter-errors-cta">
                Repasar con errores (${stats.withErrors})
              </button>
            ` : ''}
          </div>
        ` : `
          <h1 class="hero-title" id="hero-title">¡Todos los retos completados!</h1>
          <p class="hero-meta">Has terminado los ${stats.total} retos disponibles.</p>
        `}

        <div class="progress-block">
          <div class="progress-stats">
            <span class="progress-primary tabular">${stats.completed} de ${stats.total} completados</span>
            <span class="progress-secondary tabular">${stats.pctDone}% del total</span>
          </div>
          <div class="progress-track" role="progressbar" aria-valuenow="${stats.pctDone}" aria-valuemin="0" aria-valuemax="100">
            <div class="progress-fill" style="width: ${stats.pctDone}%"></div>
          </div>
          <div class="mini-stats-row">
            <div class="mini-stat">
              <span class="mini-stat-value tabular">${stats.avgScore}${stats.completed ? '/8' : ''}</span>
              <span class="mini-stat-label">${stats.completed ? `Promedio (${stats.avgPct}%)` : 'Promedio'}</span>
            </div>
            <div class="mini-stat">
              <span class="mini-stat-value tabular">${stats.perfect}</span>
              <span class="mini-stat-label">Perfectos</span>
            </div>
            <div class="mini-stat">
              <span class="mini-stat-value tabular">${stats.pending}</span>
              <span class="mini-stat-label">Pendientes</span>
            </div>
          </div>
        </div>
      </section>

      <section aria-label="Lista de retos">
        <div class="controls-bar">
          <div class="filter-tabs" role="tablist" aria-label="Filtrar retos">
            ${renderFilterTab('pending', 'Pendientes', stats.pending)}
            ${renderFilterTab('completed', 'Completados', stats.completed)}
            ${renderFilterTab('errors', 'Con errores', stats.withErrors)}
            ${renderFilterTab('all', 'Todos', stats.total)}
          </div>
          <div class="search-row">
            <div class="search-wrap">
              <span class="search-icon">${icons.search}</span>
              <input
                id="search-input"
                class="search-input"
                type="search"
                inputmode="search"
                placeholder="Buscar por número o título…"
                value="${escapeHtml(state.search)}"
                aria-label="Buscar retos por número o título"
              />
            </div>
          </div>
        </div>

        ${slice.length === 0 ? `
          <div class="card empty-state">
            <p style="margin:0 0 8px;font-weight:600;color:var(--ink)">Sin resultados</p>
            <p style="margin:0;font-size:0.86rem">Prueba otro filtro o borra el texto de búsqueda.</p>
          </div>
        ` : `
          <div class="challenge-list">
            ${slice.map((item, idx) => {
              let bridge = '';
              if (state.filter === 'pending' && !state.search.trim()) {
                const prevId = idx === 0 ? 0 : slice[idx - 1].id;
                if (item.id - prevId > 1) {
                  const fromId = prevId + 1;
                  const toId = item.id - 1;
                  const count = toId - fromId + 1;
                  bridge = `
                    <button class="completed-bridge" type="button" data-switch-filter="completed">
                      <span class="completed-bridge-main">
                        <span class="completed-bridge-icon" aria-hidden="true">${icons.check}</span>
                        <span>${count === 1
                          ? `Reto ${fromId} ya completado`
                          : `Retos ${fromId} al ${toId} ya completados (${count})`}</span>
                      </span>
                      <span class="completed-bridge-action">Ver completados →</span>
                    </button>
                  `;
                }
              }
              return `${bridge}${renderChallengeItem(item, nextItem?.id)}`;
            }).join('')}
          </div>
          ${remaining > 0 ? `
            <div class="list-more-wrap">
              <button class="btn btn-secondary" type="button" id="btn-show-more">
                Mostrar más (${remaining} restantes)
              </button>
            </div>
          ` : ''}
        `}
      </section>
    </main>
  `;
}

function renderFilterTab(key, label, count) {
  const active = state.filter === key;
  return `
    <button
      class="filter-tab ${active ? 'active' : ''}"
      type="button"
      role="tab"
      aria-selected="${active}"
      data-filter="${key}"
      id="filter-${key}"
    >
      <span>${label}</span>
      <span class="filter-count tabular">${count}</span>
    </button>
  `;
}

function renderChallengeItem(item, nextId) {
  const rec = getRecord(item.id);
  const done = rec?.status === 'completed';
  const perfect = done && rec.score === rec.total;
  const err = done && rec.score < rec.total;
  const isNext = item.id === nextId && !done;

  let itemClass = 'challenge-item';
  if (isNext) itemClass += ' is-next';
  else if (perfect) itemClass += ' is-perfect';
  else if (err) itemClass += ' is-errors';

  let badge = `<span class="status-badge pending">Pendiente</span>`;
  if (isNext) {
    badge = `<span class="status-badge next">Siguiente</span>`;
  } else if (perfect) {
    badge = `<span class="status-badge ok tabular">${rec.score}/${rec.total}</span>`;
  } else if (err) {
    badge = `<span class="status-badge errors tabular">${rec.score}/${rec.total}</span>`;
  }

  const dateText = rec?.completedAt ? formatDate(rec.completedAt) : '';

  return `
    <button class="${itemClass}" type="button" data-open-reto="${item.id}" id="reto-card-${item.id}">
      <div class="challenge-num tabular">${item.id}</div>
      <div class="challenge-body">
        <h2 class="challenge-title">${escapeHtml(item.title)}</h2>
        <div class="challenge-sub">
          <span class="format-tag">${item.format}</span>
          <span>${item.wordCount} pal.</span>
          ${dateText ? `<span>· ${escapeHtml(dateText)}</span>` : ''}
        </div>
      </div>
      ${badge}
    </button>
  `;
}

function renderArticleWithGaps(challenge, mode = 'practice') {
  const qMap = new Map(challenge.questions.map((q) => [q.number, q]));

  return challenge.paragraphs
    .map((para) => {
      const escaped = escapeHtml(para);
      const html = escaped.replace(/\[(2[3-9]|30)\]/g, (_, numStr) => {
        const q = qMap.get(Number(numStr));
        const chosen = state.answers[numStr] || null;
        const chosenIdx = chosen ? LETTERS.indexOf(chosen) : -1;
        const word = q && chosenIdx >= 0 ? q.options[chosenIdx] : '______';

        let cls = 'gap-btn';
        if (mode === 'practice') {
          if (chosen) cls += ' answered';
        } else {
          const rec = getRecord(challenge.id);
          const isOk =
            q &&
            (chosen === q.key ||
              Boolean(rec?.acceptedAlternatives && rec.acceptedAlternatives[numStr] === chosen));
          cls += isOk ? ' result-ok' : ' result-err';
        }

        const aria = chosen
          ? `Hueco ${numStr}: ${word}. Toca para ir a la pregunta ${numStr}`
          : `Hueco ${numStr} sin responder. Toca para ir a la pregunta ${numStr}`;

        return `<button type="button" class="${cls}" data-jump-q="${numStr}" data-gap-inline="${numStr}" aria-label="${escapeHtml(aria)}"><span class="gap-num tabular">(${numStr})</span><span class="gap-word">${escapeHtml(word)}</span></button>`;
      });
      return `<p>${html}</p>`;
    })
    .join('');
}

function renderPractice() {
  const ch = state.currentChallenge;
  const answeredCount = ch.questions.filter((q) => Boolean(state.answers[String(q.number)])).length;
  const pct = Math.round((answeredCount / 8) * 100);
  const rec = getRecord(ch.id);

  return `
    <main class="main with-sticky-bar">
      <div class="practice-nav">
        <button class="btn btn-ghost btn-sm" type="button" id="btn-back-home">
          ${icons.arrowLeft} Inicio
        </button>
        <span class="practice-progress-label tabular" id="practice-status-top" aria-live="polite">
          ${answeredCount} de 8 respondidas
        </span>
      </div>
      <div class="practice-progress-track">
        <div class="practice-progress-fill" id="practice-progress-fill" style="width:${pct}%"></div>
      </div>

      <article class="card article-card">
        <div class="article-meta">
          <span>Reto ${ch.id}</span>
          <span>·</span>
          <span>${ch.wordCount} palabras</span>
          ${rec?.status === 'completed' ? `<span>· Anterior: ${rec.score}/${rec.total}</span>` : ''}
        </div>
        <h1 class="article-title" lang="en">${escapeHtml(ch.title)}</h1>
        <p class="article-instructions">
          Lee el artículo y elige A, B o C para cada hueco (23–30). Tu elección se inserta automáticamente en el texto. No verás soluciones hasta pulsar <strong>Calificar respuestas</strong>.
        </p>
        ${rec?.answers ? `
          <div style="margin-bottom:14px">
            <button class="btn btn-secondary btn-sm" type="button" id="btn-view-last-feedback">
              Ver último resultado (${rec.score}/${rec.total})
            </button>
          </div>
        ` : ''}
        <div class="article-body" lang="en" id="article-live-body">
          ${renderArticleWithGaps(ch, 'practice')}
        </div>
      </article>

      <section class="options-section" aria-label="Opciones por hueco">
        <div class="section-heading">
          <h2 class="section-title">Elige tus respuestas</h2>
          <span class="section-hint">Toca un número en el texto para saltar</span>
        </div>
        <div class="q-list">
          ${ch.questions.map((q) => renderOptionRow(q)).join('')}
        </div>
      </section>

      ${state.copyFallbackText ? `
        <div class="copy-fallback" id="copy-fallback-box">
          <label for="copy-fallback-ta">Selecciona y copia tus respuestas:</label>
          <textarea id="copy-fallback-ta" readonly rows="10">${escapeHtml(state.copyFallbackText)}</textarea>
        </div>
      ` : ''}
    </main>

    <div class="sticky-action-bar">
      <div class="sticky-action-inner">
        <span class="sticky-count tabular" id="sticky-count">${answeredCount} de 8 respondidas</span>
        <button class="btn btn-secondary btn-sm" type="button" id="btn-copy-answers" title="Copiar respuestas en texto plano">
          ${icons.copy} <span>Copiar</span>
        </button>
        <button class="btn btn-primary" type="button" id="btn-grade">
          Calificar respuestas
        </button>
      </div>
    </div>
  `;
}

function renderOptionRow(q) {
  const numStr = String(q.number);
  const chosen = state.answers[numStr] || null;
  const chosenWord = chosen ? q.options[LETTERS.indexOf(chosen)] : '';
  const stacked = optionNeedsStacked(q.options);

  return `
    <div class="q-row ${chosen ? 'is-answered' : ''}" id="q-row-${numStr}" data-q-row="${numStr}">
      <div class="q-row-head">
        <span class="q-num-badge">
          <span class="q-num-circle tabular">${numStr}</span>
          Hueco ${numStr}
        </span>
        <span class="q-selected-preview" data-q-preview="${numStr}">
          ${chosen ? `${chosen} — ${escapeHtml(chosenWord)}` : ''}
        </span>
      </div>
      <div class="opt-grid ${stacked ? 'stacked' : ''}" role="radiogroup" aria-label="Opciones para hueco ${numStr}" lang="en">
        ${LETTERS.map((letter, idx) => {
          const word = q.options[idx];
          const sel = chosen === letter;
          return `
            <button
              type="button"
              class="opt-btn ${sel ? 'selected' : ''}"
              role="radio"
              aria-checked="${sel}"
              data-pick-q="${numStr}"
              data-pick-letter="${letter}"
              id="opt-${numStr}-${letter}"
            >
              <span class="opt-letter">${letter}</span>
              <span class="opt-word">${escapeHtml(word)}</span>
            </button>
          `;
        }).join('')}
      </div>
    </div>
  `;
}

function renderFeedback() {
  const ch = state.currentChallenge;
  const rec = getRecord(ch.id);
  const res = state.lastResult || computeResult(ch, state.answers, rec?.completedAt, rec?.acceptedAlternatives || null);
  const errorsCount = res.total - res.score;
  const nextItem = state.index.find((i) => i.id > ch.id && !isCompleted(i.id)) || getNextPendingItem();

  const radius = 34;
  const circ = 2 * Math.PI * radius;
  const offset = circ - (res.pct / 100) * circ;
  const ringClass = res.score === res.total ? 'perfect' : res.score >= 5 ? 'mid' : 'low';

  const verdict =
    res.score === 8
      ? '¡Excelente! Resultado perfecto.'
      : res.score >= 6
        ? 'Muy buen trabajo. Revisa los detalles abajo.'
        : res.score >= 4
          ? 'Buen intento. Repasa las tarjetas abiertas.'
          : 'Sigue practicando. Lee cada explicación con calma.';

  return `
    <main class="main">
      <div class="practice-nav">
        <button class="btn btn-ghost btn-sm" type="button" id="btn-back-home">
          ${icons.arrowLeft} Inicio
        </button>
        <span class="practice-progress-label">Reto ${ch.id} · Resultados</span>
      </div>

      <section class="card score-card" aria-labelledby="score-heading">
        <div class="score-header">
          <div class="score-ring-wrap">
            <svg class="score-ring-svg" viewBox="0 0 82 82" aria-hidden="true">
              <circle class="score-ring-bg" cx="41" cy="41" r="${radius}"></circle>
              <circle
                class="score-ring-fg ${ringClass}"
                cx="41"
                cy="41"
                r="${radius}"
                stroke-dasharray="${circ.toFixed(2)}"
                stroke-dashoffset="${offset.toFixed(2)}"
              ></circle>
            </svg>
            <div class="score-ring-center">
              <span class="score-big tabular">${res.score}/${res.total}</span>
              <span class="score-pct tabular">${res.pct}%</span>
            </div>
          </div>
          <div class="score-info">
            <h1 class="score-title" id="score-heading">${verdict}</h1>
            <p class="score-subtitle">${escapeHtml(ch.title)}</p>
            <div class="score-badges">
              <span class="status-badge ok tabular">${res.score} ${res.score === 1 ? 'acierto' : 'aciertos'}</span>
              <span class="status-badge ${errorsCount ? 'errors' : 'ok'} tabular">${errorsCount} ${errorsCount === 1 ? 'error' : 'errores'}</span>
            </div>
          </div>
        </div>

        <div class="q-strip" aria-label="Resumen por pregunta">
          ${res.details.map((d) => `
            <button
              type="button"
              class="q-strip-btn tabular ${d.isCorrect ? 'ok' : 'err'}"
              data-jump-fb="${d.question.number}"
              aria-label="Pregunta ${d.question.number}: ${d.isCorrect ? 'acierto' : 'error'}"
            >
              ${d.question.number}
            </button>
          `).join('')}
        </div>

        <div class="feedback-actions">
          <button class="btn btn-secondary btn-sm" type="button" id="btn-retry-reto">
            ${icons.refresh} Reintentar reto
          </button>
          ${nextItem && nextItem.id !== ch.id ? `
            <button class="btn btn-primary btn-sm" type="button" data-open-reto="${nextItem.id}" id="btn-next-reto">
              Siguiente (Reto ${nextItem.id}) ${icons.arrowRight}
            </button>
          ` : ''}
          <button class="btn btn-ghost btn-sm" type="button" id="btn-copy-answers">
            ${icons.copy} Copiar respuestas
          </button>
        </div>
      </section>

      ${state.copyFallbackText ? `
        <div class="copy-fallback" style="margin-bottom:18px" id="copy-fallback-box">
          <label for="copy-fallback-ta">Selecciona y copia tus respuestas:</label>
          <textarea id="copy-fallback-ta" readonly rows="10">${escapeHtml(state.copyFallbackText)}</textarea>
        </div>
      ` : ''}

      <section aria-label="Explicación pregunta por pregunta">
        <div class="section-heading">
          <h2 class="section-title">Análisis de huecos (23–30)</h2>
          <span class="section-hint">Errores abiertos · Aciertos plegados</span>
        </div>
        <div class="fb-list">
          ${res.details.map((d) => renderFeedbackCard(d)).join('')}
        </div>
      </section>

      <section class="card resolved-card" aria-labelledby="resolved-heading">
        <div class="resolved-head">
          <h2 class="section-title" id="resolved-heading">Artículo resuelto y traducción</h2>
          <div class="lang-toggle" role="group" aria-label="Modo de visualización">
            <button type="button" class="lang-toggle-btn ${state.resolvedLangMode === 'both' ? 'active' : ''}" data-lang-mode="both">EN + ES</button>
            <button type="button" class="lang-toggle-btn ${state.resolvedLangMode === 'en' ? 'active' : ''}" data-lang-mode="en">Inglés</button>
            <button type="button" class="lang-toggle-btn ${state.resolvedLangMode === 'es' ? 'active' : ''}" data-lang-mode="es">Español</button>
          </div>
        </div>
        <div>
          ${ch.completed_paragraphs.map((enP, idx) => {
            const esP = ch.translations[idx] || '';
            return `
              <div class="para-pair">
                ${state.resolvedLangMode !== 'es' ? `<p class="para-en" lang="en">${escapeHtml(enP)}</p>` : ''}
                ${state.resolvedLangMode !== 'en' ? `<p class="para-es" lang="es">${escapeHtml(esP)}</p>` : ''}
              </div>
            `;
          }).join('')}
        </div>
        ${ch.sources && ch.sources.length > 0 ? `
          <details class="sources-details">
            <summary>Fuentes consultadas (${ch.sources.length})</summary>
            <ul class="sources-list">
              ${ch.sources.map((s) => `
                <li>
                  ${s.url ? `<a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(s.title || s.url)}</a>` : escapeHtml(s.title)}
                </li>
              `).join('')}
            </ul>
          </details>
        ` : ''}
      </section>

      <div style="display:flex;justify-content:center;gap:10px;flex-wrap:wrap">
        <button class="btn btn-secondary" type="button" id="btn-back-home-bottom">
          ${icons.arrowLeft} Volver al inicio
        </button>
        ${nextItem && nextItem.id !== ch.id ? `
          <button class="btn btn-primary" type="button" data-open-reto="${nextItem.id}">
            Siguiente reto (${nextItem.id}) ${icons.arrowRight}
          </button>
        ` : ''}
      </div>
    </main>
  `;
}

function renderFeedbackCard({ question: q, userChoice, isCorrect }) {
  const keyIdx = LETTERS.indexOf(q.key);
  const keyWord = q.options[keyIdx];
  const userIdx = userChoice ? LETTERS.indexOf(userChoice) : -1;
  const userWord = userIdx >= 0 ? q.options[userIdx] : 'Sin responder';
  const acceptedAlt = isCorrect && userChoice && userChoice !== q.key;

  return `
    <details class="fb-card ${isCorrect ? 'is-ok' : 'is-err'}" id="fb-card-${q.number}" ${isCorrect ? '' : 'open'}>
      <summary class="fb-summary">
        <div class="fb-status-icon" aria-hidden="true">
          ${isCorrect ? icons.check : icons.x}
        </div>
        <div class="fb-summary-body">
          <div class="fb-summary-top">
            <span class="fb-qnum tabular">${q.number}.</span>
            ${isCorrect
              ? acceptedAlt
                ? `<span class="fb-correct-word">${userChoice} — ${escapeHtml(userWord)}</span> <span class="fb-opt-tag key">Aceptada</span>`
                : `<span class="fb-correct-word">${q.key} — ${escapeHtml(keyWord)}</span>`
              : `<span class="fb-wrong-word">${userChoice ? `${userChoice} — ${escapeHtml(userWord)}` : 'Sin responder'}</span>
                 <span style="color:var(--ink-muted)">→</span>
                 <span class="fb-correct-word">${q.key} — ${escapeHtml(keyWord)}</span>`
            }
          </div>
          <div class="fb-summary-meta">
            ${escapeHtml(q.focus)}${q.phrase_es ? ` · ${escapeHtml(q.phrase_es)}` : ''}
          </div>
        </div>
        <span class="fb-chevron">${icons.chevronDown}</span>
      </summary>

      <div class="fb-detail">
        <div class="fb-key-box">
          ${q.focus ? `<div><span class="fb-key-label">Patrón</span><span class="fb-key-value">${escapeHtml(q.focus)}</span></div>` : ''}
          ${q.phrase_es ? `<div><span class="fb-key-label">Frase clave</span><span class="fb-key-value">${escapeHtml(q.phrase_es)}</span></div>` : ''}
          ${isCorrect ? `<div><span class="fb-key-label">Resumen</span><span class="fb-key-value">${escapeHtml(summarizeBrief(q))}</span></div>` : ''}
        </div>

        <div class="fb-options-explain">
          ${LETTERS.map((letter, idx) => {
            const isKey = letter === q.key;
            const isUserWrong = !isCorrect && letter === userChoice;
            const isAltAccepted = acceptedAlt && letter === userChoice;
            const word = q.options[idx];
            const sent = q.sentences?.[idx] || null;
            const exp = q.explanations[idx] || '';
            const usage = !isKey && Array.isArray(q.usage) ? q.usage[idx] : null;

            if (!usage) {
              return `
                <div class="fb-opt-item ${isKey || isAltAccepted ? 'opt-key' : isUserWrong ? 'opt-user-wrong' : ''}">
                  <div class="fb-opt-head">
                    <span>${letter} — ${escapeHtml(word)}</span>
                    ${isKey ? `<span class="fb-opt-tag key">Correcta</span>` : ''}
                    ${isAltAccepted ? `<span class="fb-opt-tag key">Alternativa aceptada</span>` : ''}
                    ${isUserWrong ? `<span class="fb-opt-tag yours">Tu elección</span>` : ''}
                  </div>
                  ${sent ? `<p class="fb-opt-sentence" lang="en">«${escapeHtml(sent)}»</p>` : ''}
                  <p class="fb-opt-text">${escapeHtml(exp)}</p>
                </div>
              `;
            }

            return `
              <details class="fb-opt-item fb-opt-expandable ${isAltAccepted ? 'opt-key' : isUserWrong ? 'opt-user-wrong' : ''}" data-opt-usage="${q.number}-${letter}">
                <summary class="fb-opt-summary">
                  <div class="fb-opt-head">
                    <span>${letter} — ${escapeHtml(word)}</span>
                    ${isAltAccepted ? `<span class="fb-opt-tag key">Alternativa aceptada</span>` : ''}
                    ${isUserWrong ? `<span class="fb-opt-tag yours">Tu elección</span>` : ''}
                  </div>
                  ${sent ? `<p class="fb-opt-sentence" lang="en">«${escapeHtml(sent)}»</p>` : ''}
                  <p class="fb-opt-text">${escapeHtml(exp)}</p>
                  <span class="fb-usage-cue">
                    <span>Ver cómo sí se usa «${escapeHtml(word)}»</span>
                    <span class="fb-usage-chevron" aria-hidden="true">${icons.chevronDown}</span>
                  </span>
                </summary>
                <div class="fb-usage-panel">
                  <div class="fb-usage-row">
                    <span class="fb-usage-label">Construcción</span>
                    <span class="fb-usage-pattern">${escapeHtml(usage.pattern)}</span>
                  </div>
                  <p class="fb-usage-en" lang="en">“${escapeHtml(usage.example_en)}”</p>
                  <p class="fb-usage-es" lang="es">${escapeHtml(usage.example_es)}</p>
                </div>
              </details>
            `;
          }).join('')}
        </div>
      </div>
    </details>
  `;
}

/* ==========================================================================
   Native <dialog> Modals (Account / Auth, Reset Confirm, Guest Merge)
   ========================================================================== */

function ensureModalDialogs() {
  if (!modalRootEl) return;
  if (!accountDialogEl) {
    accountDialogEl = document.createElement('dialog');
    accountDialogEl.id = 'account-dialog';
    accountDialogEl.className = 'modal-dialog';
    accountDialogEl.setAttribute('closedby', 'any');
    accountDialogEl.setAttribute('aria-labelledby', 'account-dialog-title');
    attachClosedByFallback(accountDialogEl);
    accountDialogEl.addEventListener('close', () => {
      accountDialogEl.returnValue = '';
      if (activeDialogType === 'account') activeDialogType = null;
      state.authMessage = null;
    });
    modalRootEl.appendChild(accountDialogEl);
  }
  if (!resetDialogEl) {
    resetDialogEl = document.createElement('dialog');
    resetDialogEl.id = 'reset-dialog';
    resetDialogEl.className = 'modal-dialog';
    resetDialogEl.setAttribute('closedby', 'any');
    resetDialogEl.setAttribute('aria-labelledby', 'reset-dialog-title');
    attachClosedByFallback(resetDialogEl);
    resetDialogEl.addEventListener('close', () => {
      resetDialogEl.returnValue = '';
      if (activeDialogType === 'reset') activeDialogType = null;
    });
    modalRootEl.appendChild(resetDialogEl);
  }
  if (!mergeDialogEl) {
    mergeDialogEl = document.createElement('dialog');
    mergeDialogEl.id = 'merge-dialog';
    mergeDialogEl.className = 'modal-dialog';
    mergeDialogEl.setAttribute('closedby', 'none');
    mergeDialogEl.setAttribute('aria-labelledby', 'merge-dialog-title');
    mergeDialogEl.addEventListener('cancel', (e) => {
      e.preventDefault();
    });
    mergeDialogEl.addEventListener('close', () => {
      mergeDialogEl.returnValue = '';
      if (activeDialogType === 'merge') activeDialogType = null;
    });
    modalRootEl.appendChild(mergeDialogEl);
  }
}

function renderAuthAlertHtml() {
  if (!state.authMessage) return '';
  const isErr = state.authMessage.type === 'error';
  const openBrowserLink = state.authMessage.showOpenInBrowser
    ? `<div style="margin-top:6px"><a href="${escapeHtml(window.location.href)}" target="_blank" rel="noopener noreferrer">Abrir en una pestaña nueva para iniciar sesión</a></div>`
    : '';
  return `
    <div class="auth-alert ${isErr ? 'is-error' : 'is-success'}" role="${isErr ? 'alert' : 'status'}">
      ${isErr ? icons.alertCircle : icons.check}
      <div>
        <span>${escapeHtml(state.authMessage.text)}</span>
        ${openBrowserLink}
      </div>
    </div>
  `;
}

function renderBackupSectionHtml(stats, user) {
  return `
    <div class="modal-subsection">
      <h3 class="modal-subsection-title">Respaldo y datos</h3>
      <p class="modal-helper-text">
        ${user
          ? 'Al importar un archivo JSON, tus retos se combinan y se guardan en Cloud Firestore.'
          : 'Exporta o importa tus retos en cualquier momento. Sin sesión, el respaldo se guarda solo en este dispositivo.'}
      </p>
      <div class="modal-actions">
        <button class="btn btn-secondary btn-block" type="button" id="btn-export-progress">
          ${icons.download} Exportar respaldo (.json)
        </button>
        <label class="btn btn-secondary btn-block" style="cursor:pointer" for="input-import-progress">
          ${icons.upload} Importar respaldo (.json)
          <input type="file" accept="application/json,.json" id="input-import-progress" class="sr-only" />
        </label>
        <button class="btn btn-ghost btn-block" type="button" id="btn-modal-reset-zero" style="color:var(--err);margin-top:2px">
          ${icons.refresh} Resetear todo a cero (0 de ${stats.total || 181})
        </button>
      </div>
    </div>
  `;
}

function renderAccountDialog(force = false) {
  if (!accountDialogEl) return;
  const user = getUser();
  const stats = getStats();
  const syncState = getSyncState();

  const renderKey = JSON.stringify({
    uid: user?.uid || null,
    name: user?.displayName || '',
    email: user?.email || '',
    syncStatus: syncState.syncStatus,
    syncError: syncState.syncError,
    completed: stats.completed,
    tab: state.authTab,
    busy: state.authBusy,
    msg: state.authMessage,
    pw: state.showPassword,
    fb: isFirebaseConfigured,
  });

  if (!force && renderKey === lastRenderedAccountKey) return;
  lastRenderedAccountKey = renderKey;

  if (user) {
    const statusPillClass =
      syncState.syncStatus === 'error' ? 'err' : syncState.syncStatus === 'synced' ? 'ok' : '';
    const statusPillText =
      syncState.syncStatus === 'syncing'
        ? 'Sincronizando…'
        : syncState.syncStatus === 'error'
          ? 'Error de sincronización'
          : 'Cloud Firestore sincronizado';

    accountDialogEl.innerHTML = `
      <div class="modal-panel">
        <div class="modal-head">
          <h1 class="modal-title" id="account-dialog-title">Mi cuenta</h1>
          <button class="icon-btn" type="button" id="btn-close-account" aria-label="Cerrar">${icons.x}</button>
        </div>

        <div class="account-summary-card">
          <div class="account-avatar" aria-hidden="true">
            ${user.photoURL
              ? `<img src="${escapeHtml(user.photoURL)}" alt="" referrerpolicy="no-referrer" />`
              : escapeHtml(getUserInitials(user))}
          </div>
          <div class="account-info">
            <p class="account-name">${escapeHtml(user.displayName)}</p>
            <p class="account-email">${escapeHtml(user.email)}</p>
            <span class="sync-status-pill ${statusPillClass}">
              ${icons.shieldCheck} ${statusPillText}
            </span>
          </div>
        </div>

        ${syncState.syncError ? `
          <div class="auth-alert is-error" role="alert">
            ${icons.alertCircle}
            <span>${escapeHtml(syncState.syncError)}</span>
          </div>
        ` : ''}

        <div class="modal-section status-row">
          <span>Progreso de esta cuenta</span>
          <strong class="tabular">${stats.completed} de ${stats.total}</strong>
        </div>

        <div class="modal-actions">
          <button class="btn btn-secondary btn-block" type="button" id="btn-signout" ${state.authBusy ? 'disabled' : ''}>
            ${icons.logOut} ${state.authBusy ? 'Cerrando sesión…' : 'Cerrar sesión'}
          </button>
        </div>

        ${renderBackupSectionHtml(stats, user)}
      </div>
    `;
    bindAccountDialogEvents();
    return;
  }

  const embeddedHint = isEmbeddedFrame()
    ? `<div class="auth-alert" role="note" style="background:var(--warn-soft);border-color:var(--warn-border);color:var(--warn)">
        ${icons.alertCircle}
        <div>
          Si el inicio de sesión con Google se bloquea en una vista previa incrustada, <a href="${escapeHtml(window.location.href)}" target="_blank" rel="noopener noreferrer">abre la app en una pestaña nueva</a>.
        </div>
      </div>`
    : '';

  let formHtml = '';
  if (state.authTab === 'login') {
    formHtml = `
      <form class="auth-form" id="form-login" novalidate>
        <div class="auth-field">
          <label class="auth-label" for="login-email">Correo electrónico</label>
          <input
            class="auth-input"
            type="email"
            id="login-email"
            name="email"
            autocomplete="username"
            spellcheck="false"
            enterkeyhint="next"
            required
            placeholder="tu@correo.com"
            data-error="login-email-err"
            autofocus
          />
          <span class="auth-field-error" id="login-email-err">Ingresa un correo electrónico válido (ejemplo: nombre@correo.com).</span>
        </div>

        <div class="auth-field">
          <label class="auth-label" for="login-password">Contraseña</label>
          <div class="auth-input-wrap">
            <input
              class="auth-input"
              type="${state.showPassword ? 'text' : 'password'}"
              id="login-password"
              name="password"
              autocomplete="current-password"
              enterkeyhint="done"
              required
              minlength="6"
              placeholder="Tu contraseña"
              data-error="login-pw-err"
            />
            <button
              type="button"
              class="pw-toggle-btn"
              data-toggle-pw
              aria-label="${state.showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}"
              aria-pressed="${state.showPassword}"
            >
              ${state.showPassword ? icons.eyeOff : icons.eye}
            </button>
          </div>
          <span class="auth-field-error" id="login-pw-err">Ingresa tu contraseña (mínimo 6 caracteres).</span>
        </div>

        <div class="auth-links-row">
          <button type="button" class="auth-link-btn" id="btn-go-forgot">¿Olvidaste tu contraseña?</button>
        </div>

        <button type="submit" class="btn btn-primary btn-block" id="btn-submit-login" ${state.authBusy ? 'disabled' : ''}>
          ${state.authBusy ? 'Iniciando sesión…' : 'Iniciar sesión'}
        </button>
      </form>
    `;
  } else if (state.authTab === 'signup') {
    formHtml = `
      <form class="auth-form" id="form-signup" novalidate>
        <div class="auth-field">
          <label class="auth-label" for="signup-name">Nombre (opcional)</label>
          <input
            class="auth-input"
            type="text"
            id="signup-name"
            name="fullname"
            autocomplete="name"
            enterkeyhint="next"
            maxlength="60"
            placeholder="Tu nombre"
          />
        </div>

        <div class="auth-field">
          <label class="auth-label" for="signup-email">Correo electrónico</label>
          <input
            class="auth-input"
            type="email"
            id="signup-email"
            name="email"
            autocomplete="username"
            spellcheck="false"
            enterkeyhint="next"
            required
            placeholder="tu@correo.com"
            data-error="signup-email-err"
            autofocus
          />
          <span class="auth-field-error" id="signup-email-err">Ingresa un correo electrónico válido (ejemplo: nombre@correo.com).</span>
        </div>

        <div class="auth-field">
          <label class="auth-label" for="signup-password">Contraseña nueva</label>
          <span class="auth-hint" id="signup-pw-hint">Mínimo 6 caracteres.</span>
          <div class="auth-input-wrap">
            <input
              class="auth-input"
              type="${state.showPassword ? 'text' : 'password'}"
              id="signup-password"
              name="new-password"
              autocomplete="new-password"
              enterkeyhint="done"
              required
              minlength="6"
              aria-describedby="signup-pw-hint"
              placeholder="Crea una contraseña segura"
              data-error="signup-pw-err"
            />
            <button
              type="button"
              class="pw-toggle-btn"
              data-toggle-pw
              aria-label="${state.showPassword ? 'Ocultar contraseña' : 'Mostrar contraseña'}"
              aria-pressed="${state.showPassword}"
            >
              ${state.showPassword ? icons.eyeOff : icons.eye}
            </button>
          </div>
          <span class="auth-field-error" id="signup-pw-err">La contraseña debe tener al menos 6 caracteres.</span>
        </div>

        <button type="submit" class="btn btn-primary btn-block" id="btn-submit-signup" ${state.authBusy ? 'disabled' : ''}>
          ${state.authBusy ? 'Creando cuenta…' : 'Crear cuenta'}
        </button>
      </form>
    `;
  } else {
    formHtml = `
      <form class="auth-form" id="form-forgot" novalidate>
        <p class="modal-helper-text" style="margin:0">
          Escribe el correo de tu cuenta y te enviaremos un enlace para restablecer tu contraseña.
        </p>
        <div class="auth-field">
          <label class="auth-label" for="forgot-email">Correo electrónico</label>
          <input
            class="auth-input"
            type="email"
            id="forgot-email"
            name="email"
            autocomplete="username"
            spellcheck="false"
            enterkeyhint="done"
            required
            placeholder="tu@correo.com"
            data-error="forgot-email-err"
            autofocus
          />
          <span class="auth-field-error" id="forgot-email-err">Ingresa un correo electrónico válido.</span>
        </div>

        <button type="submit" class="btn btn-primary btn-block" id="btn-submit-forgot" ${state.authBusy ? 'disabled' : ''}>
          ${state.authBusy ? 'Enviando enlace…' : 'Enviar enlace de recuperación'}
        </button>

        <button type="button" class="btn btn-ghost btn-block" id="btn-back-login">
          ${icons.arrowLeft} Volver a iniciar sesión
        </button>
      </form>
    `;
  }

  accountDialogEl.innerHTML = `
    <div class="modal-panel">
      <div class="modal-head">
        <h1 class="modal-title" id="account-dialog-title">
          ${state.authTab === 'forgot' ? 'Recuperar contraseña' : 'Cuenta y respaldos'}
        </h1>
        <button class="icon-btn" type="button" id="btn-close-account" aria-label="Cerrar">${icons.x}</button>
      </div>

      <div class="modal-section status-row">
        <span>Modo Local activo</span>
        <strong class="tabular">${stats.completed} de ${stats.total}</strong>
      </div>

      ${isFirebaseConfigured ? `
        ${state.authTab !== 'forgot' ? `
          <div class="auth-tabs" role="tablist" aria-label="Opciones de acceso">
            <button
              type="button"
              class="auth-tab"
              role="tab"
              id="tab-auth-login"
              aria-selected="${state.authTab === 'login'}"
              data-auth-tab="login"
            >
              Iniciar sesión
            </button>
            <button
              type="button"
              class="auth-tab"
              role="tab"
              id="tab-auth-signup"
              aria-selected="${state.authTab === 'signup'}"
              data-auth-tab="signup"
            >
              Crear cuenta
            </button>
          </div>
        ` : ''}

        ${renderAuthAlertHtml()}
        ${embeddedHint}
        ${formHtml}

        ${state.authTab !== 'forgot' ? `
          <div class="auth-divider"><span>o bien</span></div>
          <button
            type="button"
            class="btn btn-google btn-block"
            id="btn-signin-google"
            ${state.authBusy ? 'disabled' : ''}
          >
            ${icons.google} <span>Continuar con Google</span>
          </button>
        ` : ''}
      ` : `
        <div class="modal-section">
          El acceso en la nube no está configurado en este despliegue. Puedes continuar en modo <strong>Local</strong> y respaldar tu progreso con JSON.
        </div>
      `}

      ${renderBackupSectionHtml(stats, null)}
    </div>
  `;

  bindAccountDialogEvents();
}

function renderResetDialog() {
  if (!resetDialogEl) return;
  const user = getUser();
  const stats = getStats();
  resetDialogEl.innerHTML = `
    <div class="modal-panel">
      <div class="modal-head">
        <h1 class="modal-title" id="reset-dialog-title">¿Empezar desde cero?</h1>
        <button class="icon-btn" type="button" id="btn-close-reset-modal" aria-label="Cerrar">${icons.x}</button>
      </div>
      <div class="modal-section">
        ${user
          ? `Se borrarán <strong>todos los ejercicios completados (${stats.completed})</strong> y borradores tanto en este dispositivo como en tu cuenta de <strong>Cloud Firestore</strong> (${escapeHtml(user.email)}).`
          : `Se borrarán <strong>todos los ejercicios completados (${stats.completed})</strong> y borradores guardados localmente en este dispositivo.`
        }
        <br /><br />
        Tu marcador quedará en <strong>0 de ${stats.total || 181} completados</strong> para empezar limpio desde el <strong>Reto 1</strong>.
      </div>
      <div class="modal-actions">
        <button class="btn btn-secondary btn-block" type="button" id="btn-cancel-reset-zero" autofocus>
          Cancelar
        </button>
        <button class="btn btn-danger btn-block" type="button" id="btn-confirm-reset-zero">
          ${icons.refresh} Sí, resetear todo a cero
        </button>
      </div>
    </div>
  `;

  document.getElementById('btn-close-reset-modal')?.addEventListener('click', () => resetDialogEl.close());
  document.getElementById('btn-cancel-reset-zero')?.addEventListener('click', () => resetDialogEl.close());
  document.getElementById('btn-confirm-reset-zero')?.addEventListener('click', async () => {
    const res = await resetAllProgressToZero();
    resetDialogEl.close();
    state.answers = {};
    state.lastResult = null;
    state.copyFallbackText = '';
    state.filter = 'pending';
    state.visibleCount = PAGE_SIZE;
    state.view = 'home';
    state.currentChallenge = null;
    history.replaceState(null, '', '#/');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    renderContent();
    showToast(
      user
        ? res.syncedToCloud
          ? 'Progreso borrado en local y en Cloud Firestore (0 de 181)'
          : 'Borrado localmente; revisa tu conexión para limpiar Firestore'
        : 'Todo reseteado: 0 de 181 completados'
    );
  });
}

function renderMergeDialog(count) {
  if (!mergeDialogEl) return;
  const user = getUser();
  mergeDialogEl.innerHTML = `
    <div class="modal-panel">
      <div class="modal-head">
        <h1 class="modal-title" id="merge-dialog-title">Tienes progreso local guardado</h1>
      </div>
      <div class="modal-section">
        Detectamos <strong>${count} ${count === 1 ? 'reto completado' : 'retos completados'}</strong> en modo Local antes de iniciar sesión como <strong>${escapeHtml(user?.email || user?.displayName || 'tu cuenta')}</strong>.<br /><br />
        Para no sobrescribir tus datos en la nube sin tu permiso, elige cómo continuar:
      </div>
      <div class="modal-actions">
        <button class="btn btn-primary btn-block" type="button" id="btn-merge-combine">
          Combinar con mi cuenta en la nube
        </button>
        <button class="btn btn-secondary btn-block" type="button" id="btn-merge-separate" autofocus>
          Mantener separados (usar solo mi cuenta)
        </button>
      </div>
    </div>
  `;

  document.getElementById('btn-merge-combine')?.addEventListener('click', async () => {
    const res = await resolveGuestMerge('merge');
    mergeDialogEl.close();
    renderContent();
    showToast(
      res.syncedToCloud
        ? `Progreso combinado y guardado en la nube (${res.mergedCount} retos)`
        : 'Progreso combinado localmente; revisa tu conexión para sincronizar'
    );
  });
  document.getElementById('btn-merge-separate')?.addEventListener('click', async () => {
    await resolveGuestMerge('keep-separate');
    mergeDialogEl.close();
    renderContent();
    showToast('Se cargó únicamente el progreso de tu cuenta');
  });
}

function openAccountDialog(defaultTab = null) {
  ensureModalDialogs();
  if (resetDialogEl?.open) resetDialogEl.close();
  if (defaultTab) state.authTab = defaultTab;
  state.authMessage = null;
  renderAccountDialog(true);
  if (!accountDialogEl.open) {
    accountDialogEl.showModal();
  }
  activeDialogType = 'account';
}

function openResetDialog() {
  ensureModalDialogs();
  if (accountDialogEl?.open) accountDialogEl.close();
  renderResetDialog();
  if (!resetDialogEl.open) {
    resetDialogEl.showModal();
  }
  activeDialogType = 'reset';
}

function maybeOpenMergeDialog() {
  const { pendingGuestMerge } = getSyncState();
  if (!pendingGuestMerge || !getUser()) return;
  ensureModalDialogs();
  if (accountDialogEl?.open) accountDialogEl.close();
  if (resetDialogEl?.open) resetDialogEl.close();
  renderMergeDialog(pendingGuestMerge.count);
  if (!mergeDialogEl.open) {
    mergeDialogEl.showModal();
  }
  activeDialogType = 'merge';
}

function preserveInputsAndRenderAuth(prevFormValues) {
  renderAccountDialog(true);
  if (prevFormValues.email !== undefined) {
    const emailEl = accountDialogEl.querySelector('input[type="email"]');
    if (emailEl) emailEl.value = prevFormValues.email;
  }
  if (prevFormValues.name !== undefined) {
    const nameEl = accountDialogEl.querySelector('#signup-name');
    if (nameEl) nameEl.value = prevFormValues.name;
  }
  if (prevFormValues.password !== undefined) {
    const pwEl = accountDialogEl.querySelector('input[name="password"], input[name="new-password"]');
    if (pwEl) pwEl.value = prevFormValues.password;
  }
}

function captureAuthFormValues() {
  const emailEl = accountDialogEl?.querySelector('input[type="email"]');
  const nameEl = accountDialogEl?.querySelector('#signup-name');
  const pwEl = accountDialogEl?.querySelector('input[name="password"], input[name="new-password"]');
  return {
    email: emailEl ? emailEl.value : undefined,
    name: nameEl ? nameEl.value : undefined,
    password: pwEl ? pwEl.value : undefined,
  };
}

function bindAccountDialogEvents() {
  if (!accountDialogEl) return;

  accountDialogEl.querySelector('#btn-close-account')?.addEventListener('click', () => {
    accountDialogEl.close();
  });

  accountDialogEl.querySelectorAll('[data-auth-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.authTab;
      if (state.authTab === next) return;
      const saved = captureAuthFormValues();
      state.authTab = next;
      state.authMessage = null;
      preserveInputsAndRenderAuth({ email: saved.email });
    });
  });

  accountDialogEl.querySelector('#btn-go-forgot')?.addEventListener('click', () => {
    const saved = captureAuthFormValues();
    state.authTab = 'forgot';
    state.authMessage = null;
    preserveInputsAndRenderAuth({ email: saved.email });
  });

  accountDialogEl.querySelector('#btn-back-login')?.addEventListener('click', () => {
    const saved = captureAuthFormValues();
    state.authTab = 'login';
    state.authMessage = null;
    preserveInputsAndRenderAuth({ email: saved.email });
  });

  accountDialogEl.querySelectorAll('[data-toggle-pw]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const saved = captureAuthFormValues();
      state.showPassword = !state.showPassword;
      preserveInputsAndRenderAuth(saved);
    });
  });

  const loginForm = accountDialogEl.querySelector('#form-login');
  if (loginForm) {
    initFormValidationA11y(loginForm);
    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!loginForm.reportValidity()) return;
      const email = loginForm.email.value;
      const password = loginForm.password.value;
      state.authBusy = true;
      state.authMessage = null;
      preserveInputsAndRenderAuth({ email, password });
      try {
        await signInWithEmail(email, password);
        state.authBusy = false;
        state.authMessage = null;
        showToast('Sesión iniciada');
        renderAccountDialog(true);
        renderContent();
      } catch (err) {
        state.authBusy = false;
        state.authMessage = { type: 'error', text: mapAuthError(err) };
        preserveInputsAndRenderAuth({ email });
      }
    });
  }

  const signupForm = accountDialogEl.querySelector('#form-signup');
  if (signupForm) {
    initFormValidationA11y(signupForm);
    signupForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!signupForm.reportValidity()) return;
      const name = signupForm.fullname.value;
      const email = signupForm.email.value;
      const password = signupForm['new-password'].value;
      state.authBusy = true;
      state.authMessage = null;
      preserveInputsAndRenderAuth({ name, email, password });
      try {
        await signUpWithEmail(email, password, name);
        state.authBusy = false;
        state.authMessage = null;
        showToast('Cuenta creada e iniciada');
        renderAccountDialog(true);
        renderContent();
      } catch (err) {
        state.authBusy = false;
        state.authMessage = { type: 'error', text: mapAuthError(err) };
        preserveInputsAndRenderAuth({ name, email });
      }
    });
  }

  const forgotForm = accountDialogEl.querySelector('#form-forgot');
  if (forgotForm) {
    initFormValidationA11y(forgotForm);
    forgotForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!forgotForm.reportValidity()) return;
      const email = forgotForm.email.value;
      state.authBusy = true;
      state.authMessage = null;
      preserveInputsAndRenderAuth({ email });
      try {
        await requestPasswordReset(email);
        state.authBusy = false;
        state.authMessage = {
          type: 'success',
          text: `Listo: si existe una cuenta con ${email.trim()}, recibirás un enlace para restablecer tu contraseña. Revisa también tu carpeta de spam.`,
        };
        preserveInputsAndRenderAuth({ email });
      } catch (err) {
        state.authBusy = false;
        state.authMessage = { type: 'error', text: mapAuthError(err) };
        preserveInputsAndRenderAuth({ email });
      }
    });
  }

  accountDialogEl.querySelector('#btn-signin-google')?.addEventListener('click', async () => {
    const saved = captureAuthFormValues();
    state.authBusy = true;
    state.authMessage = null;
    preserveInputsAndRenderAuth(saved);
    try {
      await signInWithGoogle();
      state.authBusy = false;
      state.authMessage = null;
      showToast('Sesión iniciada con Google');
      renderAccountDialog(true);
      renderContent();
    } catch (err) {
      const code = err?.code || '';
      const showOpenInBrowser =
        code === 'auth/popup-blocked' ||
        code === 'auth/popup-closed-by-user' ||
        code === 'auth/cancelled-popup-request' ||
        code === 'auth/unauthorized-domain';
      state.authBusy = false;
      state.authMessage = {
        type: 'error',
        text: mapAuthError(err),
        showOpenInBrowser,
      };
      preserveInputsAndRenderAuth(saved);
    }
  });

  accountDialogEl.querySelector('#btn-signout')?.addEventListener('click', async () => {
    state.authBusy = true;
    renderAccountDialog(true);
    try {
      await signOutUser();
      state.authBusy = false;
      state.authMessage = null;
      state.authTab = 'login';
      if (state.view !== 'home') {
        goHome();
      } else {
        renderContent();
      }
      renderAccountDialog(true);
      showToast('Sesión cerrada (modo Local activo)');
    } catch (err) {
      state.authBusy = false;
      showToast(mapAuthError(err));
      renderAccountDialog(true);
    }
  });

  accountDialogEl.querySelector('#btn-export-progress')?.addEventListener('click', () => {
    const blob = new Blob([exportProgressJson()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `exaver2-progreso-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Respaldo descargado (.json)');
  });

  accountDialogEl.querySelector('#input-import-progress')?.addEventListener('change', async (e) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    try {
      if (file.size > MAX_BACKUP_BYTES) {
        throw new Error('El archivo excede el tamaño máximo permitido (512 KB).');
      }
      const text = await file.text();
      const res = await importProgressJson(text);
      state.authMessage = {
        type: 'success',
        text: getUser()
          ? res.syncedToCloud
            ? `Respaldo importado (${res.importedCount} retos) y guardado en Cloud Firestore.`
            : `Respaldo importado localmente (${res.importedCount} retos). No se pudo subir a Firestore.`
          : `Respaldo importado en modo Local (${res.importedCount} retos).`,
      };
      showToast(`Progreso importado (${res.importedCount} retos)`);
      renderContent();
      renderAccountDialog(true);
    } catch (err) {
      const msg = err?.message || 'Error al importar respaldo';
      state.authMessage = { type: 'error', text: msg };
      showToast(msg);
      renderAccountDialog(true);
    } finally {
      input.value = '';
    }
  });

  accountDialogEl.querySelector('#btn-modal-reset-zero')?.addEventListener('click', () => {
    openResetDialog();
  });
}

/* ==========================================================================
   Main Render Shell
   ========================================================================== */

function ensureShell() {
  if (contentRootEl && modalRootEl) return;
  appEl.innerHTML = `
    <div id="content-root" class="app-shell"></div>
    <div id="modal-root"></div>
  `;
  contentRootEl = document.getElementById('content-root');
  modalRootEl = document.getElementById('modal-root');
  ensureModalDialogs();
}

function renderContent() {
  ensureShell();

  if (state.loadingData) {
    contentRootEl.innerHTML = `
      ${renderHeader()}
      <main class="main">
        <div class="loading-wrap">
          <div class="spinner" aria-hidden="true"></div>
          <p>Cargando los 181 retos de EXAVER 2…</p>
        </div>
      </main>
    `;
    bindHeaderEvents();
    return;
  }

  if (state.loadError) {
    contentRootEl.innerHTML = `
      ${renderHeader()}
      <main class="main">
        <div class="card empty-state">
          <p style="font-weight:700;color:var(--err);margin:0 0 8px">No se pudieron cargar los retos</p>
          <p style="margin:0 0 14px;font-size:0.86rem">${escapeHtml(state.loadError)}</p>
          <button class="btn btn-primary" type="button" onclick="location.reload()">Reintentar</button>
        </div>
      </main>
    `;
    bindHeaderEvents();
    return;
  }

  let bodyHtml = '';
  if (state.view === 'practice' && state.currentChallenge) {
    bodyHtml = renderPractice();
  } else if (state.view === 'feedback' && state.currentChallenge) {
    bodyHtml = renderFeedback();
  } else {
    bodyHtml = renderHome();
  }

  contentRootEl.innerHTML = `
    ${renderHeader()}
    ${bodyHtml}
  `;

  bindContentEvents();
}

/* ==========================================================================
   Events (minimal targeted updates during practice)
   ========================================================================== */

function bindHeaderEvents() {
  contentRootEl.querySelector('#btn-go-home')?.addEventListener('click', goHome);
  contentRootEl.querySelector('#btn-toggle-theme')?.addEventListener('click', () => {
    setTheme(state.theme === 'dark' ? 'light' : 'dark');
  });
  contentRootEl.querySelector('#btn-open-sync')?.addEventListener('click', () => {
    openAccountDialog();
  });
  contentRootEl.querySelector('#btn-open-reset-zero')?.addEventListener('click', () => {
    openResetDialog();
  });
}

function updatePracticeUI(changedQNum) {
  const ch = state.currentChallenge;
  if (!ch) return;
  const numStr = String(changedQNum);
  const chosen = state.answers[numStr];
  const q = ch.questions.find((item) => item.number === Number(changedQNum));
  const word = q && chosen ? q.options[LETTERS.indexOf(chosen)] : '______';

  const inlineGap = contentRootEl.querySelector(`[data-gap-inline="${numStr}"]`);
  if (inlineGap) {
    inlineGap.classList.toggle('answered', Boolean(chosen));
    const wSpan = inlineGap.querySelector('.gap-word');
    if (wSpan) wSpan.textContent = word;
    inlineGap.setAttribute(
      'aria-label',
      chosen ? `Hueco ${numStr}: ${word}. Toca para ir a la pregunta ${numStr}` : `Hueco ${numStr} sin responder`
    );
  }

  const row = contentRootEl.querySelector(`#q-row-${numStr}`);
  if (row) {
    row.classList.toggle('is-answered', Boolean(chosen));
    const prev = row.querySelector(`[data-q-preview="${numStr}"]`);
    if (prev) prev.textContent = chosen ? `${chosen} — ${word}` : '';
    row.querySelectorAll('.opt-btn').forEach((btn) => {
      const sel = btn.dataset.pickLetter === chosen;
      btn.classList.toggle('selected', sel);
      btn.setAttribute('aria-checked', String(sel));
    });
  }

  const answeredCount = ch.questions.filter((item) => Boolean(state.answers[String(item.number)])).length;
  const labelText = `${answeredCount} de 8 respondidas`;
  const topLabel = contentRootEl.querySelector('#practice-status-top');
  const stickyLabel = contentRootEl.querySelector('#sticky-count');
  const fill = contentRootEl.querySelector('#practice-progress-fill');
  if (topLabel) topLabel.textContent = labelText;
  if (stickyLabel) stickyLabel.textContent = labelText;
  if (fill) fill.style.width = `${Math.round((answeredCount / 8) * 100)}%`;

  state.copyFallbackText = '';
  contentRootEl.querySelector('#copy-fallback-box')?.remove();
}

async function handleCopyAnswers() {
  if (!state.currentChallenge) return;
  const text = getPlainTextAnswers(state.currentChallenge, state.answers);
  try {
    await navigator.clipboard.writeText(text);
    state.copyFallbackText = '';
    contentRootEl.querySelector('#copy-fallback-box')?.remove();
    showToast('Respuestas copiadas al portapapeles');
  } catch {
    state.copyFallbackText = text;
    renderContent();
    const ta = contentRootEl.querySelector('#copy-fallback-ta');
    if (ta) {
      ta.focus();
      ta.select();
    }
    showToast('Texto listo para copiar manualmente');
  }
}

async function handleGrade() {
  const ch = state.currentChallenge;
  if (!ch) return;
  const unanswered = ch.questions.filter((q) => !state.answers[String(q.number)]);
  if (unanswered.length > 0) {
    const nums = unanswered.map((q) => q.number).join(', ');
    const proceed = window.confirm(
      `Tienes ${unanswered.length} ${unanswered.length === 1 ? 'hueco sin responder' : 'huecos sin responder'} (${nums}).\n¿Deseas calificar ahora de todas formas?`
    );
    if (!proceed) {
      const firstRow = contentRootEl.querySelector(`#q-row-${unanswered[0].number}`);
      if (firstRow) {
        firstRow.scrollIntoView({ behavior: 'smooth', block: 'center' });
        firstRow.classList.add('pulse');
        setTimeout(() => firstRow.classList.remove('pulse'), 1400);
      }
      return;
    }
  }

  const result = computeResult(ch, state.answers);
  state.lastResult = result;
  state.view = 'feedback';
  state.copyFallbackText = '';
  history.replaceState(null, '', `#/reto/${ch.id}/feedback`);
  await saveChallengeResult({
    id: ch.id,
    score: result.score,
    total: result.total,
    answers: state.answers,
  });
  window.scrollTo({ top: 0, behavior: 'smooth' });
  renderContent();
  showToast(`Calificación guardada: ${result.score}/${result.total}`);
}

function bindContentEvents() {
  bindHeaderEvents();

  contentRootEl.querySelectorAll('[data-open-reto]').forEach((btn) => {
    btn.addEventListener('click', () => openChallenge(Number(btn.dataset.openReto), 'practice'));
  });

  contentRootEl.querySelector('#btn-filter-errors-cta')?.addEventListener('click', () => {
    state.filter = 'errors';
    state.visibleCount = PAGE_SIZE;
    renderContent();
  });

  contentRootEl.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filter = btn.dataset.filter;
      state.visibleCount = PAGE_SIZE;
      renderContent();
    });
  });

  contentRootEl.querySelectorAll('[data-switch-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filter = btn.dataset.switchFilter;
      state.visibleCount = PAGE_SIZE;
      renderContent();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  const searchInput = contentRootEl.querySelector('#search-input');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      state.search = e.target.value;
      state.visibleCount = PAGE_SIZE;
      const pos = e.target.selectionStart;
      renderContent();
      const fresh = contentRootEl.querySelector('#search-input');
      if (fresh) {
        fresh.focus();
        try {
          fresh.setSelectionRange(pos, pos);
        } catch {}
      }
    });
  }

  contentRootEl.querySelector('#btn-show-more')?.addEventListener('click', () => {
    state.visibleCount += PAGE_SIZE;
    renderContent();
  });

  contentRootEl.querySelector('#btn-back-home')?.addEventListener('click', goHome);
  contentRootEl.querySelector('#btn-back-home-bottom')?.addEventListener('click', goHome);

  contentRootEl.querySelector('#btn-view-last-feedback')?.addEventListener('click', () => {
    if (state.currentChallenge) openChallenge(state.currentChallenge.id, 'feedback');
  });

  contentRootEl.querySelectorAll('[data-jump-q]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = contentRootEl.querySelector(`#q-row-${btn.dataset.jumpQ}`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.remove('pulse');
        void target.offsetWidth;
        target.classList.add('pulse');
        setTimeout(() => target.classList.remove('pulse'), 1400);
      }
    });
  });

  contentRootEl.querySelectorAll('[data-pick-q]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const qNum = btn.dataset.pickQ;
      const letter = btn.dataset.pickLetter;
      state.answers[qNum] = letter;
      if (state.currentChallenge) {
        saveDraftAnswers(state.currentChallenge.id, state.answers);
      }
      updatePracticeUI(qNum);
    });
  });

  contentRootEl.querySelector('#btn-copy-answers')?.addEventListener('click', handleCopyAnswers);
  contentRootEl.querySelector('#btn-grade')?.addEventListener('click', handleGrade);

  contentRootEl.querySelector('#btn-retry-reto')?.addEventListener('click', () => {
    if (!state.currentChallenge) return;
    clearDraftAnswers(state.currentChallenge.id);
    state.answers = {};
    state.lastResult = null;
    state.copyFallbackText = '';
    state.view = 'practice';
    history.replaceState(null, '', `#/reto/${state.currentChallenge.id}`);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    renderContent();
  });

  contentRootEl.querySelectorAll('[data-jump-fb]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const card = contentRootEl.querySelector(`#fb-card-${btn.dataset.jumpFb}`);
      if (card) {
        card.open = true;
        card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  });

  contentRootEl.querySelectorAll('[data-lang-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.resolvedLangMode = btn.dataset.langMode;
      renderContent();
    });
  });
}

/* ==========================================================================
   Bootstrap
   ========================================================================== */

async function bootstrap() {
  renderContent();
  try {
    const idxRes = await fetch('./data/index.json');
    if (!idxRes.ok) throw new Error(`index.json HTTP ${idxRes.status}`);
    const idxData = await idxRes.json();
    state.index = idxData.items || [];

    subscribe((snapshot) => {
      const nextUid = snapshot.user?.uid || null;
      const uidChanged = nextUid !== state.lastUid;
      state.lastUid = nextUid;

      if (uidChanged && state.view !== 'home') {
        state.view = 'home';
        state.currentChallenge = null;
        state.answers = {};
        state.lastResult = null;
        history.replaceState(null, '', '#/');
      }

      if (state.view === 'home' || uidChanged) {
        renderContent();
      }
      if (accountDialogEl?.open && (snapshot.user || uidChanged)) {
        renderAccountDialog(false);
      }
      if (snapshot.pendingGuestMerge && snapshot.user) {
        maybeOpenMergeDialog();
      }
    });

    await initStorage();
    state.lastUid = getUser()?.uid || null;
    ensureMasterBundle();

    state.loadingData = false;
    window.addEventListener('hashchange', handleRoute);
    await handleRoute();
    maybeOpenMergeDialog();
  } catch (e) {
    state.loadingData = false;
    state.loadError = e.message || String(e);
    renderContent();
  }
}

bootstrap();
