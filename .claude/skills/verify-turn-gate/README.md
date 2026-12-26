# Verify the queue's turn gate

A chat message queued for an agent is typed later, by the server, when the agent's turn ends. herdr
reports a turn's start some time after its Enter, so "the agent is at rest" is true for a moment
after every send. The turn gate of `PendingInputs` (`apps/host/panes/pending-input.ts`) covers that moment:
once an Enter is committed, the queue gives out no further message until statuses that came after
that Enter have shown the turn to start and to finish. A break types the next queued message into
the turn the previous one started, where the agent takes it as a mid-turn steer or merges it into
the wrong turn, and nobody pressed anything.

The gate is changed by a dozen methods, and status events, a page leaving, the pane ending or
moving, the start timeout and a Send now can land between any two of their calls. Tests cover a
few of those orders. This check covers every order within its bounds.

## The rules

| Rule | What it says | What a break does |
| --- | --- | --- |
| `QueueWaitsForTurnEvidence` | From the `committing` of an Enter on, the queue is offered no message of that pane until readings of the agent made after that commit have shown the turn to start and then to finish: ready after work for an Enter that joined a turn at work, and ready, work, ready after the Escape of a Codex Send now. A reading is what herdr read when it answered a second look or sent a status event, a snapshot's status that no event overtook, or the last read of a later send. A second look's turn mark also tells the last work, or the last rest, herdr saw end before it. A reading made before the commit, or before a reading already counted, says nothing of the turn. The wait may end without that only where no message of the pane is left queued, in the step that ends it: the start timeout, the pane ending or moving. Where the agent itself tells a turn's end (a Codex on the server Ovis started for it: the turn `turn/start` answered with, or one that server says its thread runs), the queue is offered nothing until that end is told or can no longer be told. Told, it ends the wait of the Enter that turn was taken as, and of every Enter before it, as the server ran no turn when it took the message. No longer told, the turn's wait is by the readings again, also for a turn the queue did not start. A start timeout that passes while that end is awaited is judged once the wait is over. | The queue takes up the next message on the strength of a status that says nothing about the turn before it. |
| `NoAutomaticEnterIntoQueuedTurn` | The queue's own Enter never reaches the agent while the agent is on, or has yet to begin, the turn of a message this queue sent before it. | The message lands in that turn: steered into it, queued behind it by the agent, or merged with it. |
| `NativeQueuePreservesOrder` | A direct submission to the agent's queue waits behind earlier queued, in-flight, and unconfirmed messages on the same pane. | The second message reaches the agent first. |
| `QueueGoesOn` | With the agent at rest, herdr reading it so and nothing on its way that could change that, no message stays queued behind a wait that has no start timeout running, nor behind work nobody is at. The start timeout gives the message back to the person. | The message waits for ever, though the agent is free. |

