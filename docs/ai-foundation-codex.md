# Fundação de IA portada para o Codex

O repositório base foi feito para o Claude Code. Conforme o enunciado do Desafio 5, esta fundação foi portada para as convenções do **OpenAI Codex**. Os arquivos originais do Claude Code foram **mantidos sem alteração**; os arquivos do Codex foram **adicionados** ao lado.

## Mapeamento

| Claude Code (original) | Codex (portado) | Observação |
|---|---|---|
| `CLAUDE.md` | `AGENTS.md` | Conteúdo igual; caminhos atualizados; seção "Codex" com equivalências e índice de rules. |
| `nestjs-project/CLAUDE.md` | `nestjs-project/AGENTS.md` | Idem. |
| `next-frontend/CLAUDE.md` | `next-frontend/AGENTS.md` | Idem. |
| `.claude/skills/*` | `.agents/skills/*` | Mesma estrutura. Frontmatter só com `name`/`description`; nota de adaptação no topo das skills do workflow. |
| `disable-model-invocation: true` | `agents/openai.yaml` com `policy.allow_implicit_invocation: false` | 16 skills (as do workflow só rodam quando chamadas com `$nome`). |
| `/nome` (slash command) | `$nome` | Ex.: `$research`, `$plan-context`, `$implement`. |
| `.claude/agents/*.md` | `.codex/agents/*.toml` | 6 sub-agents de leitura, `sandbox_mode = "read-only"`. |
| `.claude/rules/*.md` (com `paths:`) | `.agents/rules/*.md` + tabela em `AGENTS.md` | O Codex não carrega rules por glob; o `AGENTS.md` manda ler a rule antes de editar o caminho. |
| `.mcp.json` | `.codex/config.toml` | context7, postgres e figma (figma desabilitado por padrão). |
| `.claude/settings.json` (hook "ative as skills") | regra "Agent Skill Usage" do `AGENTS.md` | Hooks do Codex são experimentais; a regra já existia no `CLAUDE.md`. |
| `AskUserQuestion` | pergunta direta no chat | Documentado nas notas de adaptação. |
| `Agent` + `subagent_type` | custom agents / `worker` / `explorer` | Idem. |

## Como usar

1. Abra a raiz do repositório no VS Code com a extensão do Codex (ou rode `codex` no terminal na raiz) e marque o projeto como confiável (trusted).
2. Chame as skills do workflow em ordem: `$research` → `$plan-context` → `$plan-validate` → `$plan-resolve` → `$plan-build` → `$implement`.
3. Os artefatos gerados são os mesmos do Claude Code (`docs/decisions/`, `docs/phases/phase-03-videos/`).
