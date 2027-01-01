---
name: train-small-model
description: Train, judge and ship a small model of our own for one narrow local job (thread titles, a classifier for turn endings or asks) — a measurable goal first, a blind judge on messages kept out of training, a pretrained start, teacher labels filtered by confidence, cheap checks over the candidates, a guarded run on a shared graphics card, and an export to the runtime the product uses. Use before proposing, training, judging or shipping any small trained model, or when someone asks whether a small model could do a job.
---

# Train a small model

What the thread-title work taught, in the order the work happens. It cost several nights of graphics-card time and
many judge rounds; most of it is about not fooling yourself. The record of that work is SM1–SM10 in
[plans/15-inspiration.md](../../../../plans/15-inspiration.md#small-trained-models-2026-12-26).

## 1. Goal, baseline and the one number

1. Write the goal as numbers before any training: a score on a fixed test set, a bad-result share, a size and a time
   per answer on named hardware. A feature that spends machine time on its own ships off by default.
2. The test set is **invented** text, written for the job, never trained on, and split off before the first run.
   Real messages never go to an outside model or to a host that is not the owner's, and weights trained on real
   messages never leave the owner's machines.
3. Always score a reference next to the model in the **same** judge run (today's answer, or what an agent writes).
   Judges use different scales: one judge put the same models a whole point higher than another. Compare the
   **share** (model score ÷ reference score), never a raw score against a goal set under another judge.
4. Repeat the judge run at least twice before calling a gain: the share moved by about ±0.01 between identical runs.

## 2. Judge

1. Blind: the judge sees shuffled candidates without model names, in batches, with one fixed rubric and a "bad" line
   (3 of 10 or less). Keep every round's marks in `.tmp/<topic>/<date>/`.
2. Word-overlap measures (shared words with the reference) misled: they ranked a model up that every judge put last.
   Use them for checkpoints at most, never for a decision.
3. Free judges only see invented rows, with a zero price cap; a paid judge needs the owner's or orchestrator's go.

## 3. Train

1. **Start from a model that already knows language** (Apache-2.0 or MIT, licence read). Models trained from scratch
   at a few million weights lost to everything, in every version.
2. **Size beats more of the same data.** Doubling rows of the same kind gained nothing measurable; the next model size
   up gained clearly. Ask the owner for the size and time budget first, then take the largest model inside it.
3. **Distil from a bigger model, keeping only what it is surest of.** Fine-tune a bigger teacher, let it label the
   training messages, score each label by its mean token log-probability, and train the small model on the teacher's
   label for the surest half and on the reference label elsewhere. This beat both the raw references and the
   unfiltered teacher labels, at the small model's size and speed.
4. **Cheap checks over the beams are free points.** Generate a few beams and take the first that passes plain rules
   (same language as the input, no unknown-piece mark `⁇`, no repeated word, fits the length). It never hurt and
   fixed most broken-letter and wrong-language answers.
5. **Sort the remaining bad answers by failure mode before adding data.** What was left were meaning errors (naming a
   detail instead of the ask, naming the wrong task), mostly on structured briefs. More rows of the same kind do not fix
   those; contrast rows per failure mode are the next thing to try.

## 4. Run on a shared graphics card

1. The card may be needed for something else at any moment: train under a guard that stops on a full-screen program, rests between
   steps, saves every few minutes, and resumes exactly from the last save. Stop only on the guard, never by timer.
2. Log temperature and power with the time every ~10 s to a file that survives a restart, and keep it.
3. `pgrep -f` on an ssh command line matches the shell running it: anchor the pattern (`^…`) or start the process under
   a fixed name (`exec -a <name>`). Every long or remote step gets a deadline or a trigger that wakes you; a silent ssh
   that never returns leaves the host idle.
4. Keep everything in one folder of our own on that machine, and remove that folder when the work there ends.

## 5. Ship

1. The training runtime is not the product runtime. Export early (8-bit ONNX for a Node runtime) and measure size and
   time per answer again there, on named hardware, next to the training runtime's numbers; a figure from PyTorch's
   8-bit is not the shipped figure.
2. Check every quantized build against the full-precision titles on the same messages before timing it. A T5 model
   loses its meaning under the usual 8-bit of weights and activations (most titles change); 8 bits on the weights only,
   with 8-bit compute, keeps nearly every title and is also the fastest. Quantize each decoder before merging them:
   quantizers skip merged subgraphs.
3. Load the exported weights with the library version that trained them, or check the config a newer version wrote
   (a tied output layer read as untied, or the reverse, gives fluent nonsense).
4. A runtime dependency stays out of the default install: the plugin declares it in `notrecode.requires.packages`, and
   enabling the plugin names the install step. The model file comes from a folder setting until the owner decides how
   it is distributed; publishing weights is outward-facing, and weights trained on another provider's outputs need
   that provider's terms read first.
5. The model replaces an operation through a contribution (`contribute(op).impl({ overrides })`), off by default, with
   the same checks as in the judge rounds, and a test on a tiny random-weight model of the same shape.