The first rule is about the class and its callers, and is also asked with no description of the
agent at all: any status at any time. The second is the harm itself, and needs a description of
the agent and of herdr: see [what the check assumes](#what-the-check-assumes). A break of the
first is an early offer; whether a key follows depends on the queue's own reads of the pane before
its paste and before its Enter, which the second rule takes into account.

`gate-native-claude` and `gate-native-codex` check the first and third rules with two senders
and arbitrary status reports. A new message can join a committed turn. The host still checks
for earlier messages in Ovis before it presses the agent's queue shortcut. An explicit hold
is independent of later sends. The Codex run also checks that a turn tracked by its server
keeps the queue waiting. Neither run predicts when the agent reads a message in its own queue.

`QueueGoesOn` is asked in the `turns-*` runs, where an agent and herdr are described: with any
status at any time there is no moment at which nothing more comes. It does not ask that the
message is sent: after the start timeout it is held, and the person sends it.

Closing a Claude dialog restores the previous status only if it still applies. If a sender
has since committed another message, the old status cannot prove that the new turn ended.

## What is real code and what is described

- **Real.** The class. `explore.ts` imports `PendingInputs` from `apps/host/panes/pending-input.ts` and
  every step calls its methods. Nothing of `next`, `claim`, `committing`, `settle`, `apply`,
  `observe`, `heard`, `look`, `reread`, `unanswered`, `expire`, `hold`, `holdPane`, `move`, `forget` or `resend` is written twice.
- **Described: the callers.** Which methods are called in which order, and where an `await` lets
  something else in, is copied from `apps/host/core/pending.ts`, `pending-dispatch.ts`, `pending-frames.ts`, `status.ts`, `turn-looks.ts`, `status-collector.ts`,
  `status-raw-snapshot.ts`, `server-core.ts`, `session-manager.ts`, `agent-controller.ts` and
  `apps/host/agents/codex/codex-steering.ts` into the steps of `explore.ts`. The comment of each step in `explore.ts`
  names its code.
- **Described: the agent and herdr.** What an agent does with an Enter, when herdr reads it, and
  when a status event, a snapshot or a reconcile's baseline reaches the server. Only the `turns-*`,
  `finding-*` and `limit-*` runs use it.
- **The rule's own record.** `explore.ts` keeps, beside the class and without reading a gate, which
  Enters were committed and which readings came after each (`waits`, `evidence`, `committed`,
  `handOver`, `timedOut`).

## Tell a real bug from a wrong check

When a run that must hold breaks, go through its path step by step:

1. Find the step in `explore.ts` and open the code its comment names. Can the
   code take that step in that state, with those arguments? A step the code cannot take is a wrong
   check.
2. Is the step one stretch of code with no `await` on I/O in it, and are two steps the path puts
   an event between really split by one? Code between two `await`s is one step.
3. For a `turns-*` run, is each thing the agent and herdr do in the path something they do? A
   path that needs what a `finding-*` or `limit-*` run puts back is one of those, not news.
4. For `QueueWaitsForTurnEvidence`, is the record right to wait? It counts a reading only when it
   was made after the commit and not before one already counted. A path in which the turn did
   start and finish, by readings the record refused, is a wrong check.
5. Play the path on the real code. For the class alone: `new PendingInputs(() => {})`, then the
   calls of the path, then `next(pane)`. For the callers too, `apps/host/core/pending-left-lease.test.ts`
   shows the harness: `createPendingDelivery` with a fake `sight`, `clientSnapshot` and
   `serialize`, `spyOn` for `paneSendText`, `paneSendKeys`, `paneRead` and `paneProcessInfo` (have
   the spies ask the guard they are given, as `herdrRpc` does). Apply a status event as
   `status.ts` does, `delivery.pending.status(pane, status)` then `delivery.drainPending(pane)`,
   and do it inside the `paneSendKeys` spy to place it right after an Enter. Queue with
   `pendingFrames.submit` (`delivery: "queue"`), press Send now with
   `pendingFrames["pending-action"]` (`action: "steer"`), and read what was typed from the spies.
   For the status hub, `apps/host/core/status.fake.ts` gives `hub(undefined, pending)` with a real
   `PendingInputs`, its `handlers`, and `originalCollector` to run the real collector on a faked
   subscription and snapshot.

The replay must end in what the broken rule names, not only take the path's steps: `next(pane)`
gives a message for `QueueWaitsForTurnEvidence`, and the queue's Enter is typed for
`NoAutomaticEnterIntoQueuedTurn`. An early offer is not a typed key (`turns-ahead` has the first
without the second), so report which of the two the code did.

A path the real code follows to that end is a bug: report it with the path, and leave the rule and
the check as they are. A path it cannot follow, or one whose steps it takes without that end, is a
wrong check: correct the step, then run everything again.

## When you change the covered code on purpose

1. Change the steps of `explore.ts` that stand for the code you changed, so that they call the
   class as the new code does. Keep one step per stretch of code without an I/O `await`. A new
   caller of `committing` also calls `committed` (the rule's record), a new way to apply a status
   calls `evidence` with when it was read, and a new way to end the wait calls `handOver`, which
   ends it only when no message of the pane is left queued.
2. Each `broken-*` run must still break its rule. A variant whose text left the file gets the new
   text. A new rule gets a variant and a run of its own.
3. If your change fixes a finding, its `finding-*` run stops breaking and the check says `WRONG`.
   Move what that run puts back (as `steerPastEnd`, `sendNowDuringRestart`, `baseline` and `atOnce`
   were in `check.ts`) into `described`, so the main runs ask the rules with it, and delete
   the run and its line below. Where the main runs would no longer end with it, give it runs of its
   own that ask every rule (`turns-late-*`). Then run the whole check again.

`scripts/verify-turn-gate.test.ts` prints how to run the check and record the pins when the
covered code changes.

Never weaken a rule, the rule's record or a bound to make a run pass. When the product should
behave differently, say so to the maintainer first.

## The second look

A snapshot can answer ahead of status events herdr sent before it (`apps/host/herdr-host/collector.ts`
says so; on herdr 0.9.5 a read was ahead in 152 of 200 changes), and no event says where it belongs. So an event of
the turn before could pass for the turn the queue's Enter started (order B of #4118, which was
`finding-late-status-events` here). While an Enter's turn is awaited, an event of herdr's is now the
pane's status and nothing more (`PendingInputs.heard`). herdr is asked again (`agent.get`, in
`readTurnAgain` of `apps/host/core/turn-looks.ts`): once as the Enter is committed, and once for each event
that may have shown the turn begin or end. The answer to a look asked after the Enter is later than that Enter
whatever the event was, and it is the evidence (`reread`).

