# Preferencias

## Motor agéntico

- **Motor preferido por el desarrollador:** no declarado explícitamente.
- **Motor seleccionado:** `pi` (todos los flujos de la Repo Factory y `daily-doc-sync`).
- **Base:** alternativa Pi. La receta de Repo Factory prefiere Pi para automatización en segundo
  plano cuando no hay una elección explícita ni una convención establecida de motor GH-AW.
- **Evidencia revisada:**
  - `.github/copilot-instructions.md` y el uso de Copilot cloud agent y de la revisión de código de
    Copilot indican que el equipo usa el asistente Copilot, no una elección de motor GH-AW.
    Sus convenciones se incluyen en los prompts de cada flujo.
  - `.github/workflows/daily-doc-sync.md` (único flujo GH-AW previo) no declaraba `engine` y heredaba
    el valor por defecto del compilador; no se trata como preferencia.
  - No existen `.pi/`, `CLAUDE.md`, `.claude/` ni `.codex/`.
- **Preferencias de inferencia confirmadas:** ninguna.
- **Inferencia seleccionada:** GitHub Copilot mediante `permissions.copilot-requests: write` y
  `engine.model-provider: github` (repositorio de organización; sin PAT). Enrutamiento de modelos de
  GH-AW: `router/economy` para Researchers, Dreamer y Reviewer; `router` para Dispatcher y Finisher.
- **Incertidumbre:** no se pudo listar los secretos de Actions (sin acceso), ni verificar que la
  organización permita `copilot-requests` desde Actions, ni la antigüedad (`engine.cooldown`) de las
  versiones del motor. Si el equipo prefiere `copilot` como motor, cámbialo aquí y en los flujos, y
  recompila con `gh aw compile`.
