# Commander Tabletop Simulator — Escalations Queue

> **Purpose:** Tracks engine tickets or failing simulation seeds that exceeded **3 local Ollama (`qwen2.5-coder:7b`) autofix retries** and were cleanly reverted (`git checkout -- .` / `git reset --hard HEAD`) for cloud/human review.

| Date (UTC) | ID / Seed | Branch | Category | Failure Summary | Artifact / Failure Dump | Status |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 2026-12-19T01:08:33.673Z | audit-seed-3 | `autofix/audit-layers-rule-613-layers-sky-s-f18fb2` | LAYERS | seq=11685 T52/DECLARE_BLOCKERS exp={"controllerId":"p1","power":5,"toughness":4,"subtypes":["Soldier","Angel"],"keywords":["FLYING"]} act={"controllerId":"p1","power":3,"toughness":2,"subtypes":["Soldier"],"keywords":["FLYING"]} / layers :: | `tests\sim\failures\audit-3.json` | OPEN |
| 2026-12-19T01:29:08.764Z | audit-seed-3 | `autofix/audit-layers-rule-613-layers-sky-s-f18fb2` | LAYERS | seq=11685 T52/DECLARE_BLOCKERS exp={"controllerId":"p1","power":5,"toughness":4,"subtypes":["Soldier","Angel"],"keywords":["FLYING"]} act={"controllerId":"p1","power":3,"toughness":2,"subtypes":["Soldier"],"keywords":["FLYING"]} / layers :: | `tests\sim\failures\audit-3.json` | OPEN |
| 2026-12-19T01:29:59.486Z | audit-seed-25 | `autofix/audit-layers-rule-613-layers-pheli-b58e63` | LAYERS | seq=14398 T68/MAIN_1 exp={"controllerId":"p1","power":4,"toughness":4,"subtypes":["Dog","Angel"],"keywords":["FLASH","FLYING"]} act={"controllerId":"p1","power":2,"toughness":2,"subtypes":["Dog"],"keywords":["FLASH"]} / layers :: Rule 613 L | `tests\sim\failures\audit-25.json` | OPEN |