Three things make an answer count, and each has a planted fault that breaks a rule without it:

- **It was asked once the send was over** (`PendingInputs.sent`). An Enter waits for its connection and the last
  looks at its pane on Herdr 1, and for its attach on herdr-core; `agent.get` waits for neither, so the look asked
  at the commit is usually answered before the Enter is at the terminal. It may tell work of the turn before, which herdr
  read late, and is no evidence (`broken-early-look-counts`). It tells the turn mark to start from, and only where it
  finds a rest: the end of work read there would pass for the end of the Enter's turn
  (`broken-early-work-is-the-mark`). An event told before the send is over is asked about after it. So is a turn the Enter
  was to join and that was told over before: no event may be left to come (`broken-told-end-not-looked`). The start timeout
  runs from the end of the send too (`broken-timeout-from-the-commit`). `turns-late-slow-enter` asks every rule with an
  Enter that takes time.
- **It is still the look the wait asked for.** A later Enter has a wait and a look of its own
  (`broken-look-of-another-wait`). A reading counted while herdr was asked may be the newer of the two,
  so the answer is dropped and herdr is asked again (`broken-older-look-counts`; not asking again
  is a planted fault of the model `formal/pending-late-events.tla.ts`).
- **Its turn mark** (`apps/host/panes/turn-mark.ts`). Both runtimes count the turns they saw end: herdr-core with a
  terminal's `turn`, Herdr 1 with `completion_seq`. A rest under another mark than the first look's
  ended work done since, so a turn too short to be read at work still ends the wait. A rest
  under the same mark ends nothing (`broken-rest-without-mark`). During a Codex restart, work under
  another mark is the replacement turn, unless a question was told since (`broken-question-for-a-restart`).

An answer that counts also overtakes a submit's read still on its way, as an event does: that read may be
of the turn before. `turns-late-asks` finds the early offer where it does not.

A look has a second (`LOOK_TIMEOUT_MS`; herdr answers in about 10 ms). One that gets no answer in that time, an error, or an
answer Ovis's own evidence overrules (`queueReading` in `turn-looks.ts`) is as if it had not been asked
(`PendingInputs.unanswered`): what was told since herdr's last answer counts, in its order, and for the rest of that wait so
does each event of herdr's as it comes, as before the second look. Nothing further has to come for the wait to end. A look
thrown away instead (`broken-no-answer-forgotten`), or what was told before it lost (`broken-told-before-no-answer-lost`),
leaves a message waiting for ever. The start timeout waits for a look that is wanted or under way, a second at most.

A rest that asked for no look would leave the queue waiting (`broken-rest-not-looked`). The
`turns-late-*` runs let events come late, with each runtime's marks and with none (`marks`); taking
events for evidence again breaks a rule there (`broken-event-counts`).

## What the check assumes

When a run permits the pane to end, it also permits replacement of the whole herdr. That
step calls the real `PendingInputs.replaced`, retires every old row and invalidates the
old delivery leases. It does not count a replacement as evidence that a turn finished.

- **Bounds.** One pane, and in `gate-two-pages` and `turns-moved` the id it gets when herdr moves it
  once. Three messages from one page, or two messages from two pages in those two runs, each sent to
  queue or to hold. One time the agent stops to ask. One reconcile. The `turns-late-*` runs send two
  messages from one page. Only `turns-late-asks` has the stop to ask there, and it leaves out the
  reconcile: with both, it would not end. Status events, Send now, Discard, a held copy sent again,
  pages leaving, the terminal restarting, the pane ending and the start timeout are not bounded.
- **One step.** Code between two `await`s on I/O is one step. One pane's lane runs one task at a
  time (`serialize`), and a task starts when the lane is free; status events, `expire`, a page
  leaving and the pane ending or moving come between any two steps.
