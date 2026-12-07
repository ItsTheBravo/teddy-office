# Teddy Office

[![CI](https://github.com/ItsTheBravo/teddy-office/actions/workflows/ci.yml/badge.svg)](https://github.com/ItsTheBravo/teddy-office/actions/workflows/ci.yml) [![Runs from a clean clone](https://github.com/ItsTheBravo/teddy-office/actions/workflows/run-from-clone.yml/badge.svg)](https://github.com/ItsTheBravo/teddy-office/actions/workflows/run-from-clone.yml)

A VS Code extension that shows a pixel-art office where every worker is a teddy bear and every bear is a persistent AI agent. The bears work at their desks, take coffee breaks and pin notes on a corkboard while doing real work for their owner: triaging email, answering data requests, drafting routine messages and reviewing each other's output. This is an anonymised copy of a real personal project: names, clients, workspaces and the sample workspace are placeholders or removed.

Each bear has its own persona, notes and task queue and works through the GitHub Copilot models exposed by the VS Code Language Model API (`vscode.lm`). There are no API keys: signing in to Copilot is the only authentication.

![The office by day](docs/img/office-day.png)

![Bears do the work; a council checks it; a person decides](docs/architecture.svg)

*The pixel office above is rendered by the extension's own preview script from mocked data.*

## What it shows

- **Multi-agent roles:** a PA bear that triages incoming mail, desk bears for data analysis and presentations, a code reviewer, a researcher, a routine-work ("BAU") lead, and a five-bear **council** that reviews work before it reaches the owner. Reviewers each say whether they would block it, and a chair gives the verdict (SHIP, REVISE or HOLD). Work that can be fixed goes back to its bear and is checked again.
- **Human in the loop:** anything that would reach another person waits for the owner's OK. Email drafts are saved, never sent. Files are only filed on an explicit OK.
- **Safe tool use:** the bears query published Power BI models read-only, read Excel and CSV files, and build workbooks, through a Python bridge (`bridge/`) that talks to classic Outlook, scheduled tasks and the Data Desk. The bridge has its own tests.
- **Cost and limits:** budgets per bear (`src/core/budget.ts`), a task queue with limits, and a log of what each task cost.
- **Routine-work monitor:** checks daily, weekly and monthly pieces every hour without a model, tells the owner once when something is late or broken, and offers re-runs of failed scheduled tasks for approval.
- **A work board** of what each bear is doing, a **morning briefing** and **summary emails** to the owner only.
- **A custom renderer** (`media/`) for the office scene, with an HD look, lighting by time of day and a camera that follows the action.

## Privacy and opt-in

Every feature that touches mail, Planner, scheduled tasks or the routine-work monitor is **off by default** (teddyOffice.mail.enabled, .bau.enabled, .summary.enabled, .planner.enabled, .dataDesk.enabled). Nothing is hard-wired to any particular mailbox, address, folder or plan: when you switch mail on, the Outlook bridge works with the Outlook profile of whoever runs it, locally, and the default sort folders are generic (Inbox/Needs Action, Inbox/FYI, ...). Drafts are saved, never sent, and the only automatic email goes to the mailbox's own address.

## How to run it

You need Git, Node.js 22 and Python 3.12.

**Windows (PowerShell)**
```powershell
git clone https://github.com/ItsTheBravo/teddy-office.git
cd teddy-office
py -3.12 -m venv .venv
.\.venv\Scripts\Activate.ps1
npm install
npm run compile
npm run lint
node --test "out/test/**/*.test.js"     # 262 unit tests
python -m pip install openpyxl python-docx pypdf pymupdf
python -m unittest discover -s bridge -p "test_*.py"   # 117 bridge tests
```
If PowerShell blocks `Activate.ps1`, skip it and type `.venv\Scripts\python` in place of `python`.

**macOS**
```bash
git clone https://github.com/ItsTheBravo/teddy-office.git
cd teddy-office
python3.12 -m venv .venv
source .venv/bin/activate
npm install
npm run compile
npm run lint
node --test "out/test/**/*.test.js"     # 262 unit tests
python -m pip install openpyxl python-docx pypdf pymupdf
python -m unittest discover -s bridge -p "test_*.py"   # 117 bridge tests
```

If PowerShell blocks `npm`, type `npm.cmd` in place of `npm`. On macOS, the bridge tests that need Windows (the Outlook keeper's file lock and detached start, and the Windows start-up) are skipped. The `run-from-clone` workflow runs these steps on Windows and macOS whenever this section or the requirements change.

Press F5 in VS Code to launch the extension host. It needs Visual Studio Code 1.95 or later and a GitHub Copilot sign-in. The Outlook features need classic Outlook on Windows. The smoke test (`npm run smoke`) needs a sample workspace that is not included in this copy, so it is not runnable here.

## Guardrails

- Nothing is sent to another person without the owner's OK; drafts are saved, never sent.
- Data access is read-only and uses the owner's own existing sign-ins.
- No data, mail, sample workspace or credentials are included, and the extension stores its state in a `.teddy-office/` folder that is git-ignored.

## What this proves

- Designing a multi-agent system with roles, a review council, budgets and approvals, where anything that would reach another person waits for the owner's OK.
- A safe tool bridge: the agents act through a tested Python bridge for mail, files and data, with mail access opt-in.
- Tested front to back: 262 unit tests for the extension and 117 for the bridge, run in CI on Ubuntu and Windows.

Built with GitHub Copilot and Claude Code.
