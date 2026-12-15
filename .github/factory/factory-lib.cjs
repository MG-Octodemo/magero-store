// @ts-check
'use strict';

/**
 * Biblioteca determinista compartida por los flujos de la Repo Factory.
 *
 * Se ejecuta solo en pasos de confianza (actions/github-script) a partir del
 * checkout de la rama por defecto; nunca desde el código de un PR. Las funciones
 * puras se prueban con `node --test .github/factory/`.
 */

const crypto = require('node:crypto');

/** Etiquetas usadas por la fábrica. */
const LABELS = Object.freeze({
  factory: 'factory',
  research: 'factory:research',
  approved: 'factory:approved',
  inProgress: 'factory:in-progress',
  needsHuman: 'factory:needs-human',
  noFinisher: 'factory:no-finisher',
  proposal: 'factory:proposal',
});

/** Grupo de concurrencia compartido que serializa admisión y reparaciones. */
const CODING_CONCURRENCY_GROUP = 'repo-factory-coding';

/** Capacidad por defecto: elementos de código activos (no PR nuevos por ejecución). */
const DEFAULT_CAPACITY = 3;

/** Flujo de CI requerido en la rama por defecto antes de admitir trabajo nuevo. */
const REQUIRED_CI_WORKFLOW = 'compile.yml';

/** Autores conocidos que producen PR de código (Copilot cloud agent y salidas seguras de GH-AW). */
const CODING_AUTHORS = Object.freeze(['Copilot', 'copilot-swe-agent[bot]', 'github-actions[bot]']);

/** Roles con autoridad para aprobar trabajo (LabelOps). */
const AUTHORIZED_ROLES = Object.freeze(['admin', 'maintain', 'write']);

/** Asociaciones de autor confiables para comentarios de revisión. */
const TRUSTED_ASSOCIATIONS = Object.freeze(['OWNER', 'MEMBER', 'COLLABORATOR']);

/** Identidades de bot confiables que publican revisiones de la fábrica. */
const TRUSTED_REVIEW_BOTS = Object.freeze(['github-actions', 'github-actions[bot]']);

/** Nombres de jobs generados por GH-AW que no son CI del producto. */
const GH_AW_JOB_NAMES = Object.freeze([
  'pre_activation',
  'activation',
  'agent',
  'detection',
  'safe_outputs',
  'conclusion',
  'unlock',
  'preflight',
  'publication_gate',
  'graders',
  'evals',
  'push_repo_memory',
  'update_cache_memory',
]);

/** Etiquetas que excluyen un issue de la admisión. */
const EXCLUDED_ISSUE_LABELS = Object.freeze([
  LABELS.inProgress,
  LABELS.needsHuman,
  'wontfix',
  'duplicate',
  'invalid',
  'question',
  'blocked',
  'on-hold',
  'epic',
  'planning',
]);

/** Pesos de prioridad por etiqueta, adaptados de Issue Monster. */
const PRIORITY_WEIGHTS = Object.freeze({
  security: 45,
  bug: 40,
  documentation: 35,
  tests: 30,
  enhancement: 25,
  feature: 25,
  'technical-debt': 20,
  refactor: 20,
});

/** Máximo de intentos/rondas antes de escalar a una persona. */
const MAX_REPAIR_ROUNDS = 2;

/** Enfriamiento mínimo sin actividad antes de reparar un PR. */
const FINISHER_COOLDOWN_MS = 10 * 60 * 1000;

/** Marcador del comentario de registro de intentos; solo lo escribe un job determinista. */
const ATTEMPT_LOG_MARKER = 'factory-attempt-log';

/** Identidad que publica el registro de intentos con el token del job. */
const ATTEMPT_LOG_AUTHOR = 'github-actions[bot]';

/** Roles de la fábrica que registran intentos. */
const ATTEMPT_ROLES = Object.freeze(['dispatcher', 'finisher']);

/** Máximo de entradas conservadas en el registro de intentos de un elemento. */
const MAX_ATTEMPT_LOG_ENTRIES = 50;

/** Patrón de una entrada oculta del registro de intentos. */
const ATTEMPT_ENTRY_PATTERN =
  /<!--\s*factory-attempt\s+role=(dispatcher|finisher)\s+key=([a-f0-9]{64}|-)\s+run=(\d+)\s+action=([a-z_]+)\s+at=(\d{4}-\d{2}-\d{2}T[0-9:.]+Z)\s*-->/g;

/** Máximo de issues aprobados evaluados por ejecución del Dispatcher. */
const MAX_DISPATCH_CANDIDATES = 30;

/** Longitud máxima del extracto del cuerpo del issue que se pasa al agente. */
const BODY_SNIPPET_MAX_LENGTH = 4000;

/**
 * Valida que un valor sea un objeto no nulo.
 * @param {unknown} value Valor recibido.
 * @param {string} name Nombre del parámetro para el mensaje de error.
 */
function assertObject(value, name) {
  if (value === null || typeof value !== 'object') {
    throw new TypeError(`${name} debe ser un objeto`);
  }
}

/**
 * Valida que un valor sea un arreglo.
 * @param {unknown} value Valor recibido.
 * @param {string} name Nombre del parámetro.
 */
function assertArray(value, name) {
  if (!Array.isArray(value)) {
    throw new TypeError(`${name} debe ser un arreglo`);
  }
}

/**
 * Valida que un valor sea una cadena no vacía.
 * @param {unknown} value Valor recibido.
 * @param {string} name Nombre del parámetro.
 */
function assertNonEmptyString(value, name) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new TypeError(`${name} debe ser una cadena no vacía`);
  }
}

/**
 * Valida que un valor sea un entero positivo.
 * @param {unknown} value Valor recibido.
 * @param {string} name Nombre del parámetro.
 */
function assertPositiveInteger(value, name) {
  if (!Number.isSafeInteger(value) || /** @type {number} */ (value) < 1) {
    throw new TypeError(`${name} debe ser un entero positivo`);
  }
}

/**
 * Valida que un valor sea una fecha válida.
 * @param {unknown} value Valor recibido.
 * @param {string} name Nombre del parámetro.
 */
function assertDate(value, name) {
  if (!(value instanceof Date) || Number.isNaN(value.getTime())) {
    throw new TypeError(`${name} debe ser una fecha válida`);
  }
}

/**
 * Valida las dependencias de github-script (cliente, contexto y core) antes de usar la API.
 * @param {{github?: any, context?: any, core?: any}} deps Dependencias.
 */
function assertScriptDeps(deps) {
  assertObject(deps, 'deps');
  assertObject(deps.github, 'deps.github');
  assertObject(deps.context, 'deps.context');
  assertObject(deps.core, 'deps.core');
  if (!deps.context.repo || !deps.context.repo.owner || !deps.context.repo.repo) {
    throw new TypeError('deps.context.repo debe incluir owner y repo');
  }
  if (typeof deps.github.paginate !== 'function' || !deps.github.rest) {
    throw new TypeError('deps.github debe ser un cliente Octokit autenticado');
  }
}

/**
 * Convierte una entrada opcional a número de elemento; vacío significa "no especificado".
 * @param {unknown} raw Valor de entrada.
 * @param {string} name Nombre del parámetro.
 * @returns {number | null}
 */
function parseOptionalItemNumber(raw, name) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return null;
  }
  const value = Number(String(raw).trim());
  assertPositiveInteger(value, name);
  return value;
}

