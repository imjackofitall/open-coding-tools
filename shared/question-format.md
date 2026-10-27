# In-file question format

Every judgement call goes in the plan file, never only in chat. Use this exact shape:

```markdown
#### QX. {short question title}

{One or two sentences explaining the question and why it matters.}

- [ ] Option A — {short description of what this option means and when it's right}
- [ ] Option B — {short description} **(recommended — {one-line reason})**
- [ ] Option C — {short description}
- [ ] Other — notes:
    - _{your note here}_

**Notes / reasoning:**

- _{anything you want me to know about the pick}_
```

Rules:

- **Every question gets an Other slot and a Notes slot.** The user can always fill them with an alternative or a reason.
- **Mark your recommendation inline** with a one-line tradeoff. Don't make the user derive your opinion from scratch.
- **Only offer concrete, described options.** "How should we handle X?" with no options is a failure mode.
- **Don't ask what the codebase can answer.** Read the code first; ask only for judgement calls (UX, priorities,
  scope, thresholds).
- **Questions have IDs** (Q1, Q1a, Q2, …) so later conversation can reference them precisely.
- **Cap one round at ~3 questions.** Pick the ones that unblock the most other decisions; hold the rest for the next
  round.
