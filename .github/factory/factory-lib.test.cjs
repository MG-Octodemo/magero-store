'use strict';

// Pruebas de la biblioteca determinista de la Repo Factory: `node --test .github/factory/`

const test = require('node:test');
const assert = require('node:assert/strict');
const lib = require('./factory-lib.cjs');

const NOW = new Date('2026-12-15T12:00:00Z');
const SHA = 'a'.repeat(40);
const RUN_ID = 1000;

/**
 * Crea un cliente Octokit simulado con respuestas por método.
 * @param {Record<string, any>} responses Respuestas por nombre de método o 'graphql'.
 */
function fakeDeps(responses) {
  const calls = [];
  const method = name => async params => {
    calls.push({ name, params });
    const value = responses[name];
    if (value instanceof Error) {
      throw value;
    }
    return { data: typeof value === 'function' ? value(params) : value };
  };
  const rest = {
    pulls: { list: method('pulls.list'), get: method('pulls.get'), listCommits: method('pulls.listCommits') },
    issues: {
      listForRepo: method('issues.listForRepo'),
      listEvents: method('issues.listEvents'),
      get: method('issues.get'),
      listComments: method('issues.listComments'),
      createComment: method('issues.createComment'),
      updateComment: method('issues.updateComment'),
      removeLabel: method('issues.removeLabel'),
    },
    repos: { getBranch: method('repos.getBranch'), getCollaboratorPermissionLevel: method('repos.getCollaboratorPermissionLevel') },
    actions: { listWorkflowRuns: method('actions.listWorkflowRuns'), listRepoWorkflows: method('actions.listRepoWorkflows') },
    checks: { listForRef: method('checks.listForRef') },
  };
  const github = {
    rest,
    paginate: async (fn, params) => {
      const { data } = await fn(params);
      return Array.isArray(data) ? data : data.workflow_runs || data.check_runs || data.workflows || [];
    },
    graphql: async (query, vars) => {
      calls.push({ name: 'graphql', params: vars });
      const value = responses.graphql;
      return typeof value === 'function' ? value(query, vars) : value;
    },
  };
  const logs = [];
  const core = { info: message => logs.push(message), warning: message => logs.push(message) };
  return { deps: { github, context: { repo: { owner: 'o', repo: 'r' } }, core }, calls, logs };
}

const emptyTimeline = { repository: { issue: { timelineItems: { pageInfo: { hasNextPage: false }, nodes: [] } } } };
const noEdits = { repository: { issue: { userContentEdits: { pageInfo: { hasNextPage: false }, nodes: [] } } } };

/**
 * Responde consultas GraphQL de issues: historial de edición vacío o la línea de tiempo indicada.
 * @param {(vars: any) => any} timeline Respuesta de la línea de tiempo por variables.
 */
function issueGraphql(timeline) {
  return (query, vars) => (query.includes('userContentEdits') ? noEdits : timeline(vars));
}
const lock = `name: x\n"on":\n  schedule:\nconcurrency:\n  group: "repo-factory-coding"\n  cancel-in-progress: false\n  queue: max\n`;

test('isWeekdayUtc usa el día UTC', () => {
  assert.equal(lib.isWeekdayUtc(new Date('2026-12-14T00:30:00Z')), true); // lunes UTC
  assert.equal(lib.isWeekdayUtc(new Date('2026-12-19T23:59:00Z')), false); // sábado UTC
  assert.equal(lib.isWeekdayUtc(new Date('2026-12-13T20:00:00-05:00')), true); // domingo local, lunes 01:00 UTC
  assert.throws(() => lib.isWeekdayUtc(new Date('invalid')), TypeError);
});

