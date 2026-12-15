# Repo Factory de magero-store

Portafolio mínimo de [GitHub Agentic Workflows](https://github.github.com/gh-aw/) (GH-AW) construido
con la receta [`repo-factory.md`](https://github.com/github/gh-aw/blob/main/.github/aw/repo-factory.md).
Coordina el trabajo mediante issues y pull requests: **Researchers → issues → Dispatcher → PR
borradores → Reviewer → Finisher**. No añade servicios, esquemas ni infraestructura externa.

> **Estado:** bootstrap. La fábrica **no está operativa** hasta completar los
> [prerrequisitos](#prerrequisitos-y-bloqueos) y las [pruebas de humo](#pruebas-de-humo-posteriores-a-la-fusión).
> La admisión de trabajo nuevo permanecerá en pausa mientras falte evidencia de CI o capacidad.

## Perfil del repositorio

**Hechos documentados**

| Aspecto | Evidencia |
|---|---|
| Tecnología | ASP.NET Core MVC `net8.0` (`magero-store.csproj`); EF Core 7.0.10 + SQLite (`Program.cs`); Dapper y `Microsoft.Data.SqlClient` (`Controllers/ProductsController.cs`). |
| Construcción y pruebas | `.github/workflows/compile.yml`: `dotnet restore`, `dotnet build --configuration Release`, `dotnet test`. No existe proyecto de pruebas. La compilación local termina con 0 errores. |
| Convenciones | `.github/copilot-instructions.md`: documentación XML en español, validar parámetros y conexiones al inicio de cada método, maximizar la reutilización. La organización exige documentar en español. |
| Automatización existente | `daily-doc-sync` (GH-AW), Copilot cloud agent, revisión de código de Copilot (ruleset), CodeQL, Dependabot, envío automático de dependencias, `copilot-setup-steps.yml` e `internal-logic.yml` (este último también se llama "Copilot Setup Steps"). |
| Visibilidad y permisos | Repositorio **público** de la organización `MG-Octodemo`, rama por defecto `main`, issues habilitados. Rulesets: `Automatic Copilot code review`, `NamingConvention`, `Security`. |
| Actividad | 31 issues abiertos; 61 PR abiertos, de los cuales 58 son de Copilot (56 borradores, última actualización entre 2025-06 y 2026-06). |
| Squad | No existe `.github/workflows/squad.md` ni `.squad/`. |

**Inferencias (a confirmar por los mantenedores)**

- Misión: aplicación de demostración de comercio electrónico para mostrar capacidades de GitHub
  Copilot (guion en `ScriptPruebas.md`).
- Criterios de éxito: la app compila y funciona; seguridad básica (sin inyección SQL, CSRF ni XSS);
  cobertura de pruebas creciente; código alineado con las convenciones.
- `Startup.cs` y `Models/ApplicationDbContext.cs` parecen código heredado: `Program.cs` usa
  `magero_store.Data.ApplicationDbContext` y no referencia `Startup`.

## Mapa de roles

| Rol | Flujo | Activación (UTC) | Salida | Siguiente responsable |
|---|---|---|---|---|
| Researcher (calidad) | [`factory-researcher.md`](../.github/workflows/factory-researcher.md) | Diario (`41 6 * * *`) y manual | ≤ 2 issues `factory:research` con evidencia y criterios | Mantenedor aprueba con `factory:approved` |
| Researcher (docs), **reutilizado** | [`daily-doc-sync.md`](../.github/workflows/daily-doc-sync.md) | Diario (`23 13 * * *`) y manual | ≤ 1 issue `[docs-sync]` | Mantenedor aprueba |
| Dreamer | [`factory-dreamer.md`](../.github/workflows/factory-dreamer.md) | Diario (`50 20 * * *`) y manual | ≤ 1 propuesta `factory:proposal` (una abierta a la vez) | Mantenedor decide |
| Dispatcher | [`factory-dispatcher.md`](../.github/workflows/factory-dispatcher.md) | Cada 2 h lunes–viernes, `issues: labeled` (`factory:approved`) y manual | 1 PR borrador `factory` + reserva `factory:in-progress`, o traspaso `factory:needs-human` | Mantenedor marca listo para revisión |
| Reviewer | [`factory-reviewer.md`](../.github/workflows/factory-reviewer.md) | `pull_request: ready_for_review` y manual (`pr_number`) para re-revisar una cabecera nueva | ≤ 3 comentarios + 1 revisión `COMMENT` | Autor / Finisher |
| Finisher | [`factory-finisher.md`](../.github/workflows/factory-finisher.md) | Cada 3 h (incluye fines de semana) y manual | 1 reparación en la rama del PR, o escalado `factory:needs-human` | Mantenedor |

`daily-doc-sync` se **reutilizó** como Researcher de documentación: antes abría PR directamente
(fuera del control de capacidad) y ahora abre un issue deduplicado, de modo que la documentación
también pasa por la aprobación del mantenedor y el Dispatcher. Fallaba a diario en `activation`;
la causa probable es la validación del secreto `COPILOT_GITHUB_TOKEN` (los registros ya expiraron).
Con la inferencia `copilot-requests: write` ya no depende de ese secreto.

La lógica determinista compartida (capacidad, elegibilidad, huellas, compuertas y proyección de
evidencia) vive en [`.github/factory/factory-lib.cjs`](../.github/factory/factory-lib.cjs) y se
prueba con `node --test .github/factory/`.

## Etiquetas (LabelOps)

| Etiqueta | Quién la aplica | Significado |
|---|---|---|
| `factory` | Fábrica | Elemento producido por la fábrica (issues y PR). |
| `factory:research` | Researchers | Hallazgo pendiente de triage. |
| `factory:approved` | **Mantenedor** (admin/maintain/write) | Autoriza **un** intento del Dispatcher. Se verifica el rol de quien la aplicó; la fábrica la quita al admitir el issue. |
| `factory:in-progress` | Dispatcher | Reserva del issue admitido. |
| `factory:needs-human` | Dispatcher (traspaso) y Finisher (escalado) | Requiere a una persona; la fábrica deja de actuar sobre el elemento. |
| `factory:no-finisher` | Mantenedor | Excluye un PR del Finisher. |
| `factory:proposal` | Dreamer | Propuesta de mejora de la fábrica. |

El contenido de issues, comentarios, diffs y registros **nunca** concede autorización. Las
etiquetas aplicadas con `GITHUB_TOKEN` no disparan eventos; el Dispatcher se recupera con su
escaneo programado o una ejecución manual, y siempre verifica al mantenedor que aplicó
`factory:approved`.

## Decisiones de instalación

Se tomaron en modo autónomo con los valores conservadores de la receta; cámbialos en el PR de
bootstrap si no aplican.

| Decisión | Elección | Motivo |
|---|---|---|
| Proveedor de inferencia | GitHub Copilot vía `permissions.copilot-requests: write` (`engine.model-provider: github`) | Repositorio de organización; no requiere PAT. El lock usa el token de ejecución como `COPILOT_GITHUB_TOKEN`. |
| Motor | `engine: pi` en los seis flujos | Opción por defecto de la receta para automatización neutral; el flujo existente solo heredaba el motor por defecto. |
| Modelo | `router/economy` (Researchers, Dreamer, Reviewer) y `router` (Dispatcher, Finisher) | Nunca se fija un modelo concreto; decide el enrutamiento de GH-AW. |
| Backend de código | **GH-AW nativo** (Pi) con `create-pull-request` / `push-to-pull-request-branch` | No se pudo verificar `GH_AW_AGENT_TOKEN` (la lista de secretos no es accesible); no se asume `assign-to-agent`. |
| Autenticación de PR | `GITHUB_TOKEN` en el job de salidas seguras; PR en **borrador**; `exclude-lock-yml: true`; `.github/**` excluido | Los cambios de flujos protegidos solo se proponen; un mantenedor los implementa y regenera los locks. |
| CI de PR | Ejecuciones con aprobación requerida | Los eventos de PR creados con `GITHUB_TOKEN` quedan pendientes de **Approve workflows to run**. Opcionalmente configura el secreto `GH_AW_CI_TRIGGER_TOKEN`. Un CI ausente es desconocido, no exitoso. |
| Squad | No se instala ni se reutiliza | No hay `squad.md` ni equipo inicializado. |
| Capacidad | **3** elementos de código activos | Valor por defecto de la receta. |
| Horario | Admisión nueva solo lunes–viernes UTC (o manual); revisiones, CI y reparaciones también en fin de semana | Valor por defecto de la receta. |

Para cambiar a Copilot cloud agent: configura `GH_AW_AGENT_TOKEN` (ver la
[referencia de autenticación](https://github.github.com/gh-aw/reference/copilot-cloud-agent/#authentication)),
sustituye `create-pull-request` por `assign-to-agent` (`max: 1`) en el Dispatcher y recompila.

## Confianza e integridad

- Repositorio público: todos los lectores de GitHub usan `min-integrity: approved`, MCP con
  `allowed:` explícito y `cli-proxy: false`.
- Los jobs del agente son de solo lectura; todas las escrituras del agente pasan por salidas
  seguras con objetivos y `max` acotados. La única escritura fuera de ellas es el job determinista
  `record_attempt` (Dispatcher y Finisher), que solo crea o actualiza un comentario de registro con
  metadatos de confianza (rol, clave, ejecución, acción, fecha) y nunca contenido del agente.
- El Reviewer usa `checkout: false` y lee el diff por MCP. Ante una denegación explícita de
  integridad responde `noop` con "manual review needed".
- El Finisher solo descarga la rama del PR como objetos git en el host; el agente cambia a la
  revisión fijada **dentro del sandbox**, de modo que los pasos del host nunca ejecutan código del PR.
  Solo actúa sobre PR del mismo repositorio con la etiqueta `factory`.
- El Dreamer está habilitado porque el repositorio es público: recolecta metadatos de ejecuciones de
  forma anónima (`curl --disable`, sin credenciales ni registros) antes del agente, y su agente no
  tiene `bash` ni `edit`. Si el repositorio pasa a privado o interno, el colector escribe `null` y
  el Dreamer reporta `report_incomplete`: **deshabilítalo** hasta diseñar una ruta aprobada.

## Capacidad compartida y compuertas

- Dispatcher y Finisher comparten el grupo de concurrencia de flujo `repo-factory-coding` con
  `cancel-in-progress: false` y `queue: max`; el grupo se mantiene hasta completar las salidas seguras.
- Uso = PR abiertos de productores de código (autores `Copilot`, `copilot-swe-agent[bot]`,
  `github-actions[bot]` o etiqueta `factory`, **incluidos borradores**) + issues `factory:in-progress`
  sin PR vinculado + ejecuciones `in_progress` de los flujos cooperantes (derivados de los locks que
  declaran el grupo), excepto la ejecución actual. La lectura pagina por completo y usa el token del
  job, sin filtro de integridad. Un lock que aún no está registrado en GitHub cuenta 0 ejecuciones.
  Los PR humanos y de Dependabot no cuentan, pero la concurrencia no los limita.
- El Dispatcher admite trabajo solo si: es día laborable UTC, se ejecuta desde `main`, `compile.yml`
  terminó con éxito en la cabecera actual de `main`, hay capacidad disponible y existe un issue
  `factory:approved` elegible: sin responsables, sin PR abierto o fusionado, menos de dos intentos
  de la fábrica cerrados, sin ediciones de título o cuerpo (cualquiera, en el mismo segundo de la
  aprobación o después) hechas por alguien sin permiso de escritura, y **sin un intento ya
  registrado desde la última aprobación**.
- **Registro de intentos:** en cuanto se admite un issue (Dispatcher) o se selecciona un PR
  (Finisher), el job `record_attempt` añade una entrada a un único comentario de
  `github-actions[bot]` que empieza por `<!-- factory-attempt-log -->`. Se ejecuta en paralelo al
  agente, así que también cuentan `noop`, `report_incomplete`, fallos, tiempos agotados y
  cancelaciones. En el Dispatcher además **consume la aprobación** (quita `factory:approved`), de
  modo que los issues ya intentados no ocupan la cola de candidatos. Solo se confía en ese
  comentario; el texto del agente no puede crear entradas. Una reejecución ignora su propia entrada.
- Compuerta de publicación (`publication_gate`): depende de `agent` y `detection` y vuelve a evaluar
  elegibilidad, CI y capacidad (ignorando el intento de la propia ejecución y sin exigir la etiqueta
  ya consumida, pero sí el evento de aprobación vigente). Una denegación de
  política termina con éxito y `ready=false`; un error de lectura falla el job. `safe_outputs` solo
  se ejecuta si la compuerta tuvo éxito, `ready == 'true'` y `run_attempt` coincide con el intento
  actual.
- Finisher: clave = SHA de cabecera + checks fallidos + hilos sin resolver de autores de confianza.
  Enfriamiento de 10 minutos; máximo dos intentos de reparación. Si una reparación no cambia la
  clave (sin push útil, `noop`, fallo o tiempo agotado) o ya hubo dos, el siguiente intento es un
  único escalado (`factory:needs-human`) y después el PR se omite, de modo que el resto de PR
  `factory` siguen avanzando. Su compuerta exige que la cabecera no haya cambiado.

## Presupuestos y reportes

- Timeouts: Researcher 20 min, docs 15 min, Dreamer 15 min, Reviewer 15 min, Dispatcher y Finisher 45 min.
- Salidas: Researcher ≤ 2 issues, docs ≤ 1, Dreamer ≤ 1, Dispatcher 1 PR, Reviewer ≤ 3 comentarios + 1
  revisión, Finisher 1 push + respuestas/resoluciones acotadas + 1 comentario.
- `noop.report-as-issue: false` en todos los flujos. Se mantienen los valores por defecto
  `report-failure-as-issue: true`, `report-failed-jobs: true` y `report-as-issue: true` de la
  detección de amenazas: los fallos, `report_incomplete` y las advertencias de detección **sí**
  crean o actualizan issues de seguimiento, que no están limitados por los `max` de salida.

## Operación

- **Aprobar trabajo:** aplica `factory:approved` a un issue con criterios claros. Cada aprobación
  concede **un** intento del Dispatcher y la fábrica quita la etiqueta al admitirlo. Para reintentar
  (tras un traspaso, un fallo o un PR cerrado), vuelve a aplicar `factory:approved`. Si el autor
  edita el issue después de aprobarlo, revísalo y vuelve a aplicarla. Para cancelar un intento en
  curso, cierra el issue, asígnalo o aplica `factory:needs-human`.
- **Reiniciar el Finisher en un PR:** los intentos se acumulan en el comentario de registro del PR;
  un mantenedor puede borrarlo y quitar `factory:needs-human` para conceder nuevas rondas.
- **Revisar PR de la fábrica:** aprueba las ejecuciones pendientes (**Approve workflows to run**),
  verifica el CI en el **SHA final**, marca el borrador como listo para revisión y confirma que se
  activó el Reviewer. Repite la verificación de CI después de cada push del Finisher.
- **Cambios en flujos:** edita el `.md`, recompila con la acción de configuración fijada a SHA y
  confirma los `.lock.yml`:
  `gh aw compile --action-mode action --action-tag 77d9990c6365a3aec005be071518ac236abafce5`
  (commit de `github/gh-aw-actions@v1.4.8`; actualízalo junto con la versión de `gh aw`). Los PR
  generados en tiempo de ejecución excluyen locks y `.github/**`.
- **Re-revisar un PR:** las cabeceras nuevas publicadas con `GITHUB_TOKEN` no disparan eventos;
  ejecuta `gh workflow run factory-reviewer.lock.yml -f pr_number=<n>` (requiere permiso de escritura).
- **Pausar admisión:** deshabilita Dispatcher y Finisher
  (`gh workflow disable factory-dispatcher.lock.yml` y `gh workflow disable factory-finisher.lock.yml`).
  Reviewer, CI y Researchers siguen activos.
- **Reanudar:** reconcilia reservas `factory:in-progress`, PR abiertos y CI de `main`; después
  ejecuta `gh workflow enable` para ambos.

## Prerrequisitos y bloqueos

1. **Crear etiquetas** (las salidas seguras requieren que existan):
   ```bash
   for l in factory factory:research factory:approved factory:in-progress factory:needs-human factory:no-finisher factory:proposal; do
     gh label create "$l" --repo MG-Octodemo/magero-store --color 5319e7 --force
   done
   ```
2. **Inferencia Copilot:** confirma que la organización permite solicitudes de Copilot desde Actions
   (`copilot-requests`) con facturación de la organización.
3. **Permitir PR desde Actions:** *Settings → Actions → General → Allow GitHub Actions to create and
   approve pull requests* (necesario para `create-pull-request` con `GITHUB_TOKEN`).
4. **Evidencia de CI:** `main@b561e7f` no tiene ejecución de `compile.yml`. Tras fusionar, el push a
   `main` (o `workflow_dispatch`, añadido en este bootstrap) debe terminar con éxito. Sin esa
   evidencia la admisión permanece en pausa.
5. **Capacidad saturada:** hay 58 PR abiertos de Copilot. Con capacidad 3 el Dispatcher no admitirá
   trabajo hasta que se cierren o finalicen; no se añadió ninguna forma de saltarse el conteo.
6. **Antigüedad del motor:** el compilador no pudo verificar `engine.cooldown` con metadatos
   públicos de la versión; verifícalo antes de cualquier ejecución.
7. **Hallazgos conocidos de escáneres** (código generado por el compilador): `zizmor` marca
   `artipacked` (Medium) en el checkout de `safe_outputs` del Dispatcher y el Finisher, que necesita
   credenciales para publicar la rama, y `adhoc-packages` (Low). `poutine` y el `actionlint` del
   compilador (`gh aw compile --actionlint`) no reportan hallazgos. `compile.yml`,
   `copilot-setup-steps.yml` e `internal-logic.yml` usan acciones antiguas (`checkout@v2`/`v3`,
   `setup-dotnet@v1`); es preexistente y queda fuera de este bootstrap.
8. **Sin verificar:** la generación del parche de `push-to-pull-request-branch` después del cambio de
   rama dentro del sandbox del Finisher.

## Pruebas de humo posteriores a la fusión

Requieren **autorización explícita** y se ejecutan sobre la revisión exacta fusionada, siguiendo las
[compuertas de ejecución en vivo](https://github.com/github/gh-aw/blob/main/.github/aw/debug-agentic-workflow.md).
`--dry-run` omite los `steps:` y jobs personalizados: prueba el colector y las compuertas con
fixtures (`node --test .github/factory/`) y verifícalos en una revisión que sí los incluya. No
infieras éxito por la compilación o el estado del job; revisa la salida terminal registrada.

| Rol | Salida terminal esperada |
|---|---|
| Researcher | Vista previa de issue para un hallazgo nuevo reproducido; `noop` si no se reproduce; `report_incomplete` si falla una comprobación requerida |
| Dreamer | Propuesta a partir de evidencia pública; `noop` para `[]`; `report_incomplete` para `null` |
| Dispatcher | PR borrador para trabajo elegible; `noop` sin trabajo elegible; preselección denegada sin activar el agente cuando no hay CI o capacidad |
| Reviewer | Comentarios acotados para una cabecera elegible y evidencia legible; `noop` para cabeceras obsoletas o denegaciones explícitas de integridad |
| Finisher | Reparación o escalado para una cabecera elegible; `noop` si no queda reparación; publicación bloqueada con `ready=false` ante una denegación normal de la compuerta |

Verifica además que una denegación de la compuerta no falla el job, que no se publica nada en un
intento obsoleto, que `record_attempt` crea o actualiza el registro y que la siguiente ejecución no
repite el mismo issue (sin nueva aprobación) ni la misma clave del Finisher. Si una herramienta,
evidencia o compuerta no puede verificarse, registra el bloqueo y mantén el rol como no listo.
