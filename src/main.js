import './styles.css';
import { icons } from './icons.js';
import { isFirebaseConfigured } from './firebase-config.js';
import {
  initStorage,
  subscribe,
  getUser,
  getProgressMap,
  getRecord,
  saveChallengeResult,
  saveDraftAnswers,
  loadDraftAnswers,
  clearDraftAnswers,
  signInWithGoogle,
  signOutUser,
  exportProgressJson,
  importProgressJson,
  resetToInitialHistory,
  resetAllProgressToZero,
} from './storage.js';

const LETTERS = ['A', 'B', 'C'];
const PAGE_SIZE = 30;

const state = {
  index: [],
  initialHistory: null,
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
  modalOpen: false,
  resetConfirmOpen: false,
  toastTimer: null,
};

const appEl = document.getElementById('app');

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
  state.toastTimer = setTimeout(() => toast.classList.remove('show'), 2400);
}

function setTheme(theme) {
  state.theme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = state.theme;
  const meta = document.getElementById('meta-theme-color');
  if (meta) meta.content = state.theme === 'dark' ? '#111315' : '#F8F6F1';
  try {
    localStorage.setItem('exaver2_theme', state.theme);
  } catch {}
  render();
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

  // Wait for master bundle first (instant & offline-capable)
  await ensureMasterBundle();
  if (state.challengeCache.has(num)) return state.challengeCache.get(num);

  // Fallback to individual challenge file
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
        render();
        return;
      }
    }

    // Practice mode: restore any draft answers for this challenge (no spoilers!)
    state.answers = loadDraftAnswers(id);
    state.lastResult = null;
    state.view = 'practice';
    history.replaceState(null, '', `#/reto/${id}`);
    window.scrollTo({ top: 0, behavior: 'auto' });
    render();
  } catch (e) {
    showToast(e.message || 'Error al cargar el reto');
  }
}

function goHome() {
  state.view = 'home';
  state.currentChallenge = null;
  state.copyFallbackText = '';
  history.replaceState(null, '', '#/');
  window.scrollTo({ top: 0, behavior: 'auto' });
  render();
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
    render();
  }
}

/* ==========================================================================
   Rendering: Header, Home, Practice, Feedback, Modal
   ========================================================================== */