test('isCodingPullRequest cuenta agentes y etiqueta factory, no humanos ni dependabot', () => {
  assert.equal(lib.isCodingPullRequest({ user: { login: 'Copilot' }, labels: [] }), true);
  assert.equal(lib.isCodingPullRequest({ user: { login: 'github-actions[bot]' } }), true);
  assert.equal(lib.isCodingPullRequest({ user: { login: 'mageroni' }, labels: [{ name: 'factory' }] }), true);
  assert.equal(lib.isCodingPullRequest({ user: { login: 'mageroni' }, labels: [] }), false);
  assert.equal(lib.isCodingPullRequest({ user: { login: 'dependabot[bot]' }, labels: [] }), false);
});

test('computeCapacity suma todas las fuentes y nunca devuelve disponibilidad negativa', () => {
  const full = lib.computeCapacity({ codingPullRequests: [1, 2], pendingReservations: [3], activeRuns: [9] });
  assert.equal(full.used, 4);
  assert.equal(full.available, 0);
  const open = lib.computeCapacity({ codingPullRequests: [1], pendingReservations: [], activeRuns: [] });
  assert.equal(open.available, 2);
  assert.throws(() => lib.computeCapacity({ codingPullRequests: [], pendingReservations: [], activeRuns: [], capacity: 0 }), TypeError);
});

test('evaluateIssueEligibility exige aprobación de mantenedor vigente y descarta trabajo en curso o ya intentado', () => {
  const issue = { number: 5, state: 'open', labels: [{ name: 'factory:approved' }], assignees: [] };
  const facts = { linkedPullRequests: [], approvalRole: 'admin', untrustedEditors: [], attemptsSinceApproval: 0, requireApprovedLabel: true };
  assert.equal(lib.evaluateIssueEligibility(issue, { ...facts, approvalRole: 'maintain' }).eligible, true);
  assert.equal(lib.evaluateIssueEligibility(issue, { ...facts, approvalRole: 'triage' }).eligible, false);
  assert.equal(lib.evaluateIssueEligibility(issue, { ...facts, approvalRole: null }).eligible, false);
  assert.equal(lib.evaluateIssueEligibility(issue, { ...facts, linkedPullRequests: [{ state: 'OPEN', labels: [] }] }).eligible, false);
  const twoFailures = [
    { state: 'CLOSED', labels: ['factory'] },
    { state: 'CLOSED', labels: ['factory'] },
  ];
  assert.match(lib.evaluateIssueEligibility(issue, { ...facts, linkedPullRequests: twoFailures }).reason, /revisión humana/);
  const inProgress = { ...issue, labels: [{ name: 'factory:approved' }, { name: 'factory:in-progress' }] };
  assert.equal(lib.evaluateIssueEligibility(inProgress, facts).eligible, false);
  assert.equal(lib.evaluateIssueEligibility({ ...issue, assignees: [{}] }, facts).eligible, false);
  assert.match(lib.evaluateIssueEligibility(issue, { ...facts, untrustedEditors: ['mallory'] }).reason, /editado tras la aprobación por @mallory/);
  assert.match(lib.evaluateIssueEligibility(issue, { ...facts, attemptsSinceApproval: 1 }).reason, /vuelve a aplicar factory:approved/);
  const consumed = { ...issue, labels: [] };
  assert.equal(lib.evaluateIssueEligibility(consumed, facts).eligible, false);
  assert.equal(lib.evaluateIssueEligibility(consumed, { ...facts, requireApprovedLabel: false }).eligible, true);
  assert.throws(() => lib.evaluateIssueEligibility(issue, { linkedPullRequests: [], approvalRole: 'admin' }), TypeError);
});

test('computeWorkKey es estable ante orden y duplicados y cambia con el SHA', () => {
  const a = lib.computeWorkKey(SHA, ['build', 'test'], ['T2', 'T1']);
  const b = lib.computeWorkKey(SHA, ['test', 'build', 'build'], ['T1', 'T2']);
  assert.equal(a, b);
  assert.match(a, /^[a-f0-9]{64}$/);
  assert.notEqual(a, lib.computeWorkKey('b'.repeat(40), ['build', 'test'], ['T1', 'T2']));
});