/**
 * Devuelve los nombres de etiquetas en minúsculas.
 * @param {Array<string | {name?: string}> | undefined} labels Etiquetas de GitHub.
 * @returns {string[]}
 */
function labelNames(labels) {
  if (!Array.isArray(labels)) {
    return [];
  }
  return labels
    .map(label => (typeof label === 'string' ? label : label && label.name) || '')
    .filter(Boolean)
    .map(name => name.toLowerCase());
}

/**
 * Indica si la fecha cae en día laborable UTC (lunes a viernes).
 * @param {Date} date Fecha a evaluar.
 * @returns {boolean}
 */
function isWeekdayUtc(date) {
  assertDate(date, 'date');
  const day = date.getUTCDay();
  return day >= 1 && day <= 5;
}

/**
 * Indica si un rol de colaborador autoriza aprobar trabajo.
 * @param {string | undefined | null} role Rol (`role_name` o `permission`).
 * @returns {boolean}
 */
function isAuthorizedRole(role) {
  if (typeof role !== 'string') {
    return false;
  }
  return AUTHORIZED_ROLES.includes(role.toLowerCase());
}

/**
 * Indica si un PR abierto ocupa capacidad de código.
 * Cuenta PR de agentes conocidos y cualquier PR etiquetado `factory`, incluidos borradores.
 * @param {{user?: {login?: string} | null, labels?: Array<string | {name?: string}>}} pr PR de la API REST.
 * @returns {boolean}
 */
function isCodingPullRequest(pr) {
  assertObject(pr, 'pr');
  const login = (pr.user && pr.user.login) || '';
  if (CODING_AUTHORS.includes(login)) {
    return true;
  }
  return labelNames(pr.labels).includes(LABELS.factory);
}

/**
 * Calcula la capacidad compartida de código.
 * @param {{codingPullRequests: number[], pendingReservations: number[], activeRuns: number[], capacity?: number}} input Conteos por fuente.
 * @returns {{capacity: number, used: number, available: number, summary: string}}
 */
function computeCapacity(input) {
  assertObject(input, 'input');
  assertArray(input.codingPullRequests, 'input.codingPullRequests');
  assertArray(input.pendingReservations, 'input.pendingReservations');
  assertArray(input.activeRuns, 'input.activeRuns');
  const capacity = input.capacity === undefined ? DEFAULT_CAPACITY : input.capacity;
  assertPositiveInteger(capacity, 'input.capacity');
  const used = input.codingPullRequests.length + input.pendingReservations.length + input.activeRuns.length;
  const available = Math.max(0, capacity - used);
  const summary =
    `capacidad=${capacity} usados=${used} disponibles=${available} ` +
    `(PR de código abiertos=${input.codingPullRequests.length}, ` +
    `reservas pendientes=${input.pendingReservations.length}, ` +
    `ejecuciones activas=${input.activeRuns.length})`;
  return { capacity, used, available, summary };
}

/**
 * Calcula la puntuación de prioridad de un issue candidato.
 * @param {{labels?: Array<string | {name?: string}>, created_at: string}} issue Issue de la API REST.
 * @param {Date} now Fecha actual.
 * @returns {number}
 */
function scoreIssue(issue, now) {
  assertObject(issue, 'issue');
  assertDate(now, 'now');
  const names = labelNames(issue.labels);
  let score = 0;
  for (const [label, weight] of Object.entries(PRIORITY_WEIGHTS)) {
    if (names.includes(label)) {
      score += weight;
    }
  }
  const created = new Date(issue.created_at).getTime();
  if (!Number.isNaN(created)) {
    const ageDays = Math.max(0, (now.getTime() - created) / 86400000);
    score += Math.min(ageDays / 10, 20);
  }
  return score;
}

/**
 * Cuenta intentos previos de la fábrica cerrados sin fusionar para un issue.
 * @param {Array<{state: string, labels: string[]}>} linked PR vinculados.
 * @returns {number}
 */
function countFailedFactoryAttempts(linked) {
  assertArray(linked, 'linked');
  return linked.filter(pr => pr.state === 'CLOSED' && pr.labels.includes(LABELS.factory)).length;
}

/**
 * Aplica el filtro determinista de elegibilidad de un issue (sin llamadas de red).
 * Cada aprobación concede un único intento del Dispatcher: el job de registro consume la etiqueta
 * y, para reintentar, un mantenedor vuelve a aplicarla. La compuerta de la misma ejecución no exige
 * la etiqueta (ya consumida), pero sí el evento de aprobación vigente.
 * @param {{number: number, state?: string, pull_request?: unknown, assignees?: unknown[] | null, labels?: Array<string | {name?: string}>}} issue Issue.
 * @param {{linkedPullRequests: Array<{state: string, labels: string[]}>, approvalRole: string | null, untrustedEditors: string[], attemptsSinceApproval: number, requireApprovedLabel: boolean}} facts Hechos ya consultados.
 * @returns {{eligible: boolean, reason: string}}
 */
function evaluateIssueEligibility(issue, facts) {
  assertObject(issue, 'issue');
  assertObject(facts, 'facts');
  assertArray(facts.linkedPullRequests, 'facts.linkedPullRequests');
  assertArray(facts.untrustedEditors, 'facts.untrustedEditors');
  if (!Number.isSafeInteger(facts.attemptsSinceApproval) || facts.attemptsSinceApproval < 0) {
    throw new TypeError('facts.attemptsSinceApproval debe ser un entero no negativo');
  }
  if (typeof facts.requireApprovedLabel !== 'boolean') {
    throw new TypeError('facts.requireApprovedLabel debe ser booleano');
  }
  if (issue.pull_request) {
    return { eligible: false, reason: 'es un pull request' };
  }
  if (issue.state && issue.state !== 'open') {
    return { eligible: false, reason: 'no está abierto' };
  }
  const names = labelNames(issue.labels);
  if (facts.requireApprovedLabel && !names.includes(LABELS.approved)) {
    return { eligible: false, reason: `sin etiqueta ${LABELS.approved}` };
  }
  const excluded = names.find(name => EXCLUDED_ISSUE_LABELS.includes(name));
  if (excluded) {
    return { eligible: false, reason: `etiqueta excluida ${excluded}` };
  }
  if (Array.isArray(issue.assignees) && issue.assignees.length > 0) {
    return { eligible: false, reason: 'ya tiene responsables asignados' };
  }
  if (!isAuthorizedRole(facts.approvalRole)) {
    return { eligible: false, reason: `${LABELS.approved} no fue aplicada por un mantenedor autorizado` };
  }
  if (facts.untrustedEditors.length > 0) {
    return {
      eligible: false,
      reason: `editado tras la aprobación por ${facts.untrustedEditors.map(login => `@${login}`).join(', ')} sin permiso de escritura; vuelve a aprobar`,
    };
  }
  const active = facts.linkedPullRequests.find(pr => pr.state === 'OPEN' || pr.state === 'MERGED');
  if (active) {
    return { eligible: false, reason: `ya tiene un PR vinculado en estado ${active.state}` };
  }
  const failedAttempts = countFailedFactoryAttempts(facts.linkedPullRequests);
  if (failedAttempts >= MAX_REPAIR_ROUNDS) {
    return { eligible: false, reason: `${failedAttempts} intentos de la fábrica cerrados sin fusionar; requiere revisión humana` };
  }
  if (facts.attemptsSinceApproval > 0) {
    return { eligible: false, reason: `ya se intentó tras la última aprobación; vuelve a aplicar ${LABELS.approved} para reintentar` };
  }
  return { eligible: true, reason: 'elegible' };
}