function renderHeader() {
  const user = getUser();
  const syncLabel = user
    ? (user.displayName.split(' ')[0] || 'Sincronizado')
    : isFirebaseConfigured
      ? 'Conectar'
      : 'Local';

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
          <button class="sync-chip" id="btn-open-sync" type="button" aria-label="Estado de guardado y sincronización">
            <span class="sync-dot ${user ? 'online' : ''}"></span>
            <span class="sync-label">${escapeHtml(syncLabel)}</span>
          </button>
          <button
            class="reset-chip"
            id="btn-open-reset-zero"
            type="button"
            aria-label="Resetear todos los ejercicios a cero"
            title="Resetear todo desde cero (empezar en el reto 1)"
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
                          ? `Reto ${fromId} ya completado con constancia`
                          : `Retos ${fromId} al ${toId} ya completados con constancia (${count})`}</span>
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

  const dateText = rec?.completedAt ? formatDate(rec.completedAt) : (rec?.fromInitialHistory && done ? 'Historial inicial' : '');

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
          const isOk = q && chosen === q.key;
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
  const res = state.lastResult || computeResult(ch, state.answers);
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
              ? `<span class="fb-correct-word">${q.key} — ${escapeHtml(keyWord)}</span>`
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
            const word = q.options[idx];
            const sent = q.sentences?.[idx] || null;
            const exp = q.explanations[idx] || '';
            const usage = !isKey && Array.isArray(q.usage) ? q.usage[idx] : null;

            if (!usage) {
              return `
                <div class="fb-opt-item ${isKey ? 'opt-key' : isUserWrong ? 'opt-user-wrong' : ''}">
                  <div class="fb-opt-head">
                    <span>${letter} — ${escapeHtml(word)}</span>
                    ${isKey ? `<span class="fb-opt-tag key">Correcta</span>` : ''}
                    ${isUserWrong ? `<span class="fb-opt-tag yours">Tu elección</span>` : ''}
                  </div>
                  ${sent ? `<p class="fb-opt-sentence" lang="en">«${escapeHtml(sent)}»</p>` : ''}
                  <p class="fb-opt-text">${escapeHtml(exp)}</p>
                </div>
              `;
            }

            return `
              <details class="fb-opt-item fb-opt-expandable ${isUserWrong ? 'opt-user-wrong' : ''}" data-opt-usage="${q.number}-${letter}">
                <summary class="fb-opt-summary">
                  <div class="fb-opt-head">
                    <span>${letter} — ${escapeHtml(word)}</span>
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

function renderSyncModal() {
  if (!state.modalOpen) return '';
  const user = getUser();
  const stats = getStats();

  return `
    <div class="modal-backdrop" id="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="sync-modal-title">
      <div class="modal-panel">
        <div class="modal-head">
          <h2 class="modal-title" id="sync-modal-title">Progreso y sincronización</h2>
          <button class="icon-btn" type="button" id="btn-close-modal" aria-label="Cerrar">${icons.x}</button>
        </div>

        ${isFirebaseConfigured ? `
          <div class="modal-section">
            ${user ? `
              <strong>Sesión iniciada:</strong> ${escapeHtml(user.displayName)}<br />
              <span style="font-size:0.8rem">${escapeHtml(user.email)}</span><br />
              <span style="display:inline-block;margin-top:6px">Tu progreso (${stats.completed}/${stats.total}) se sincroniza automáticamente con Cloud Firestore y también se guarda localmente.</span>
            ` : `
              <strong>Modo local activo (${stats.completed}/${stats.total} retos).</strong><br />
              Inicia sesión con Google para respaldar y sincronizar tu progreso en la nube con Cloud Firestore.
            `}
          </div>
          <div class="modal-actions" style="margin-bottom:14px">
            ${user
              ? `<button class="btn btn-secondary btn-block" type="button" id="btn-signout">Cerrar sesión</button>`
              : `<button class="btn btn-primary btn-block" type="button" id="btn-signin-google">Iniciar sesión con Google</button>`
            }
          </div>
        ` : `
          <div class="modal-section">
            <strong>Guardado local activo (${stats.completed}/${stats.total} retos).</strong><br />
            Tus puntajes, respuestas y fechas se guardan automáticamente en este dispositivo con <code>localStorage</code>.<br /><br />
            El soporte de <strong>Google Sign-In + Cloud Firestore</strong> está integrado y listo para activarse al conectar tu proyecto de Firebase o desplegar con Antigravity Apps.
          </div>
        `}

        <div class="modal-actions">
          <button class="btn btn-secondary btn-block" type="button" id="btn-export-progress">
            ${icons.download} Exportar respaldo (JSON)
          </button>
          <label class="btn btn-secondary btn-block" style="cursor:pointer">
            ${icons.upload} Importar respaldo (JSON)
            <input type="file" accept="application/json,.json" id="input-import-progress" class="sr-only" />
          </label>
          <button class="btn btn-ghost btn-block" type="button" id="btn-modal-reset-zero" style="color:var(--err);margin-top:4px">
            ${icons.refresh} Resetear todo desde cero (0 de 181)
          </button>
          <button class="btn btn-ghost btn-block" type="button" id="btn-reset-initial">
            ${icons.refresh} Restaurar constancia precargada (retos 2–16)
          </button>
        </div>
      </div>
    </div>
  `;
}

function renderResetConfirmModal() {
  if (!state.resetConfirmOpen) return '';
  return `
    <div class="modal-backdrop" id="reset-modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="reset-modal-title">
      <div class="modal-panel">
        <div class="modal-head">
          <h2 class="modal-title" id="reset-modal-title">¿Empezar desde cero?</h2>
          <button class="icon-btn" type="button" id="btn-close-reset-modal" aria-label="Cerrar">${icons.x}</button>
        </div>
        <div class="modal-section">
          Se borrarán <strong>todos los ejercicios completados</strong> —incluyendo los 15 retos precargados— y cualquier borrador en curso.<br /><br />
          Tu marcador quedará en <strong>0 de 181 completados</strong> para comenzar limpio desde el <strong>Reto 1</strong>.
        </div>
        <div class="modal-actions">
          <button class="btn btn-danger btn-block" type="button" id="btn-confirm-reset-zero">
            ${icons.refresh} Sí, resetear todo a cero
          </button>
          <button class="btn btn-secondary btn-block" type="button" id="btn-cancel-reset-zero">
            Cancelar
          </button>
        </div>
      </div>
    </div>
  `;
}

function render() {
  if (state.loadingData) {
    appEl.innerHTML = `
      <div class="app-shell">
        ${renderHeader()}
        <main class="main">
          <div class="loading-wrap">
            <div class="spinner" aria-hidden="true"></div>
            <p>Cargando los 181 retos de EXAVER 2…</p>
          </div>
        </main>
      </div>
    `;
    bindHeaderEvents();
    return;
  }

  if (state.loadError) {
    appEl.innerHTML = `
      <div class="app-shell">
        ${renderHeader()}
        <main class="main">
          <div class="card empty-state">
            <p style="font-weight:700;color:var(--err);margin:0 0 8px">No se pudieron cargar los retos</p>
            <p style="margin:0 0 14px;font-size:0.86rem">${escapeHtml(state.loadError)}</p>
            <button class="btn btn-primary" type="button" onclick="location.reload()">Reintentar</button>
          </div>
        </main>
      </div>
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

  appEl.innerHTML = `
    <div class="app-shell">
      ${renderHeader()}
      ${bodyHtml}
      ${renderSyncModal()}
      ${renderResetConfirmModal()}
    </div>
  `;

  bindEvents();
}