test('parseAttemptLog solo confía en el registro de github-actions[bot] y filtra por rol', () => {
  const key = 'c'.repeat(64);
  const at = new Date('2026-12-15T10:00:00Z');
  const finisher = lib.formatAttemptEntry({ role: 'finisher', key, runId: 7, action: 'repair', at, runUrl: 'https://github.com/o/r/actions/runs/7' });
  const dispatcher = lib.formatAttemptEntry({ role: 'dispatcher', key: null, runId: 8, action: 'admitted', at });
  const log = `<!-- factory-attempt-log -->\nRegistro\n${finisher}\n${dispatcher}`;
  const comments = [
    { user: { login: 'github-actions[bot]' }, body: log },
    { user: { login: 'mallory' }, body: log },
    { user: { login: 'github-actions[bot]' }, body: `respuesta del agente ${finisher}` },
  ];
  assert.deepEqual(lib.parseAttemptLog(comments, 'finisher'), [{ role: 'finisher', key, runId: 7, action: 'repair', at: '2026-12-15T10:00:00.000Z' }]);
  assert.deepEqual(lib.parseAttemptLog(comments, 'dispatcher').map(entry => [entry.key, entry.runId]), [[null, 8]]);
  assert.throws(() => lib.formatAttemptEntry({ role: 'finisher', key, runId: 7, action: 'Repair!', at }), TypeError);
  assert.throws(() => lib.formatAttemptEntry({ role: 'finisher', key, runId: 7, action: 'repair', at, runUrl: 'javascript:alert(1)' }), TypeError);
});

test('classifyCheckRuns ignora jobs de GH-AW', () => {
  const result = lib.classifyCheckRuns([
    { name: 'build', status: 'completed', conclusion: 'failure' },
    { name: 'agent', status: 'completed', conclusion: 'failure' },
    { name: 'Analyze (csharp)', status: 'in_progress', conclusion: null },
    { name: 'lint', status: 'completed', conclusion: 'success' },
  ]);
  assert.deepEqual(result, { failed: ['build'], pending: ['Analyze (csharp)'] });
});

test('trustedUnresolvedThreads descarta autores no confiables, resueltos y obsoletos', () => {
  const comment = (login, association) => ({ nodes: [{ author: { login }, authorAssociation: association, body: 'arreglar', path: 'a.cs', line: 3 }] });
  const threads = lib.trustedUnresolvedThreads([
    { id: 'T1', isResolved: false, isOutdated: false, comments: comment('maint', 'MEMBER') },
    { id: 'T2', isResolved: false, isOutdated: false, comments: comment('stranger', 'NONE') },
    { id: 'T3', isResolved: true, isOutdated: false, comments: comment('maint', 'OWNER') },
    { id: 'T4', isResolved: false, isOutdated: true, comments: comment('maint', 'OWNER') },
    { id: 'T5', isResolved: false, isOutdated: false, comments: comment('github-actions', 'NONE') },
  ]);
  assert.deepEqual(threads.map(thread => thread.id), ['T1', 'T5']);
});

