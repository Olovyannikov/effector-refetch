---
'effector-refetch': minor
---

Set `fork({ values: [[$queryServer, true]] })` for each SSR request to suppress polling and limit barrier waits to five seconds. Pass `{ barrierTimeout: ms }` instead of `true` for a custom limit. Background poll timers no longer hold `allSettled` open. Calling `cancel` or `reset` clears the timer.

Hydration restores settled status, params and errors and checks cache expiry. Error snapshots omit stacks, bodies, causes and custom fields outside the public allowlist. Keep messages safe to display. Discard persisted snapshots from older versions on upgrade. Transfer cache entries separately if the client calls `start` again.
