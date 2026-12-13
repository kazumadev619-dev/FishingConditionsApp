# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps those roles to the label strings in this repo's issue tracker. CI checks that every backticked label in the right-hand column exists.

| Label in mattpocock/skills | Label in our tracker | Meaning                                  |
| -------------------------- | -------------------- | ---------------------------------------- |
| `needs-triage`             | (not created)        | Maintainer needs to evaluate this issue  |
| `needs-info`               | (not created)        | Waiting on reporter for more information |
| `ready-for-agent`          | (not created)        | Fully specified, ready for an AFK agent  |
| `ready-for-human`          | `ready-for-human`    | Requires human implementation            |
| `wontfix`                  | `wontfix`            | Will not be actioned                     |

When a skill asks for a role whose label is not created, ask the owner instead of creating it or using an `agent:*` label.