test('decideFinisherAction aplica enfriamiento, deduplicación por clave y escalado tras dos rondas', () => {
  const pr = { draft: false, state: 'open', sameRepository: true, labels: [{ name: 'factory' }], lastActivity: '2026-12-15T11:00:00Z' };
  const facts = { failedChecks: ['build'], pendingChecks: [], threadIds: [], markers: { rounds: 0, keys: [], escalated: false }, workKey: 'k' };
  assert.equal(lib.decideFinisherAction(pr, facts, NOW).mode, 'repair');
  assert.equal(lib.decideFinisherAction({ ...pr, lastActivity: '2026-12-15T11:55:00Z' }, facts, NOW).mode, 'skip');
  assert.equal(lib.decideFinisherAction(pr, { ...facts, markers: { rounds: 1, keys: ['old'], escalated: false } }, NOW).mode, 'repair');
  // Una reparación que no cambió nada (misma clave) escala en lugar de quedarse omitida para siempre.
  assert.equal(lib.decideFinisherAction(pr, { ...facts, markers: { rounds: 1, keys: ['k'], escalated: false } }, NOW).mode, 'escalate');
  assert.equal(lib.decideFinisherAction(pr, { ...facts, markers: { rounds: 2, keys: ['old'], escalated: false } }, NOW).mode, 'escalate');
  assert.equal(lib.decideFinisherAction(pr, { ...facts, markers: { rounds: 2, keys: ['k'], escalated: true } }, NOW).mode, 'skip');
  assert.equal(lib.decideFinisherAction(pr, { ...facts, pendingChecks: ['build'] }, NOW).mode, 'skip');
  assert.equal(lib.decideFinisherAction({ ...pr, sameRepository: false }, facts, NOW).mode, 'skip');
  assert.equal(lib.decideFinisherAction({ ...pr, labels: [{ name: 'factory' }, { name: 'factory:no-finisher' }] }, facts, NOW).mode, 'skip');
  assert.equal(lib.decideFinisherAction(pr, { ...facts, failedChecks: [] }, NOW).mode, 'skip');
});

test('cooperatingWorkflowFiles solo considera concurrencia a nivel de flujo', () => {
  const jobLevel = 'jobs:\n  agent:\n    concurrency:\n      group: "repo-factory-coding"\n';
  const other = 'concurrency:\n  group: "repo-factory-coding-extra"\n';
  const sortedKeys = 'concurrency:\n  cancel-in-progress: false\n  group: repo-factory-coding\n  queue: max\n\njobs: {}\n';
  const inline = 'concurrency: repo-factory-coding\njobs: {}\n';
  const files = lib.cooperatingWorkflowFiles(
    [
      { path: '.github/workflows/a.lock.yml', content: lock },
      { path: '.github/workflows/b.lock.yml', content: jobLevel },
      { path: '.github/workflows/c.lock.yml', content: other },
      { path: '.github/workflows/d.lock.yml', content: sortedKeys },
      { path: '.github/workflows/e.lock.yml', content: inline },
    ],
    'repo-factory-coding'
  );
  assert.deepEqual(files, ['.github/workflows/a.lock.yml', '.github/workflows/d.lock.yml', '.github/workflows/e.lock.yml']);
});

test('los locks compilados del repositorio declaran el grupo compartido solo en Dispatcher y Finisher', () => {
  const path = require('node:path');
  const workspace = path.resolve(__dirname, '..', '..');
  const files = lib.cooperatingWorkflowFiles(lib.readWorkflowLockFiles(workspace), lib.CODING_CONCURRENCY_GROUP);
  assert.deepEqual(files, ['.github/workflows/factory-dispatcher.lock.yml', '.github/workflows/factory-finisher.lock.yml']);
});

test('projectPublicRuns distingue esquema inválido (null), muestra vacía ([]) y filtra flujos', () => {
  assert.equal(lib.projectPublicRuns(null, [1], 10), null);
  assert.equal(lib.projectPublicRuns([{ message: 'rate limited' }], [1], 10), null);
  assert.deepEqual(lib.projectPublicRuns([{ workflow_runs: [] }], [1], 10), []);
  const runs = lib.projectPublicRuns(
    [
      {
        workflow_runs: [
          { id: 1, workflow_id: 1, created_at: '2026-12-01T00:00:00Z', conclusion: 'success', head_branch: 'secret' },
          { id: 2, workflow_id: 2, created_at: '2026-12-02T00:00:00Z', conclusion: 'failure' },
          { id: 3, workflow_id: 1, created_at: '2026-12-03T00:00:00Z', conclusion: null, status: 'in_progress' },
        ],
      },
    ],
    [1],
    1
  );
  assert.deepEqual(runs, [{ id: 3, workflow_id: 1, created_at: '2026-12-03T00:00:00Z', outcome: 'in_progress' }]);
});

