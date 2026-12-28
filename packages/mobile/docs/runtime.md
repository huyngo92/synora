# Mobile runtime

## Per-step diagnostics

Studio associates static runner milestones and failure categories with each case, device and step. It retains at most 48 milestone events per running step and rejects late or unrelated notices. Helper code receives a filtered `notice` callback with a fixed vocabulary (for example `Authentication transition pending (masked).`), not a raw logger; arbitrary text and credential values are ignored. Screenshots and raw driver output remain separate from step diagnostics.

Project plugins are explicitly trusted local code for human validation, run, suite and Studio commands only. CLI AI/MCP commands do not load them. A Studio with any project plugin or registered helper refuses AI Full Access before queuing a run; use a separate plugin-free Studio for generic AI automation.