/**
 * Calcula la clave de trabajo del Finisher (SHA de cabecera + huella de checks y comentarios).
 * @param {string} headSha SHA de la cabecera del PR.
 * @param {string[]} failedChecks Nombres de checks fallidos.
 * @param {string[]} threadIds Identificadores de hilos de revisión sin resolver.
 * @returns {string}
 */
function computeWorkKey(headSha, failedChecks, threadIds) {
  assertNonEmptyString(headSha, 'headSha');
  assertArray(failedChecks, 'failedChecks');
  assertArray(threadIds, 'threadIds');
  const payload = JSON.stringify({
    head: headSha,
    checks: [...new Set(failedChecks)].sort(),
    threads: [...new Set(threadIds)].sort(),
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

/**
 * Indica si un comentario es el registro de intentos publicado por la identidad de confianza.
 * @param {{body?: string | null, user?: {login?: string} | null} | null | undefined} comment Comentario.
 * @returns {boolean}
 */
function isAttemptLogComment(comment) {
  return Boolean(
    comment &&
      comment.user &&
      comment.user.login === ATTEMPT_LOG_AUTHOR &&
      String(comment.body || '').startsWith(`<!-- ${ATTEMPT_LOG_MARKER} -->`)
  );
}

/**
 * Da formato a una entrada del registro de intentos (línea legible con marcador oculto).
 * @param {{role: string, key: string | null | undefined, runId: number, action: string, at: Date, runUrl?: string}} entry Entrada.
 * @returns {string}
 */
function formatAttemptEntry(entry) {
  assertObject(entry, 'entry');
  if (!ATTEMPT_ROLES.includes(entry.role)) {
    throw new TypeError(`entry.role debe ser uno de: ${ATTEMPT_ROLES.join(', ')}`);
  }
  const key = entry.key === null || entry.key === undefined || entry.key === '' ? '-' : entry.key;
  if (key !== '-' && !/^[a-f0-9]{64}$/.test(key)) {
    throw new TypeError('entry.key debe ser un SHA-256 hexadecimal o vacío');
  }
  assertPositiveInteger(entry.runId, 'entry.runId');
  if (typeof entry.action !== 'string' || !/^[a-z_]+$/.test(entry.action)) {
    throw new TypeError('entry.action debe ser una acción en minúsculas');
  }
  assertDate(entry.at, 'entry.at');
  if (entry.runUrl !== undefined && (typeof entry.runUrl !== 'string' || !/^https:\/\/[^\s()<>]+$/.test(entry.runUrl))) {
    throw new TypeError('entry.runUrl debe ser una URL https sin espacios');
  }
  const at = entry.at.toISOString();
  const run = entry.runUrl ? `[ejecución ${entry.runId}](${entry.runUrl})` : `ejecución ${entry.runId}`;
  return `- ${at} · ${entry.role} · ${run} · acción: ${entry.action} <!-- factory-attempt role=${entry.role} key=${key} run=${entry.runId} action=${entry.action} at=${at} -->`;
}

/**
 * Extrae las entradas de un rol del registro de intentos, solo desde comentarios de confianza.
 * El agente no puede escribir este registro: lo publica un job determinista tras el agente.
 * @param {Array<{body?: string | null, user?: {login?: string} | null}>} comments Comentarios del issue o PR.
 * @param {string} role Rol (`dispatcher` o `finisher`).
 * @returns {Array<{role: string, key: string | null, runId: number, action: string, at: string}>}
 */
function parseAttemptLog(comments, role) {
  assertArray(comments, 'comments');
  if (!ATTEMPT_ROLES.includes(role)) {
    throw new TypeError(`role debe ser uno de: ${ATTEMPT_ROLES.join(', ')}`);
  }
  const entries = [];
  for (const comment of comments) {
    if (!isAttemptLogComment(comment)) {
      continue;
    }
    for (const match of String(comment.body).matchAll(ATTEMPT_ENTRY_PATTERN)) {
      if (match[1] === role) {
        entries.push({ role: match[1], key: match[2] === '-' ? null : match[2], runId: Number(match[3]), action: match[4], at: match[5] });
      }
    }
  }
  return entries;
}

/**
 * Clasifica check runs de la cabecera del PR, ignorando jobs propios de GH-AW.
 * @param {Array<{name: string, status: string, conclusion: string | null}>} checkRuns Check runs.
 * @returns {{failed: string[], pending: string[]}}
 */
function classifyCheckRuns(checkRuns) {
  assertArray(checkRuns, 'checkRuns');
  const failed = new Set();
  const pending = new Set();
  for (const run of checkRuns) {
    if (!run || GH_AW_JOB_NAMES.includes(run.name)) {
      continue;
    }
    if (run.status !== 'completed') {
      pending.add(run.name);
    } else if (['failure', 'timed_out', 'startup_failure'].includes(String(run.conclusion))) {
      failed.add(run.name);
    }
  }
  return { failed: [...failed].sort(), pending: [...pending].sort() };
}

/**
 * Filtra hilos de revisión sin resolver y no obsoletos cuyo primer comentario es de confianza.
 * @param {Array<{id: string, isResolved: boolean, isOutdated: boolean, comments?: {nodes?: Array<any>}}>} threads Hilos.
 * @returns {Array<{id: string, path: string, line: number | null, author: string, body: string, url: string}>}
 */
function trustedUnresolvedThreads(threads) {
  assertArray(threads, 'threads');
  const result = [];
  for (const thread of threads) {
    if (!thread || thread.isResolved || thread.isOutdated) {
      continue;
    }
    const first = thread.comments && Array.isArray(thread.comments.nodes) ? thread.comments.nodes[0] : null;
    if (!first) {
      continue;
    }
    const author = (first.author && first.author.login) || '';
    const trusted = TRUSTED_ASSOCIATIONS.includes(first.authorAssociation) || TRUSTED_REVIEW_BOTS.includes(author);
    if (!trusted) {
      continue;
    }
    result.push({
      id: thread.id,
      path: first.path || '',
      line: Number.isSafeInteger(first.line) ? first.line : null,
      author,
      body: String(first.body || '').replace(/\s+/g, ' ').trim().slice(0, 600),
      url: first.url || '',
    });
  }
  return result;
}

/**
 * Decide la acción del Finisher para un PR a partir de hechos deterministas.
 * Una clave ya intentada sin cambios o dos reparaciones previas llevan a un único escalado.
 * @param {{draft: boolean, state: string, sameRepository: boolean, labels: Array<string | {name?: string}>, lastActivity: string}} pr Datos del PR.
 * @param {{failedChecks: string[], pendingChecks: string[], threadIds: string[], markers: {rounds: number, keys: string[], escalated: boolean}, workKey: string}} facts Hechos.
 * @param {Date} now Fecha actual.
 * @returns {{mode: 'repair' | 'escalate' | 'skip', reason: string}}
 */
function decideFinisherAction(pr, facts, now) {
  assertObject(pr, 'pr');
  assertObject(facts, 'facts');
  assertObject(facts.markers, 'facts.markers');
  assertArray(facts.markers.keys, 'facts.markers.keys');
  assertDate(now, 'now');
  const names = labelNames(pr.labels);
  if (pr.state !== 'open' || pr.draft) {
    return { mode: 'skip', reason: 'cerrado o borrador' };
  }
  if (!pr.sameRepository) {
    return { mode: 'skip', reason: 'PR desde fork' };
  }
  if (!names.includes(LABELS.factory)) {
    return { mode: 'skip', reason: `sin etiqueta ${LABELS.factory}` };
  }
  if (names.includes(LABELS.noFinisher) || names.includes(LABELS.needsHuman)) {
    return { mode: 'skip', reason: 'excluido o ya escalado' };
  }
  if (facts.pendingChecks.length > 0) {
    return { mode: 'skip', reason: 'checks pendientes' };
  }
  if (facts.failedChecks.length === 0 && facts.threadIds.length === 0) {
    return { mode: 'skip', reason: 'sin trabajo accionable' };
  }
  const last = new Date(pr.lastActivity).getTime();
  if (Number.isNaN(last) || now.getTime() - last < FINISHER_COOLDOWN_MS) {
    return { mode: 'skip', reason: 'en enfriamiento (actividad reciente)' };
  }
  if (facts.markers.escalated) {
    return { mode: 'skip', reason: 'el escalado ya se intentó; requiere a una persona' };
  }
  if (facts.markers.keys.includes(facts.workKey)) {
    return { mode: 'escalate', reason: 'la reparación anterior no cambió la cabecera, los checks ni los comentarios' };
  }
  if (facts.markers.rounds >= MAX_REPAIR_ROUNDS) {
    return { mode: 'escalate', reason: `se alcanzaron ${MAX_REPAIR_ROUNDS} rondas de reparación` };
  }
  return { mode: 'repair', reason: 'checks fallidos o comentarios sin resolver' };
}

/**
 * Extrae el grupo de concurrencia a nivel de flujo de un archivo lock (forma de cadena u objeto).
 * @param {string} content Contenido YAML del lock.
 * @returns {string | null}
 */
function workflowConcurrencyGroup(content) {
  if (typeof content !== 'string') {
    return null;
  }
  const unquote = value => value.trim().replace(/^(["'])(.*)\1$/, '$2');
  const lines = content.split(/\r?\n/);
  const start = lines.findIndex(line => /^concurrency:/.test(line));
  if (start < 0) {
    return null;
  }
  const inline = lines[start].match(/^concurrency:[ \t]*([^#\s].*)$/);
  if (inline) {
    return unquote(inline[1]);
  }
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.trim() === '') {
      continue;
    }
    if (!/^[ \t]/.test(line)) {
      break;
    }
    const match = line.match(/^[ \t]+group:[ \t]*(.+?)[ \t]*$/);
    if (match) {
      return unquote(match[1]);
    }
  }
  return null;
}

/**
 * Devuelve los archivos lock que declaran el grupo de concurrencia compartido a nivel de flujo.
 * @param {Array<{path: string, content: string}>} files Archivos lock de la rama por defecto.
 * @param {string} group Grupo de concurrencia.
 * @returns {string[]}
 */
function cooperatingWorkflowFiles(files, group) {
  assertArray(files, 'files');
  assertNonEmptyString(group, 'group');
  return files.filter(file => file && workflowConcurrencyGroup(file.content) === group).map(file => file.path);
}

/**
 * Lee los archivos lock de flujos desde un checkout de confianza de la rama por defecto.
 * @param {string} workspace Raíz del checkout.
 * @returns {Array<{path: string, content: string}>}
 */
function readWorkflowLockFiles(workspace) {
  assertNonEmptyString(workspace, 'workspace');
  const fs = require('node:fs');
  const path = require('node:path');
  const dir = path.join(workspace, '.github', 'workflows');
  if (!fs.existsSync(dir)) {
    throw new Error(`No existe el directorio de flujos ${dir}`);
  }
  return fs
    .readdirSync(dir)
    .filter(name => name.endsWith('.lock.yml'))
    .sort()
    .map(name => ({ path: `.github/workflows/${name}`, content: fs.readFileSync(path.join(dir, name), 'utf8') }));
}

/**
 * Proyecta metadatos públicos de ejecuciones para Dreamer.
 * Devuelve `null` si el esquema no es válido (dato no disponible).
 * @param {unknown} payloads Respuestas de `/actions/workflows/{id}/runs`.
 * @param {number[]} workflowIds Flujos mantenidos permitidos.
 * @param {number} maxRuns Máximo de ejecuciones totales.
 * @returns {Array<{id: number, workflow_id: number, created_at: string, outcome: string}> | null}
 */
function projectPublicRuns(payloads, workflowIds, maxRuns) {
  assertPositiveInteger(maxRuns, 'maxRuns');
  if (!Array.isArray(payloads) || !Array.isArray(workflowIds)) {
    return null;
  }
  const allowed = new Set(workflowIds);
  const runs = [];
  for (const payload of payloads) {
    if (!payload || typeof payload !== 'object' || !Array.isArray(payload.workflow_runs)) {
      return null;
    }
    for (const run of payload.workflow_runs) {
      if (!run || !Number.isSafeInteger(run.id) || !Number.isSafeInteger(run.workflow_id) || typeof run.created_at !== 'string') {
        return null;
      }
      if (!allowed.has(run.workflow_id)) {
        continue;
      }
      runs.push({
        id: run.id,
        workflow_id: run.workflow_id,
        created_at: run.created_at,
        outcome: String(run.conclusion || run.status || 'unknown'),
      });
    }
  }
  runs.sort((a, b) => b.created_at.localeCompare(a.created_at));
  return runs.slice(0, maxRuns);
}

/**
 * Obtiene los PR vinculados a un issue con paginación completa de la línea de tiempo.
 * @param {{github: any, context: any, core: any}} deps Dependencias de github-script.
 * @param {number} issueNumber Número del issue.
 * @returns {Promise<Array<{number: number, state: string, author: string, labels: string[], title: string}>>}
 */
async function fetchLinkedPullRequests(deps, issueNumber) {
  assertScriptDeps(deps);
  assertPositiveInteger(issueNumber, 'issueNumber');
  const { github, context } = deps;
  const query = `
    query($owner: String!, $repo: String!, $number: Int!, $cursor: String) {
      repository(owner: $owner, name: $repo) {
        issue(number: $number) {
          timelineItems(first: 100, after: $cursor, itemTypes: [CROSS_REFERENCED_EVENT, CONNECTED_EVENT]) {
            pageInfo { hasNextPage endCursor }
            nodes {
              __typename
              ... on CrossReferencedEvent { source { __typename ... on PullRequest { number state title author { login } labels(first: 50) { nodes { name } } } } }
              ... on ConnectedEvent { subject { __typename ... on PullRequest { number state title author { login } labels(first: 50) { nodes { name } } } } }
            }
          }
        }
      }
    }`;
  const found = new Map();
  let cursor = null;
  for (let page = 0; page < 20; page += 1) {
    const result = await github.graphql(query, { owner: context.repo.owner, repo: context.repo.repo, number: issueNumber, cursor });
    const timeline = result && result.repository && result.repository.issue && result.repository.issue.timelineItems;
    if (!timeline) {
      throw new Error(`No se pudo leer la línea de tiempo del issue #${issueNumber}`);
    }
    for (const node of timeline.nodes || []) {
      const pr = (node && (node.source || node.subject)) || null;
      if (pr && pr.__typename === 'PullRequest') {
        found.set(pr.number, {
          number: pr.number,
          state: pr.state,
          title: pr.title || '',
          author: (pr.author && pr.author.login) || '',
          labels: ((pr.labels && pr.labels.nodes) || []).map(label => String(label.name).toLowerCase()),
        });
      }
    }
    if (!timeline.pageInfo || !timeline.pageInfo.hasNextPage) {
      return [...found.values()];
    }
    cursor = timeline.pageInfo.endCursor;
  }
  throw new Error(`Paginación incompleta de la línea de tiempo del issue #${issueNumber}`);
}

/**
 * Obtiene el rol de repositorio de un usuario (null si no es colaborador).
 * @param {{github: any, context: any, core: any}} deps Dependencias de github-script.
 * @param {string} login Usuario.
 * @returns {Promise<string | null>}
 */
async function fetchActorRole(deps, login) {
  assertScriptDeps(deps);
  assertNonEmptyString(login, 'login');
  const { github, context } = deps;
  try {
    const { data } = await github.rest.repos.getCollaboratorPermissionLevel({ ...context.repo, username: login });
    return data.role_name || data.permission || null;
  } catch (error) {
    if (error && /** @type {any} */ (error).status === 404) {
      return null;
    }
    throw error;
  }
}

/**
 * Reúne los hechos de aprobación: quién aplicó por última vez `factory:approved`, cuándo, y quién
 * sin permiso de escritura editó el título o el cuerpo después (lo que invalida la aprobación).
 * @param {{github: any, context: any, core: any}} deps Dependencias de github-script.
 * @param {number} issueNumber Número del issue.
 * @returns {Promise<{actor: string | null, role: string | null, approvedAt: string | null, untrustedEditors: string[]}>}
 */
async function fetchApprovalFacts(deps, issueNumber) {
  assertScriptDeps(deps);
  assertPositiveInteger(issueNumber, 'issueNumber');
  const { github, context } = deps;
  const events = await github.paginate(github.rest.issues.listEvents, {
    ...context.repo,
    issue_number: issueNumber,
    per_page: 100,
  });
  const labeled = events
    .filter(event => event.event === 'labeled' && event.label && String(event.label.name).toLowerCase() === LABELS.approved)
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  const latest = labeled[0];
  const actor = latest && latest.actor && latest.actor.login ? latest.actor.login : null;
  if (!actor) {
    return { actor: null, role: null, approvedAt: null, untrustedEditors: [] };
  }
  const approvedAt = String(latest.created_at);
  const approvedMs = Date.parse(approvedAt);
  if (Number.isNaN(approvedMs)) {
    throw new Error(`Fecha de aprobación inválida en el issue #${issueNumber}`);
  }
  const role = await fetchActorRole(deps, actor);

  const editors = new Set();
  for (const event of events) {
    if (event.event === 'renamed' && Date.parse(event.created_at) >= approvedMs) {
      editors.add((event.actor && event.actor.login) || '');
    }
  }
  // Marcas de tiempo con resolución de segundos: una edición en el mismo segundo también invalida.
  const query = `query($owner: String!, $repo: String!, $number: Int!, $cursor: String) {
      repository(owner: $owner, name: $repo) {
        issue(number: $number) {
          userContentEdits(first: 100, after: $cursor) { pageInfo { hasNextPage endCursor } nodes { editedAt editor { login } } }
        }
      }
    }`;
  let cursor = null;
  let complete = false;
  for (let page = 0; page < 20 && !complete; page += 1) {
    const result = await github.graphql(query, { owner: context.repo.owner, repo: context.repo.repo, number: issueNumber, cursor });
    const edits = result && result.repository && result.repository.issue && result.repository.issue.userContentEdits;
    if (!edits) {
      throw new Error(`No se pudo leer el historial de edición del issue #${issueNumber}`);
    }
    for (const edit of edits.nodes || []) {
      if (edit && Date.parse(edit.editedAt) >= approvedMs) {
        editors.add((edit.editor && edit.editor.login) || '');
      }
    }
    complete = !edits.pageInfo || !edits.pageInfo.hasNextPage;
    cursor = edits.pageInfo ? edits.pageInfo.endCursor : null;
  }
  if (!complete) {
    throw new Error(`Paginación incompleta del historial de edición del issue #${issueNumber}`);
  }
  const untrustedEditors = [];
  for (const login of editors) {
    if (!login || !isAuthorizedRole(await fetchActorRole(deps, login))) {
      untrustedEditors.push(login || 'desconocido');
    }
  }
  return { actor, role, approvedAt, untrustedEditors };
}

/**
 * Evalúa la salud del CI requerido en la cabecera actual de la rama por defecto.
 * CI ausente o pendiente es desconocido, no exitoso.
 * @param {{github: any, context: any, core: any}} deps Dependencias de github-script.
 * @param {string} defaultBranch Rama por defecto.
 * @returns {Promise<{healthy: boolean, reason: string}>}
 */
async function fetchCiHealth(deps, defaultBranch) {
  assertScriptDeps(deps);
  assertNonEmptyString(defaultBranch, 'defaultBranch');
  const { github, context } = deps;
  const { data: branch } = await github.rest.repos.getBranch({ ...context.repo, branch: defaultBranch });
  const headSha = branch.commit.sha;
  const { data } = await github.rest.actions.listWorkflowRuns({
    ...context.repo,
    workflow_id: REQUIRED_CI_WORKFLOW,
    branch: defaultBranch,
    head_sha: headSha,
    per_page: 20,
  });
  const runs = (data.workflow_runs || []).filter(run => run.head_sha === headSha && run.event !== 'pull_request');
  if (runs.length === 0) {
    return { healthy: false, reason: `sin ejecución de ${REQUIRED_CI_WORKFLOW} para ${defaultBranch}@${headSha.slice(0, 7)} (estado desconocido)` };
  }
  const latest = runs.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())[0];
  if (latest.status !== 'completed') {
    return { healthy: false, reason: `${REQUIRED_CI_WORKFLOW} en curso en ${headSha.slice(0, 7)} (pendiente no es exitoso)` };
  }
  if (latest.conclusion !== 'success') {
    return { healthy: false, reason: `${REQUIRED_CI_WORKFLOW} terminó con ${latest.conclusion} en ${headSha.slice(0, 7)}` };
  }
  return { healthy: true, reason: `${REQUIRED_CI_WORKFLOW} exitoso en ${headSha.slice(0, 7)}` };
}

/**
 * Obtiene los flujos registrados en GitHub, indexados por ruta.
 * @param {{github: any, context: any, core: any}} deps Dependencias de github-script.
 * @returns {Promise<Map<string, number>>} Mapa ruta → identificador numérico del flujo.
 */
async function fetchRegisteredWorkflowIds(deps) {
  assertScriptDeps(deps);
  const { github, context } = deps;
  const workflows = await github.paginate(github.rest.actions.listRepoWorkflows, { ...context.repo, per_page: 100 });
  return new Map(workflows.map(workflow => [workflow.path, workflow.id]));
}

/**
 * Lee la capacidad compartida con paginación completa usando el token del job (no filtrado por integridad).
 * @param {{github: any, context: any, core: any}} deps Dependencias de github-script.
 * @param {{lockFiles: Array<{path: string, content: string}>, currentRunId: number, capacity?: number}} options Opciones.
 * @returns {Promise<{capacity: number, used: number, available: number, summary: string}>}
 */
async function fetchCapacity(deps, options) {
  assertScriptDeps(deps);
  assertObject(options, 'options');
  assertArray(options.lockFiles, 'options.lockFiles');
  assertPositiveInteger(options.currentRunId, 'options.currentRunId');
  const { github, context, core } = deps;

  const openPulls = await github.paginate(github.rest.pulls.list, { ...context.repo, state: 'open', per_page: 100 });
  const codingPullRequests = openPulls.filter(isCodingPullRequest).map(pr => pr.number);

  const reserved = await github.paginate(github.rest.issues.listForRepo, {
    ...context.repo,
    state: 'open',
    labels: LABELS.inProgress,
    per_page: 100,
  });
  const pendingReservations = [];
  for (const issue of reserved.filter(item => !item.pull_request)) {
    const linked = await fetchLinkedPullRequests(deps, issue.number);
    if (linked.length === 0) {
      pendingReservations.push(issue.number);
    }
  }

  const cooperating = cooperatingWorkflowFiles(options.lockFiles, CODING_CONCURRENCY_GROUP);
  if (cooperating.length === 0) {
    throw new Error(`No se encontraron flujos con el grupo ${CODING_CONCURRENCY_GROUP} en la rama por defecto`);
  }
  const registered = await fetchRegisteredWorkflowIds(deps);
  const activeRuns = [];
  for (const file of cooperating) {
    const workflowId = registered.get(file);
    if (workflowId === undefined) {
      // Un flujo aún no registrado en GitHub no puede tener ejecuciones; cualquier otro error de lectura falla.
      core.info(`${file} aún no está registrado en GitHub: 0 ejecuciones activas`);
      continue;
    }
    const runs = await github.paginate(github.rest.actions.listWorkflowRuns, {
      ...context.repo,
      workflow_id: workflowId,
      status: 'in_progress',
      per_page: 100,
    });
    for (const run of runs) {
      if (run.id !== options.currentRunId) {
        activeRuns.push(run.id);
      }
    }
  }

  const result = computeCapacity({ codingPullRequests, pendingReservations, activeRuns, capacity: options.capacity });
  core.info(`Flujos cooperantes: ${cooperating.join(', ')}`);
  core.info(`Capacidad: ${result.summary}`);
  core.info(`PR de código: ${codingPullRequests.map(n => `#${n}`).join(', ') || 'ninguno'}`);
  return result;
}

/**
 * Evalúa un issue concreto con todos los hechos necesarios.
 * @param {{github: any, context: any, core: any}} deps Dependencias de github-script.
 * @param {any} issue Issue de la API REST.
 * @param {{currentRunId: number, requireApprovedLabel: boolean}} options Ejecución actual (su propio registro no cuenta) y si se exige la etiqueta.
 * @returns {Promise<{eligible: boolean, reason: string}>}
 */
async function checkIssue(deps, issue, options) {
  assertScriptDeps(deps);
  assertObject(issue, 'issue');
  assertObject(options, 'options');
  assertPositiveInteger(options.currentRunId, 'options.currentRunId');
  const currentRunId = options.currentRunId;
  const { github, context } = deps;
  const linked = await fetchLinkedPullRequests(deps, issue.number);
  const approval = await fetchApprovalFacts(deps, issue.number);
  const comments = await github.paginate(github.rest.issues.listComments, { ...context.repo, issue_number: issue.number, per_page: 100 });
  const approvedMs = approval.approvedAt ? Date.parse(approval.approvedAt) : Number.POSITIVE_INFINITY;
  const attemptsSinceApproval = parseAttemptLog(comments, 'dispatcher').filter(
    attempt => attempt.runId !== currentRunId && Date.parse(attempt.at) >= approvedMs
  ).length;
  return evaluateIssueEligibility(issue, {
    linkedPullRequests: linked,
    approvalRole: approval.role,
    untrustedEditors: approval.untrustedEditors,
    attemptsSinceApproval,
    requireApprovedLabel: options.requireApprovedLabel,
  });
}

/**
 * Selecciona de forma determinista un único issue aprobado y elegible para el Dispatcher.
 * @param {{github: any, context: any, core: any}} deps Dependencias de github-script.
 * @param {{issueNumber: number | null, now: Date, currentRunId: number, requireApprovedLabel: boolean}} options Issue explícito (manual), fecha, ejecución actual y si se exige la etiqueta.
 * @returns {Promise<{issue: any | null, reason: string, considered: string[]}>}
 */
async function selectDispatchIssue(deps, options) {
  assertScriptDeps(deps);
  assertObject(options, 'options');
  assertDate(options.now, 'options.now');
  assertPositiveInteger(options.currentRunId, 'options.currentRunId');
  const { github, context } = deps;
  let candidates;
  if (options.issueNumber !== null) {
    assertPositiveInteger(options.issueNumber, 'options.issueNumber');
    const { data } = await github.rest.issues.get({ ...context.repo, issue_number: options.issueNumber });
    candidates = [data];
  } else {
    const approved = await github.paginate(github.rest.issues.listForRepo, {
      ...context.repo,
      state: 'open',
      labels: LABELS.approved,
      per_page: 100,
    });
    candidates = approved
      .filter(item => !item.pull_request)
      .sort((a, b) => scoreIssue(b, options.now) - scoreIssue(a, options.now))
      .slice(0, MAX_DISPATCH_CANDIDATES);
  }
  const considered = [];
  for (const issue of candidates) {
    const verdict = await checkIssue(deps, issue, {
      currentRunId: options.currentRunId,
      requireApprovedLabel: options.requireApprovedLabel,
    });
    considered.push(`#${issue.number}: ${verdict.reason}`);
    if (verdict.eligible) {
      return { issue, reason: `#${issue.number} seleccionado`, considered };
    }
  }
  return { issue: null, reason: 'no hay issues aprobados elegibles', considered };
}

/**
 * Resume el cuerpo de un issue para el agente (dato no confiable, acotado).
 * @param {{number: number, title: string, body?: string | null, labels?: Array<string | {name?: string}>}} issue Issue.
 * @returns {string}
 */
function issueContext(issue) {
  assertObject(issue, 'issue');
  const body = String(issue.body || '').trim();
  const snippet = body.length > BODY_SNIPPET_MAX_LENGTH ? `${body.slice(0, BODY_SNIPPET_MAX_LENGTH)}…` : body;
  return `#${issue.number} | etiquetas=${labelNames(issue.labels).join(', ') || 'ninguna'}\nTítulo: ${issue.title}\n\n${snippet || '(sin cuerpo)'}`;
}

/**
 * Obtiene la rama por defecto del repositorio (fuente de definiciones de confianza).
 * @param {{github: any, context: any, core: any}} deps Dependencias de github-script.
 * @returns {Promise<string>}
 */
async function fetchDefaultBranch(deps) {
  assertScriptDeps(deps);
  const { github, context } = deps;
  const { data } = await github.rest.repos.get({ ...context.repo });
  assertNonEmptyString(data.default_branch, 'default_branch');
  return data.default_branch;
}

/**
 * Política de admisión compartida por la preselección y la compuerta de publicación del Dispatcher.
 * Una denegación de política devuelve `admitted=false`; los errores de lectura se propagan.
 * @param {{github: any, context: any, core: any}} deps Dependencias de github-script.
 * @param {{phase: 'preflight' | 'gate', issueNumber: number | null, now: Date, workspace: string, currentRunId: number, ref: string}} options Opciones.
 * @returns {Promise<{admitted: boolean, reason: string, issue: any | null}>}
 */
async function evaluateDispatchAdmission(deps, options) {
  assertScriptDeps(deps);
  assertObject(options, 'options');
  assertDate(options.now, 'options.now');
  assertNonEmptyString(options.ref, 'options.ref');
  if (options.phase !== 'preflight' && options.phase !== 'gate') {
    throw new TypeError("options.phase debe ser 'preflight' o 'gate'");
  }
  const { core } = deps;
  const denied = reason => ({ admitted: false, reason, issue: null });

  if (options.phase === 'preflight' && !isWeekdayUtc(options.now)) {
    return denied('fin de semana UTC: no se admite trabajo de código nuevo');
  }
  if (options.phase === 'gate' && options.issueNumber === null) {
    throw new TypeError('La compuerta requiere el issue seleccionado');
  }
  const defaultBranch = await fetchDefaultBranch(deps);
  if (options.ref !== `refs/heads/${defaultBranch}`) {
    return denied(`solo se admite trabajo desde ${defaultBranch} (ref actual ${options.ref})`);
  }

  const ci = await fetchCiHealth(deps, defaultBranch);
  if (!ci.healthy) {
    return denied(`CI requerido no saludable: ${ci.reason}`);
  }

  const capacity = await fetchCapacity(deps, {
    lockFiles: readWorkflowLockFiles(options.workspace),
    currentRunId: options.currentRunId,
  });
  if (capacity.available < 1) {
    return denied(`sin capacidad de código: ${capacity.summary}`);
  }

  const selection = await selectDispatchIssue(deps, {
    issueNumber: options.issueNumber,
    now: options.now,
    currentRunId: options.currentRunId,
    requireApprovedLabel: options.phase === 'preflight',
  });
  for (const line of selection.considered) {
    core.info(line);
  }
  if (!selection.issue) {
    return denied(selection.reason);
  }
  return { admitted: true, reason: `${selection.reason}; ${capacity.summary}; ${ci.reason}`, issue: selection.issue };
}

/**
 * Lee todos los hilos de revisión de un PR con paginación completa.
 * @param {{github: any, context: any, core: any}} deps Dependencias de github-script.
 * @param {number} prNumber Número del PR.
 * @returns {Promise<any[]>}
 */
async function fetchReviewThreads(deps, prNumber) {
  assertScriptDeps(deps);
  assertPositiveInteger(prNumber, 'prNumber');
  const { github, context } = deps;
  const query = `
    query($owner: String!, $repo: String!, $number: Int!, $cursor: String) {
      repository(owner: $owner, name: $repo) {
        pullRequest(number: $number) {
          reviewThreads(first: 100, after: $cursor) {
            pageInfo { hasNextPage endCursor }
            nodes {
              id isResolved isOutdated
              comments(first: 1) { nodes { author { login } authorAssociation body path line url } }
            }
          }
        }
      }
    }`;
  const threads = [];
  let cursor = null;
  for (let page = 0; page < 20; page += 1) {
    const result = await github.graphql(query, { owner: context.repo.owner, repo: context.repo.repo, number: prNumber, cursor });
    const connection = result && result.repository && result.repository.pullRequest && result.repository.pullRequest.reviewThreads;
    if (!connection) {
      throw new Error(`No se pudieron leer los hilos de revisión del PR #${prNumber}`);
    }
    threads.push(...(connection.nodes || []));
    if (!connection.pageInfo || !connection.pageInfo.hasNextPage) {
      return threads;
    }
    cursor = connection.pageInfo.endCursor;
  }
  throw new Error(`Paginación incompleta de hilos de revisión del PR #${prNumber}`);
}

/**
 * Reúne los hechos deterministas de un PR y decide la acción del Finisher.
 * @param {{github: any, context: any, core: any}} deps Dependencias de github-script.
 * @param {any} pr PR de la API REST.
 * @param {Date} now Fecha actual.
 * @param {number} currentRunId Ejecución actual (su propio registro de intento no cuenta al reejecutarse).
 * @returns {Promise<{mode: 'repair' | 'escalate' | 'skip', reason: string, workKey: string, rounds: number, failedChecks: string[], threads: any[]}>}
 */
async function evaluatePullRequestForFinisher(deps, pr, now, currentRunId) {
  assertScriptDeps(deps);
  assertObject(pr, 'pr');
  assertDate(now, 'now');
  assertPositiveInteger(currentRunId, 'currentRunId');
  const { github, context } = deps;
  const headSha = pr.head.sha;
  const checkRuns = await github.paginate(github.rest.checks.listForRef, { ...context.repo, ref: headSha, per_page: 100 });
  const checks = classifyCheckRuns(checkRuns);
  const threads = trustedUnresolvedThreads(await fetchReviewThreads(deps, pr.number));
  const comments = await github.paginate(github.rest.issues.listComments, { ...context.repo, issue_number: pr.number, per_page: 100 });
  const attempts = parseAttemptLog(comments, 'finisher').filter(attempt => attempt.runId !== currentRunId);
  const repairs = attempts.filter(attempt => attempt.action === 'repair');
  const markers = {
    rounds: repairs.length,
    keys: repairs.map(attempt => attempt.key).filter(key => key !== null),
    escalated: attempts.some(attempt => attempt.action === 'escalate'),
  };
  const commits = await github.paginate(github.rest.pulls.listCommits, { ...context.repo, pull_number: pr.number, per_page: 100 });
  const lastCommit = commits.length > 0 ? commits[commits.length - 1].commit.committer.date : pr.updated_at;
  const lastActivity = [pr.updated_at, lastCommit].filter(Boolean).sort().pop();
  const workKey = computeWorkKey(headSha, checks.failed, threads.map(thread => thread.id));
  const decision = decideFinisherAction(
    {
      draft: Boolean(pr.draft),
      state: pr.state,
      sameRepository: Boolean(pr.head.repo && pr.head.repo.full_name === `${context.repo.owner}/${context.repo.repo}`),
      labels: pr.labels,
      lastActivity,
    },
    { failedChecks: checks.failed, pendingChecks: checks.pending, threadIds: threads.map(thread => thread.id), markers, workKey },
    now
  );
  return { ...decision, workKey, rounds: markers.rounds, failedChecks: checks.failed, threads };
}

/**
 * Selecciona de forma determinista un único PR de la fábrica para reparar o escalar.
 * @param {{github: any, context: any, core: any}} deps Dependencias de github-script.
 * @param {{prNumber: number | null, now: Date, currentRunId: number}} options PR explícito (manual), fecha y ejecución actuales.
 * @returns {Promise<{pr: any | null, evaluation: any | null, considered: string[]}>}
 */
async function selectFinisherPullRequest(deps, options) {
  assertScriptDeps(deps);
  assertObject(options, 'options');
  assertDate(options.now, 'options.now');
  assertPositiveInteger(options.currentRunId, 'options.currentRunId');
  const { github, context } = deps;
  let candidates;
  if (options.prNumber !== null) {
    assertPositiveInteger(options.prNumber, 'options.prNumber');
    const { data } = await github.rest.pulls.get({ ...context.repo, pull_number: options.prNumber });
    candidates = [data];
  } else {
    const open = await github.paginate(github.rest.pulls.list, { ...context.repo, state: 'open', per_page: 100 });
    candidates = open
      .filter(pr => !pr.draft && labelNames(pr.labels).includes(LABELS.factory))
      .sort((a, b) => new Date(a.updated_at).getTime() - new Date(b.updated_at).getTime());
  }
  const considered = [];
  for (const pr of candidates) {
    const evaluation = await evaluatePullRequestForFinisher(deps, pr, options.now, options.currentRunId);
    considered.push(`#${pr.number}: ${evaluation.mode} (${evaluation.reason})`);
    if (evaluation.mode !== 'skip') {
      return { pr, evaluation, considered };
    }
  }
  return { pr: null, evaluation: null, considered };
}

/**
 * Recomprueba de forma pura si el Finisher puede publicar sobre el PR seleccionado.
 * @param {{state: string, draft: boolean, head: {sha: string, repo?: {full_name?: string} | null}, labels?: Array<string | {name?: string}>}} pr PR actual.
 * @param {{expectedHead: string, mode: string, repository: string}} expected Valores validados en la preselección.
 * @returns {{ready: boolean, reason: string}}
 */
function evaluateFinisherPublication(pr, expected) {
  assertObject(pr, 'pr');
  assertObject(expected, 'expected');
  assertNonEmptyString(expected.expectedHead, 'expected.expectedHead');
  assertNonEmptyString(expected.repository, 'expected.repository');
  if (expected.mode !== 'repair' && expected.mode !== 'escalate') {
    return { ready: false, reason: `modo no publicable: ${expected.mode}` };
  }
  if (pr.state !== 'open' || pr.draft) {
    return { ready: false, reason: 'el PR ya no está abierto y listo para revisión' };
  }
  if (!pr.head || pr.head.sha !== expected.expectedHead) {
    return { ready: false, reason: 'la cabecera del PR cambió desde la preselección' };
  }
  if (!pr.head.repo || pr.head.repo.full_name !== expected.repository) {
    return { ready: false, reason: 'el PR no pertenece a este repositorio' };
  }
  const names = labelNames(pr.labels);
  if (!names.includes(LABELS.factory)) {
    return { ready: false, reason: `el PR perdió la etiqueta ${LABELS.factory}` };
  }
  if (names.includes(LABELS.noFinisher) || names.includes(LABELS.needsHuman)) {
    return { ready: false, reason: 'el PR fue excluido o escalado a una persona' };
  }
  return { ready: true, reason: 'elegible para publicar' };
}

/**
 * Resume el trabajo pendiente de un PR para el agente (dato no confiable, acotado).
 * @param {{failedChecks: string[], threads: Array<{id: string, path: string, line: number | null, author: string, body: string, url: string}>}} evaluation Evaluación.
 * @returns {string}
 */
function finisherWorkSummary(evaluation) {
  assertObject(evaluation, 'evaluation');
  assertArray(evaluation.failedChecks, 'evaluation.failedChecks');
  assertArray(evaluation.threads, 'evaluation.threads');
  const lines = [];
  lines.push(`Checks fallidos: ${evaluation.failedChecks.join(', ') || 'ninguno'}`);
  lines.push('Hilos de revisión sin resolver (autores de confianza):');
  if (evaluation.threads.length === 0) {
    lines.push('- ninguno');
  }
  for (const thread of evaluation.threads.slice(0, 20)) {
    lines.push(`- ${thread.id} | ${thread.path}:${thread.line === null ? '?' : thread.line} | @${thread.author} | ${thread.body}`);
  }
  return lines.join('\n');
}

/**
 * Registra de forma determinista un intento de la fábrica en un único comentario por elemento.
 * Lo ejecuta un job de confianza en cuanto se admite el trabajo, en paralelo al agente y sin
 * contenido generado por el agente, para que `noop`, `report_incomplete`, fallos, tiempos agotados
 * o cancelaciones también cuenten como intento.
 * @param {{github: any, context: any, core: any}} deps Dependencias de github-script.
 * @param {{itemNumber: number, role: string, key: string | null, runId: number, action: string, now: Date, runUrl?: string}} options Datos del intento.
 * @returns {Promise<{created: boolean, entries: number}>}
 */
async function recordAttempt(deps, options) {
  assertScriptDeps(deps);
  assertObject(options, 'options');
  assertPositiveInteger(options.itemNumber, 'options.itemNumber');
  const line = formatAttemptEntry({
    role: options.role,
    key: options.key,
    runId: options.runId,
    action: options.action,
    at: options.now,
    runUrl: options.runUrl,
  });
  const { github, context, core } = deps;
  const comments = await github.paginate(github.rest.issues.listComments, { ...context.repo, issue_number: options.itemNumber, per_page: 100 });
  const existing = comments.find(isAttemptLogComment);
  const sameRun = new RegExp(`<!--\\s*factory-attempt\\s+role=${options.role}\\s+\\S+\\s+run=${options.runId}\\s`);
  const previous = existing
    ? String(existing.body)
        .split('\n')
        .filter(text => text.startsWith('- ') && text.includes('<!-- factory-attempt ') && !sameRun.test(text))
    : [];
  const lines = [...previous, line].slice(-MAX_ATTEMPT_LOG_ENTRIES);
  const body = [
    `<!-- ${ATTEMPT_LOG_MARKER} -->`,
    '**Registro de intentos de la Repo Factory** (generado por un job determinista; no lo edites).',
    '',
    ...lines,
  ].join('\n');
  if (existing) {
    await github.rest.issues.updateComment({ ...context.repo, comment_id: existing.id, body });
  } else {
    await github.rest.issues.createComment({ ...context.repo, issue_number: options.itemNumber, body });
  }
  core.info(`Intento registrado en #${options.itemNumber}: ${options.role} ejecución ${options.runId} (${options.action})`);
  return { created: !existing, entries: lines.length };
}

/**
 * Consume la aprobación de un issue admitido quitando `factory:approved` (idempotente), para que
 * los intentos ya hechos no ocupen la cola de candidatos. Reintentar = volver a aplicarla.
 * @param {{github: any, context: any, core: any}} deps Dependencias de github-script.
 * @param {number} issueNumber Número del issue.
 * @returns {Promise<boolean>} `true` si se quitó la etiqueta; `false` si ya no estaba.
 */
async function consumeApproval(deps, issueNumber) {
  assertScriptDeps(deps);
  assertPositiveInteger(issueNumber, 'issueNumber');
  const { github, context, core } = deps;
  try {
    await github.rest.issues.removeLabel({ ...context.repo, issue_number: issueNumber, name: LABELS.approved });
  } catch (error) {
    if (error && /** @type {any} */ (error).status === 404) {
      return false;
    }
    throw error;
  }
  core.info(`Aprobación consumida en #${issueNumber}: vuelve a aplicar ${LABELS.approved} para reintentar`);
  return true;
}

module.exports = {
  LABELS,
  CODING_CONCURRENCY_GROUP,
  DEFAULT_CAPACITY,
  REQUIRED_CI_WORKFLOW,
  MAX_REPAIR_ROUNDS,
  FINISHER_COOLDOWN_MS,
  ATTEMPT_LOG_MARKER,
  parseOptionalItemNumber,
  labelNames,
  isWeekdayUtc,
  isAuthorizedRole,
  isCodingPullRequest,
  computeCapacity,
  scoreIssue,
  countFailedFactoryAttempts,
  evaluateIssueEligibility,
  computeWorkKey,
  formatAttemptEntry,
  parseAttemptLog,
  classifyCheckRuns,
  trustedUnresolvedThreads,
  decideFinisherAction,
  cooperatingWorkflowFiles,
  readWorkflowLockFiles,
  projectPublicRuns,
  issueContext,
  finisherWorkSummary,
  fetchLinkedPullRequests,
  fetchApprovalFacts,
  fetchDefaultBranch,
  fetchCiHealth,
  fetchCapacity,
  checkIssue,
  selectDispatchIssue,
  evaluateDispatchAdmission,
  fetchReviewThreads,
  evaluatePullRequestForFinisher,
  selectFinisherPullRequest,
  evaluateFinisherPublication,
  recordAttempt,
  consumeApproval,
};