test('parseOptionalItemNumber acepta vacío y rechaza valores inválidos', () => {
  assert.equal(lib.parseOptionalItemNumber('', 'n'), null);
  assert.equal(lib.parseOptionalItemNumber(' 42 ', 'n'), 42);
  assert.throws(() => lib.parseOptionalItemNumber('-1', 'n'), TypeError);
  assert.throws(() => lib.parseOptionalItemNumber('1; rm -rf /', 'n'), TypeError);
});

test('fetchCiHealth trata CI ausente o pendiente como no saludable', async () => {
  const base = { 'repos.getBranch': { commit: { sha: SHA } } };
  const missing = fakeDeps({ ...base, 'actions.listWorkflowRuns': { workflow_runs: [] } });
  assert.equal((await lib.fetchCiHealth(missing.deps, 'main')).healthy, false);
  const pending = fakeDeps({
    ...base,
    'actions.listWorkflowRuns': { workflow_runs: [{ head_sha: SHA, event: 'push', status: 'in_progress', created_at: '2026-12-15T00:00:00Z' }] },
  });
  assert.match((await lib.fetchCiHealth(pending.deps, 'main')).reason, /pendiente/);
  const green = fakeDeps({
    ...base,
    'actions.listWorkflowRuns': {
      workflow_runs: [
        { head_sha: SHA, event: 'push', status: 'completed', conclusion: 'failure', created_at: '2026-12-14T00:00:00Z' },
        { head_sha: SHA, event: 'workflow_dispatch', status: 'completed', conclusion: 'success', created_at: '2026-12-15T00:00:00Z' },
      ],
    },
  });
  assert.equal((await lib.fetchCiHealth(green.deps, 'main')).healthy, true);
});

test('evaluateFinisherPublication bloquea cabeceras cambiadas, forks y PR escalados', () => {
  const pr = { state: 'open', draft: false, head: { sha: SHA, repo: { full_name: 'o/r' } }, labels: [{ name: 'factory' }] };
  const expected = { expectedHead: SHA, mode: 'repair', repository: 'o/r' };
  assert.equal(lib.evaluateFinisherPublication(pr, expected).ready, true);
  assert.equal(lib.evaluateFinisherPublication({ ...pr, head: { ...pr.head, sha: 'b'.repeat(40) } }, expected).ready, false);
  assert.equal(lib.evaluateFinisherPublication({ ...pr, head: { sha: SHA, repo: { full_name: 'fork/r' } } }, expected).ready, false);
  assert.equal(lib.evaluateFinisherPublication({ ...pr, labels: [{ name: 'factory' }, { name: 'factory:needs-human' }] }, expected).ready, false);
  assert.equal(lib.evaluateFinisherPublication({ ...pr, draft: true }, expected).ready, false);
  assert.equal(lib.evaluateFinisherPublication(pr, { ...expected, mode: 'skip' }).ready, false);
});

test('fetchCapacity cuenta PR de código, reservas sin PR y ejecuciones activas excepto la actual', async () => {
  const { deps, calls, logs } = fakeDeps({
    'pulls.list': [
      { number: 1, user: { login: 'Copilot' }, labels: [] },
      { number: 2, user: { login: 'mageroni' }, labels: [] },
      { number: 3, user: { login: 'github-actions[bot]' }, labels: [{ name: 'factory' }] },
    ],
    'issues.listForRepo': [{ number: 10 }, { number: 11, pull_request: {} }],
    graphql: emptyTimeline,
    'actions.listRepoWorkflows': { workflows: [{ id: 5, path: '.github/workflows/factory-dispatcher.lock.yml' }] },
    'actions.listWorkflowRuns': { workflow_runs: [{ id: 100 }, { id: 200 }] },
  });
  const lockFiles = [
    { path: '.github/workflows/factory-dispatcher.lock.yml', content: lock },
    { path: '.github/workflows/factory-finisher.lock.yml', content: lock },
  ];
  const result = await lib.fetchCapacity(deps, { lockFiles, currentRunId: 100 });
  assert.equal(result.used, 4); // PR #1 y #3, reserva #10, ejecución 200; el Finisher no registrado aporta 0
  assert.equal(result.available, 0);
  const runQueries = calls.filter(call => call.name === 'actions.listWorkflowRuns');
  assert.deepEqual(runQueries.map(call => call.params.workflow_id), [5]);
  assert.ok(logs.some(line => line.includes('factory-finisher.lock.yml aún no está registrado')));
  await assert.rejects(lib.fetchCapacity(deps, { lockFiles: [], currentRunId: 100 }), /No se encontraron flujos/);
});