/* ==========================================================================
   Events (minimal targeted updates during practice for buttery UX)
   ========================================================================== */

function bindHeaderEvents() {
  document.getElementById('btn-go-home')?.addEventListener('click', goHome);
  document.getElementById('btn-toggle-theme')?.addEventListener('click', () => {
    setTheme(state.theme === 'dark' ? 'light' : 'dark');
  });
  document.getElementById('btn-open-sync')?.addEventListener('click', () => {
    state.resetConfirmOpen = false;
    state.modalOpen = true;
    render();
  });
  document.getElementById('btn-open-reset-zero')?.addEventListener('click', () => {
    state.modalOpen = false;
    state.resetConfirmOpen = true;
    render();
  });
}

function updatePracticeUI(changedQNum) {
  const ch = state.currentChallenge;
  if (!ch) return;
  const numStr = String(changedQNum);
  const chosen = state.answers[numStr];
  const q = ch.questions.find((item) => item.number === Number(changedQNum));
  const word = q && chosen ? q.options[LETTERS.indexOf(chosen)] : '______';

  // Update inline gap in article
  const inlineGap = document.querySelector(`[data-gap-inline="${numStr}"]`);
  if (inlineGap) {
    inlineGap.classList.toggle('answered', Boolean(chosen));
    const wSpan = inlineGap.querySelector('.gap-word');
    if (wSpan) wSpan.textContent = word;
    inlineGap.setAttribute(
      'aria-label',
      chosen ? `Hueco ${numStr}: ${word}. Toca para ir a la pregunta ${numStr}` : `Hueco ${numStr} sin responder`
    );
  }

  // Update option row state
  const row = document.getElementById(`q-row-${numStr}`);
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

  // Update counters & progress bar
  const answeredCount = ch.questions.filter((item) => Boolean(state.answers[String(item.number)])).length;
  const labelText = `${answeredCount} de 8 respondidas`;
  const topLabel = document.getElementById('practice-status-top');
  const stickyLabel = document.getElementById('sticky-count');
  const fill = document.getElementById('practice-progress-fill');
  if (topLabel) topLabel.textContent = labelText;
  if (stickyLabel) stickyLabel.textContent = labelText;
  if (fill) fill.style.width = `${Math.round((answeredCount / 8) * 100)}%`;

  // Hide stale fallback box on edit
  state.copyFallbackText = '';
  document.getElementById('copy-fallback-box')?.remove();
}