- **Time.** The start timeout passes all at once, at any point after a commit, and starts again when that send is over; the
  100 ms timer also runs with no time passed. Clock values, event counts and the order of readings are kept
  only as far as they compare. herdr's rest is `idle` in some runs and `done` in others.
- **`unknown`.** herdr reads no agent in a pane its agent left. In the `gate` runs a status event can
  say `unknown` at any time (a turn seen to start then waits for its start timeout again, #4144); no
  read says it, and the `turns-*` runs describe no agent that leaves.
- **What is saved of the class between steps.** Its rows in order (owner, pane, state, on its way,
  overtaken by a move), `statuses`, `events`, and `gates` (with `joined`, `lenient`, `mark`, `sending`, `marks`, `wants`, `passed`,
  `asked` and `byEvents`). A look under way is saved with whether it was asked after the send and what herdr answered it, and,
  while a look may still get no answer, with how much had been told by then (`told`). Readings from before the first Enter
  still waited for are one, as none of them says anything of a wait. Not saved, because no step here reads
  them: the outcomes of rows that are gone (`removed`), held-copy sends once settled (their row is
  then gone or uncertain, and no step sends that copy again), a row's fault and times. A new step
  that reads one of these must save it.
- **After `committing`.** A send that fails after its paste is settled uncertain (`wrote` in
  `dispatchPendingText`). A Codex steer can also fail after the write. While Ovis waits for a
  reply, a turn can end, a status can arrive, a page can leave or the pane can move. If Codex
  confirms that it took nothing, Ovis calls `holdQueued` on the original pane and settles the
  refused message as held. A lost reply leaves the message uncertain.
- **The agent and herdr, in the `turns-*` runs.** The agent is at rest or on a turn, and may stop
  to ask. An Enter that reaches it at rest starts a turn; one that reaches it at work joins that
  turn; Codex shows a Send now's Enter in its steering panel until it takes it into the turn or
  Escape interrupts the turn, after which it starts a turn with it. That Escape is written within
  1.5 s of the Enter or not at all (`interruptCodexSteering` asks its deadline of the key as it is
  written), so none lands after the start timeout. herdr reads the agent's state
  at any later time, missing states in between, and sends a status event per change, naming the
  pane's id at the time, applied in order at a later time. In the `turns-late-*` runs that is any
  later time: also after a snapshot that said the same, an Enter's `committing` or the user's next
  action, and in the Claude runs and `turns-late-codex-past-timeout` after the start timeout too. In
  the other `turns-*` runs it is before each of these, or they would not end; `turns-ahead` lets a snapshot answer first. A snapshot says herdr's reading, or
  the status of an event applied during the read.
- **A Codex on the server Ovis started for it, in the `served` runs.** A send asks that server before it
  types. The server knows what its thread does with no delay: it takes a message as a turn only while
  the agent is at rest, with no status event still on its way at that commit, and its answer comes
  in a later step, or never. On a turn it takes nothing and says so. It tells the end of the turn the
  queue waits behind only once the agent has ended that turn, and its connection can end at any
  time before. If the host loses proof of the target before turn/start, it refuses the immediate
  submit or holds the pending message. A proven target can still fall back to typing, so these runs
  ask the rules with both ways of sending. They ask with two messages and no stop to ask.
- **The second look (`looks`).** In the `turns-late-*` runs it has steps of its own: herdr answers it at
  any time after it was asked, with what it reads and its mark at that moment, and the queue is told
  later still (before the start timeout, except in the runs whose events may come after it), with
  events, a submit's read and another Enter between any two of these. One pane has one look at a time; a look wanted meanwhile follows it. The other `turns-*` runs
  answer it in the step that wanted it, or they would not end. In the
  `*-no-answer*` runs one look gets no answer the queue can go by, at any time after it was asked; in the others an answer
  only takes longer. The look of a pane that moved or ended is left out: its wait is gone with it (`PendingInputs.forget`).
  Which answers Ovis's own evidence overrules (`queueReading`) is not described: any one may be.
- **The second look with no agent described.** In the `gate-looks` runs it says any status at any time,
  under the same mark or another. Work under another mark stands there for a rest in between, unless an
  event has told a question, or no agent, since the last commit. In the other `gate-*` runs herdr
  sends no event and answers no look: a turn shows by the statuses Ovis reads itself and by the reads
  of a send. With the looks they would be about fifteen times as large.
- **Known limits of status evidence** (`limit-*`). The gate counts what herdr reads after
  `committing`. It cannot tell them from the turn its Enter started when the agent changes
  between `committing` and the Enter's arrival (`limit-slow-enter`; with herdr alone reading, answering and telling its
  events in between, `turns-late-slow-enter` holds), or when an Enter that arrives
  during a turn waits in the agent's own queue past that turn's end and runs as a turn of its own
  (`limit-own-queue`). A turn something else starts (typing at herdr's
  terminal, a turn the agent resumes by itself) breaks no rule: `turns-other-turn` holds with such a
  turn. Also assumed: the agent begins a turn it has in its own queue, and herdr reads a turn's
  start, well within the 10 s start timeout, counted from the end of the send. After that timeout the wait is over, and a message
  queued later goes by herdr's status alone.