test('selectDispatchIssue elige el issue de mayor prioridad que siga siendo elegible', async () => {
  const issues = [
    { number: 7, state: 'open', title: 'doc', created_at: '2026-12-01T00:00:00Z', labels: [{ name: 'factory:approved' }, { name: 'documentation' }], assignees: [] },
    { number: 8, state: 'open', title: 'sec', created_at: '2026-12-01T00:00:00Z', labels: [{ name: 'factory:approved' }, { name: 'security' }], assignees: [] },
  ];
  const { deps } = fakeDeps({
    'issues.listForRepo': issues,
    graphql: issueGraphql(vars =>
      vars.number === 8
        ? { repository: { issue: { timelineItems: { pageInfo: { hasNextPage: false }, nodes: [{ source: { __typename: 'PullRequest', number: 50, state: 'OPEN', labels: { nodes: [] } } }] } } } }
        : emptyTimeline
    ),
    'issues.listEvents': [{ event: 'labeled', label: { name: 'factory:approved' }, actor: { login: 'mageroni' }, created_at: '2026-12-02T00:00:00Z' }],
    'issues.listComments': [],
    'repos.getCollaboratorPermissionLevel': { permission: 'admin', role_name: 'admin' },
  });
  const result = await lib.selectDispatchIssue(deps, { issueNumber: null, now: NOW, currentRunId: RUN_ID, requireApprovedLabel: true });
  assert.equal(result.issue.number, 7);
  assert.deepEqual(result.considered, ['#8: ya tiene un PR vinculado en estado OPEN', '#7: elegible']);
});

