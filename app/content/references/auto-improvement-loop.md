# Auto-Improvement Loop

## Use When

- The user asks to improve the Wisdom OS skill.
- Routing repeatedly feels wrong.
- A toolkit module is added or changed.
- The user asks to run evals or autoresearch.

## Principle

Apply Karpathy-style autoresearch to the skill system, not to the user's life decisions.

Editable during an improvement run:
- `SKILL.md`
- `references/toolkit-router.md`
- toolkit reference files
- templates

Read-only during an improvement run:
- eval cases
- rubric
- source philosophy docs
- prior baseline outputs

## Loop

1. Create a fresh improvement run name.
2. Read the in-scope files.
3. Score the current skill against the eval set.
4. Propose one focused change.
5. Apply the change.
6. Re-score the same eval set.
7. Keep the change only if score improves or equal score comes with simpler behavior.
8. Revert regressions.
9. Log the result in `evals/results.tsv`.
10. Stop at the agreed iteration budget.

## Default Budgets

- 3 iterations for a small tuning pass.
- 10 iterations for a serious improvement pass.
- Unlimited loops only with explicit user approval.

## Results TSV

```text
iteration	score	toolkit_selection	system2_activation	premise_challenge	artifact_quality	next_action	brevity_control	uncertainty	status	description
```

## Guardrails

- Never optimize for agreement.
- Penalize unnecessary framework use.
- Penalize false certainty.
- Prefer clearer and shorter behavior when scores tie.
- Do not modify decision-ledger entries without explicit user approval.