async function handleCopyAnswers() {
  if (!state.currentChallenge) return;
  const text = getPlainTextAnswers(state.currentChallenge, state.answers);
  try {
    await navigator.clipboard.writeText(text);
    state.copyFallbackText = '';
    document.getElementById('copy-fallback-box')?.remove();
    showToast('Respuestas copiadas al portapapeles');
  } catch {
    state.copyFallbackText = text;
    render();
    const ta = document.getElementById('copy-fallback-ta');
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
      const firstRow = document.getElementById(`q-row-${unanswered[0].number}`);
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
  render();
  showToast(`Calificación guardada: ${result.score}/${result.total}`);
}

function bindEvents() {
  bindHeaderEvents();

  // Open challenge buttons
  appEl.querySelectorAll('[data-open-reto]').forEach((btn) => {
    btn.addEventListener('click', () => openChallenge(Number(btn.dataset.openReto), 'practice'));
  });

  // Home events
  document.getElementById('btn-filter-errors-cta')?.addEventListener('click', () => {
    state.filter = 'errors';
    state.visibleCount = PAGE_SIZE;
    render();
  });

  appEl.querySelectorAll('[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filter = btn.dataset.filter;
      state.visibleCount = PAGE_SIZE;
      render();
    });
  });

  appEl.querySelectorAll('[data-switch-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.filter = btn.dataset.switchFilter;
      state.visibleCount = PAGE_SIZE;
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  const searchInput = document.getElementById('search-input');
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      state.search = e.target.value;
      state.visibleCount = PAGE_SIZE;
      const pos = e.target.selectionStart;
      render();
      const fresh = document.getElementById('search-input');
      if (fresh) {
        fresh.focus();
        try {
          fresh.setSelectionRange(pos, pos);
        } catch {}
      }
    });
  }

  document.getElementById('btn-show-more')?.addEventListener('click', () => {
    state.visibleCount += PAGE_SIZE;
    render();
  });

  // Practice events
  document.getElementById('btn-back-home')?.addEventListener('click', goHome);
  document.getElementById('btn-back-home-bottom')?.addEventListener('click', goHome);

  document.getElementById('btn-view-last-feedback')?.addEventListener('click', () => {
    if (state.currentChallenge) openChallenge(state.currentChallenge.id, 'feedback');
  });

  appEl.querySelectorAll('[data-jump-q]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = document.getElementById(`q-row-${btn.dataset.jumpQ}`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.remove('pulse');
        void target.offsetWidth;
        target.classList.add('pulse');
        setTimeout(() => target.classList.remove('pulse'), 1400);
      }
    });
  });

  appEl.querySelectorAll('[data-pick-q]').forEach((btn) => {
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

  document.getElementById('btn-copy-answers')?.addEventListener('click', handleCopyAnswers);
  document.getElementById('btn-grade')?.addEventListener('click', handleGrade);

  // Feedback events
  document.getElementById('btn-retry-reto')?.addEventListener('click', () => {
    if (!state.currentChallenge) return;
    clearDraftAnswers(state.currentChallenge.id);
    state.answers = {};
    state.lastResult = null;
    state.copyFallbackText = '';
    state.view = 'practice';
    history.replaceState(null, '', `#/reto/${state.currentChallenge.id}`);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    render();
  });

  appEl.querySelectorAll('[data-jump-fb]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const card = document.getElementById(`fb-card-${btn.dataset.jumpFb}`);
      if (card) {
        card.open = true;
        card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  });

  appEl.querySelectorAll('[data-lang-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.resolvedLangMode = btn.dataset.langMode;
      render();
    });
  });

  // Modal events
  const backdrop = document.getElementById('modal-backdrop');
  if (backdrop) {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        state.modalOpen = false;
        render();
      }
    });
  }
  document.getElementById('btn-close-modal')?.addEventListener('click', () => {
    state.modalOpen = false;
    render();
  });
  document.getElementById('btn-signin-google')?.addEventListener('click', async () => {
    try {
      await signInWithGoogle();
      showToast('Sesión iniciada y progreso sincronizado');
    } catch (e) {
      showToast(e.message || 'No se pudo iniciar sesión');
    }
  });
  document.getElementById('btn-signout')?.addEventListener('click', async () => {
    await signOutUser();
    showToast('Sesión cerrada (modo local activo)');
  });
  document.getElementById('btn-export-progress')?.addEventListener('click', () => {
    const blob = new Blob([exportProgressJson()], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `exaver2-progreso-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('Respaldo descargado');
  });
  document.getElementById('input-import-progress')?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const count = await importProgressJson(text);
      showToast(`Progreso importado (${count} registros)`);
      state.modalOpen = false;
      render();
    } catch (err) {
      showToast(err.message || 'Error al importar respaldo');
    }
  });
  document.getElementById('btn-modal-reset-zero')?.addEventListener('click', () => {
    state.modalOpen = false;
    state.resetConfirmOpen = true;
    render();
  });
  document.getElementById('btn-reset-initial')?.addEventListener('click', () => {
    resetToInitialHistory(state.initialHistory);
    state.modalOpen = false;
    state.filter = 'pending';
    state.visibleCount = PAGE_SIZE;
    showToast('Constancia precargada restaurada (retos 2–16)');
    render();
  });

  // Reset-to-zero confirmation modal events
  const resetBackdrop = document.getElementById('reset-modal-backdrop');
  if (resetBackdrop) {
    resetBackdrop.addEventListener('click', (e) => {
      if (e.target === resetBackdrop) {
        state.resetConfirmOpen = false;
        render();
      }
    });
  }
  document.getElementById('btn-close-reset-modal')?.addEventListener('click', () => {
    state.resetConfirmOpen = false;
    render();
  });
  document.getElementById('btn-cancel-reset-zero')?.addEventListener('click', () => {
    state.resetConfirmOpen = false;
    render();
  });
  document.getElementById('btn-confirm-reset-zero')?.addEventListener('click', async () => {
    await resetAllProgressToZero();
    state.resetConfirmOpen = false;
    state.modalOpen = false;
    state.answers = {};
    state.lastResult = null;
    state.copyFallbackText = '';
    state.filter = 'pending';
    state.visibleCount = PAGE_SIZE;
    state.view = 'home';
    state.currentChallenge = null;
    history.replaceState(null, '', '#/');
    window.scrollTo({ top: 0, behavior: 'smooth' });
    render();
    showToast('Todo reseteado: 0 de 181 completados');
  });
}

/* ==========================================================================
   Bootstrap
   ========================================================================== */

async function bootstrap() {
  render();
  try {
    const [idxRes, histRes] = await Promise.all([
      fetch('./data/index.json'),
      fetch('./data/initial-history.json'),
    ]);
    if (!idxRes.ok) throw new Error(`index.json HTTP ${idxRes.status}`);
    const idxData = await idxRes.json();
    state.index = idxData.items || [];
    state.initialHistory = histRes.ok ? await histRes.json() : { nextPending: 1, records: {} };

    await initStorage(state.initialHistory);
    ensureMasterBundle();
    subscribe(() => {
      if (state.view === 'home' || state.modalOpen) render();
    });

    state.loadingData = false;
    window.addEventListener('hashchange', handleRoute);
    await handleRoute();
  } catch (e) {
    state.loadingData = false;
    state.loadError = e.message || String(e);
    render();
  }
}

bootstrap();