test('selectDispatchIssue no vuelve a elegir un issue ya intentado tras su aprobación', async () => {
  const issues = [
    { number: 9, state: 'open', title: 'sec', created_at: '2026-12-01T00:00:00Z', labels: [{ name: 'factory:approved' }, { name: 'security' }], assignees: [] },
    { number: 7, state: 'open', title: 'doc', created_at: '2026-12-01T00:00:00Z', labels: [{ name: 'factory:approved' }, { name: 'documentation' }], assignees: [] },
  ];
  const approvedAt = '2026-12-02T00:00:00Z';
  const log = number =>
    number === 9
      ? [
          {
            user: { login: 'github-actions[bot]' },
            body: `<!-- factory-attempt-log -->\n${lib.formatAttemptEntry({ role: 'dispatcher', key: null, runId: 11, action: 'admitted', at: new Date('2026-12-03T00:00:00Z') })}`,
          },
        ]
      : [];
  const { deps } = fakeDeps({
    'issues.listForRepo': issues,
    'issues.get': params => issues.find(issue => issue.number === params.issue_number),
    graphql: issueGraphql(() => emptyTimeline),
    'issues.listEvents': [{ event: 'labeled', label: { name: 'factory:approved' }, actor: { login: 'mageroni' }, created_at: approvedAt }],
    'issues.listComments': params => log(params.issue_number),
    'repos.getCollaboratorPermissionLevel': { permission: 'admin', role_name: 'admin' },
  });
  const first = await lib.selectDispatchIssue(deps, { issueNumber: null, now: NOW, currentRunId: RUN_ID, requireApprovedLabel: true });
  assert.equal(first.issue.number, 7);
  assert.match(first.considered[0], /^#9: ya se intentó tras la última aprobación/);
  // La compuerta de la misma ejecución no se bloquea con su propio registro ni con la etiqueta ya consumida.
  issues[0].labels = [{ name: 'security' }];
  const gate = await lib.selectDispatchIssue(deps, { issueNumber: 9, now: NOW, currentRunId: 11, requireApprovedLabel: false });
  assert.equal(gate.issue.number, 9);
  const preflight = await lib.selectDispatchIssue(deps, { issueNumber: 9, now: NOW, currentRunId: 12, requireApprovedLabel: true });
  assert.equal(preflight.issue, null);
});

test('fetchApprovalFacts invalida la aprobación si alguien sin escritura editó el issue después', async () => {
  const approved = { event: 'labeled', label: { name: 'factory:approved' }, actor: { login: 'mageroni' }, created_at: '2026-12-02T00:00:00Z' };
  const roles = { mageroni: 'admin', mallory: 'read' };
  const base = {
    'repos.getCollaboratorPermissionLevel': params => ({ role_name: roles[params.username] }),
  };
  const edits = (...nodes) => ({ repository: { issue: { userContentEdits: { pageInfo: { hasNextPage: false }, nodes } } } });
  const edit = (login, editedAt) => ({ editedAt, editor: { login } });
  // Una edición no confiable posterior queda detectada aunque un mantenedor edite después.
  const hidden = fakeDeps({
    ...base,
    'issues.listEvents': [approved],
    graphql: edits(edit('mageroni', '2026-12-04T00:00:00Z'), edit('mallory', '2026-12-03T00:00:00Z'), edit('mallory', '2026-12-01T00:00:00Z')),
  });
  assert.deepEqual((await lib.fetchApprovalFacts(hidden.deps, 5)).untrustedEditors, ['mallory']);
  // Mismo segundo que la aprobación: también invalida.
  const sameSecond = fakeDeps({ ...base, 'issues.listEvents': [approved], graphql: edits(edit('mallory', '2026-12-02T00:00:00Z')) });
  assert.deepEqual((await lib.fetchApprovalFacts(sameSecond.deps, 5)).untrustedEditors, ['mallory']);
  const rename = fakeDeps({
    ...base,
    'issues.listEvents': [approved, { event: 'renamed', actor: { login: 'mallory' }, created_at: '2026-12-04T00:00:00Z' }],
    graphql: edits(edit('mallory', '2026-12-01T00:00:00Z')),
  });
  assert.deepEqual((await lib.fetchApprovalFacts(rename.deps, 5)).untrustedEditors, ['mallory']);
  const maintainerEdit = fakeDeps({ ...base, 'issues.listEvents': [approved], graphql: edits(edit('mageroni', '2026-12-03T00:00:00Z')) });
  const facts = await lib.fetchApprovalFacts(maintainerEdit.deps, 5);
  assert.deepEqual(facts, { actor: 'mageroni', role: 'admin', approvedAt: '2026-12-02T00:00:00Z', untrustedEditors: [] });
  const unreadable = fakeDeps({ ...base, 'issues.listEvents': [approved], graphql: { repository: { issue: null } } });
  await assert.rejects(lib.fetchApprovalFacts(unreadable.deps, 5), /historial de edición/);
});

test('recordAttempt crea un único registro y lo actualiza sin duplicar la misma ejecución', async () => {
  const key = 'e'.repeat(64);
  const created = fakeDeps({ 'issues.listComments': [], 'issues.createComment': {} });
  const first = await lib.recordAttempt(created.deps, { itemNumber: 3, role: 'finisher', key, runId: 20, action: 'repair', now: NOW });
  assert.deepEqual(first, { created: true, entries: 1 });
  const body = created.calls.find(call => call.name === 'issues.createComment').params.body;
  assert.ok(body.startsWith('<!-- factory-attempt-log -->'));

  const existing = [{ id: 99, user: { login: 'github-actions[bot]' }, body }];
  const updated = fakeDeps({ 'issues.listComments': existing, 'issues.updateComment': {} });
  await lib.recordAttempt(updated.deps, { itemNumber: 3, role: 'finisher', key, runId: 20, action: 'escalate', now: NOW });
  const second = await lib.recordAttempt(updated.deps, { itemNumber: 3, role: 'finisher', key, runId: 21, action: 'repair', now: NOW });
  assert.deepEqual(second, { created: false, entries: 2 });
  const rewritten = updated.calls.filter(call => call.name === 'issues.updateComment')[0].params.body;
  assert.deepEqual(
    lib.parseAttemptLog([{ user: { login: 'github-actions[bot]' }, body: rewritten }], 'finisher').map(entry => [entry.runId, entry.action]),
    [[20, 'escalate']]
  );
  await assert.rejects(lib.recordAttempt(created.deps, { itemNumber: 3, role: 'finisher', key: 'x', runId: 20, action: 'repair', now: NOW }), TypeError);
});

test('selectFinisherPullRequest escala una reparación sin cambios una sola vez y no se queda atascado', async () => {
  const key = lib.computeWorkKey(SHA, ['build'], []);
  const entry = (runId, workKey, action = 'repair') => lib.formatAttemptEntry({ role: 'finisher', key: workKey, runId, action, at: new Date('2026-12-15T09:00:00Z') });
  const pr = (number, updated) => ({
    number,
    state: 'open',
    draft: false,
    updated_at: updated,
    labels: [{ name: 'factory' }],
    head: { sha: SHA, ref: `b${number}`, repo: { full_name: 'o/r' } },
  });
  const logs = {
    1: [{ user: { login: 'github-actions[bot]' }, body: `<!-- factory-attempt-log -->\n${entry(30, key)}\n${entry(31, key, 'escalate')}` }],
    2: [],
    3: [{ user: { login: 'github-actions[bot]' }, body: `<!-- factory-attempt-log -->\n${entry(32, key)}` }],
  };
  const prs = [pr(1, '2026-12-15T09:00:00Z'), pr(3, '2026-12-15T09:30:00Z'), pr(2, '2026-12-15T10:00:00Z')];
  const { deps } = fakeDeps({
    'pulls.list': prs,
    'pulls.get': params => prs.find(item => item.number === params.pull_number),
    'checks.listForRef': { check_runs: [{ name: 'build', status: 'completed', conclusion: 'failure' }] },
    graphql: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [] } } } },
    'issues.listComments': params => logs[params.issue_number],
    'pulls.listCommits': [],
  });
  const result = await lib.selectFinisherPullRequest(deps, { prNumber: null, now: NOW, currentRunId: RUN_ID });
  assert.equal(result.pr.number, 3);
  assert.equal(result.evaluation.mode, 'escalate');
  assert.deepEqual(result.considered, [
    '#1: skip (el escalado ya se intentó; requiere a una persona)',
    '#3: escalate (la reparación anterior no cambió la cabecera, los checks ni los comentarios)',
  ]);
  // Al reejecutar la ejecución 32 su propio registro no cuenta: vuelve a ser una reparación.
  const rerun = await lib.selectFinisherPullRequest(deps, { prNumber: 3, now: NOW, currentRunId: 32 });
  assert.equal(rerun.evaluation.mode, 'repair');
});

test('consumeApproval quita factory:approved y tolera que ya no esté', async () => {
  const removed = fakeDeps({ 'issues.removeLabel': [] });
  assert.equal(await lib.consumeApproval(removed.deps, 4), true);
  assert.deepEqual(removed.calls[0].params, { owner: 'o', repo: 'r', issue_number: 4, name: 'factory:approved' });
  const missing = fakeDeps({ 'issues.removeLabel': Object.assign(new Error('Not Found'), { status: 404 }) });
  assert.equal(await lib.consumeApproval(missing.deps, 4), false);
  const forbidden = fakeDeps({ 'issues.removeLabel': Object.assign(new Error('Forbidden'), { status: 403 }) });
  await assert.rejects(lib.consumeApproval(forbidden.deps, 4), /Forbidden/);
});
