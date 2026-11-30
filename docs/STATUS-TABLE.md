**The eight STATUS words (owner 2026-11-11; `needs-starter` 2026-11-30). Take the first row that is true.**

| # | Word | Use it when | Never when | Who acts next |
|---|---|---|---|---|
| 1 | `done` | The goal is reached, you have the proof, nothing of yours is still running, **nothing is left and nothing is unverified** | A part is open, a bug of the task is filed and not fixed, an item is unverified, a worker or job of yours still runs, or it is "merged, not checked" | Nobody |
| 2 | `running` | Work **of yours** is still going: your background job, a worker session you started. You will be woken and continue | Nothing is actually running | Nobody; the harness wakes you |
| 3 | `waiting` | You depend on something **not yours** that ends by itself: a lane request, a deploy, a lease ticket, another session's work, a named time | You could work on something else meanwhile, or nothing will ever end it | Nobody; the harness wakes you |
| 4 | `needs-manager` | You need a decision or an answer (technical, merge, deploy, lease, design) | You have a recommendation and the choice is reversible: decide | Manager |
| 5 | `needs-starter` | Another agent session started you (the brief says which) and you need its answer: a question, a decision, your suggestion list | No session started you (the owner, the dashboard or the manager did) | The session that started you; gone: the next one up, the manager, else the owner |
| 6 | `needs-owner` | Money, customers, deleting shared data, a credential only the owner holds, a physical action, or your yes / no on an improvement suggestion the session listed | Anything else, any session the manager started (it ends `needs-manager`) and any session another session started (it ends `needs-starter`) | Owner |
| 7 | `blocked` | You **cannot work** and nothing running will fix it: someone must act (a device is dead, an access is missing) | Something is running or queued (that is `running` or `waiting`) | Manager |
| 8 | `failed` | You stopped and the goal is **not** reached after you tried what you could, **and you investigated**: the line names the cause and the next plan | You have not tried, work is still running, or you have no cause and no plan yet | Manager |

Forms: `done — <what> · goal: achieved · evidence: <links / run ids / frames>`; `running: <job id / worker names> — <what is left>`; `waiting: <id / ticket / session / time>`; `needs-starter: <the question or decision for the session that started you>`; `blocked: <what stops you> · tried: <list> · need: <who must do what>`; `failed — goal not achieved: <why> · tried: <list> · cause: <what you found> · plan: <next approach, who does it>`. "blocked: waiting on ..." is never right. A green / pass / proven claim carries its evidence.