- **A look without an answer.** From then on that wait goes by herdr's events, as every wait did before the second look. Two
  things follow, and the runs ask for what is left:
  - Where the turn a Send now was to join was told over before its Enter, that rest is all there is to go by. The Enter then
    counts as having joined that turn once the start timeout passes with no work told, as with a rest told after it, and the
    queue is offered its next message, though nothing read since the Enter shows its turn. So the `turns-no-answer-send-now-*`
    runs ask `NoAutomaticEnterIntoQueuedTurn` and `QueueGoesOn`, which hold: the queue reads the pane before it types. The
    `turns-no-answer-*` runs without a Send now hold every rule.
  - Where events come late too, the end of the turn before may end the wait too early. `turns-late-no-answer` therefore asks
    `QueueGoesOn` alone. That takes a herdr that is silent for a second and then tells an old event.
- **What the first rule does not ask.** It takes the last read of a later send as a reading of the
  agent, as the gate does (a steering `committing` starts with work seen). It ends a wait when no
  row of the pane is left queued, and does not ask that those rows were held rather than dropped.

## Not covered

- Whether Codex's server tells the end of the right turn (`Connection` in `apps/host/approvals/codex.ts`,
  by the pane's own thread and the turn's id: its tests). The check takes a told end as that turn's.
- Whether the status the queue is told is right: herdr's detection, `CompletionTracker`,
  `restingClaude`, `queueStatus` and `queueHeld` (a Claude that rests on a background subagent or
  resumed a turn by itself), OmO and Letta. The check takes the status given to
  `pending.status` and the one a snapshot shows as herdr's reading.
- Statuses outside herdr's ordered event stream and the modeled native agent baselines,
  including a wrapper's provider work, a resync after lost events and a replay (both reach the queue through `pending.baseline` as a reconcile's
  baseline does: `apps/host/core/pending-turn-gate.test.ts` plays them on the real collector), the
  idle told when a finished pane is focused, the transcript's
  late verdicts (`claudeLate`, `codexRest`), `tellQueue`. The `gate` runs cover them as far as the
  class goes (any status at any time); the `turns-*` runs do not describe them.
- A pane's first message (`FIRST_MESSAGE_OWNER`, `holdItem`, `rehold`), omp's start
  (`waitingFor`, `holdQueued`, a message queued behind a starting omp with no `observe`), a message for an agent alone, Grok's second Enter after a Send now,
  agy's alt+m after a Send now (it joins the turn at work, so it arms no restart: `SEND_NOW` in
  `apps/host/agents/codex/codex-steering.ts`), Pi's receipt.
- Transport loss and reconnect. A host-authorized row keeps its position and uses the same
  gate as a connected sender. `verify-pending-lease` covers when that authority ends. The
  bookkeeping of `resend` around a Send now (a repeated request gets the first one's answer): read,
  not explored. A held copy sent again is explored, as one step, for a row still listed.
- A frame that already waits in the lane behind another, and what it captured before it got
  there. A pane id herdr gives to another pane. A pane moved twice, or onto an id in use.
- Which turn receives an explicit send. **Send now** can also move a message ahead of earlier
  rows. `NativeQueuePreservesOrder` checks only a plain send to the agent's queue.
- Whether a message is typed twice or after its page left (`verify-pending-lease`). Whether a
  held message stays held, or a row is dropped. Whether the queue goes on where no agent is
  described: a wait that never ends breaks no rule of the `gate` runs.
- Several panes. More than three messages. Whether the check matches code that changed since
  `pins.json` was last recorded.
