# Procore MCP

This Procore MCP server lets Claude read a contractor's Procore projects and propose new records, and a person approves each one on a web page before it is created in Procore.

Ask "what is overdue this week?" and Claude answers from your RFIs and submittals, with a link to each one.
Ask it to write up an RFI or a daily log note, and it prepares a proposal for you to check.

Made by Falcon Software Group ([falconsg.com](https://falconsg.com)).
Not affiliated with Procore Technologies.
All names and records in this repository are made up.

## Check Procore's own option first

Procore is building its own connection to Claude, called **Procore AI MCP**.
[Procore's description](https://developers.procore.com/documentation/developer-mcp) says it answers questions about your projects with your own permissions, is part of Procore AI, and is in pilot for eligible customers.
Procore has also [announced](https://www.procore.com/blog/groundbreak-2026-putting-the-future-of-construction-to-work) that companies will be able to connect Claude to Procore AI.
As of 17 December 2026 we found no date, price or public sign-up for it, and no Procore entry in Claude's connector directory.

**If you can get it, use it.**
Ask your Procore contact.
It is run by Procore, and it needs no setup like the one below.

Procore also has a *Developer MCP* that anyone can use today, but it only covers Procore's developer documentation, not your projects.

This project makes sense when:

- You can't get the pilot, or you don't use Procore AI.
- You want Claude to prepare RFIs and daily log notes, with a person approving every one.
- You want it limited to certain projects, or want to run and change it yourself.

## Try it in one minute

You don't need a Procore account, keys or a cloud account.
The demo runs the real server code on your computer against a simulated Procore, with a made-up contractor and two projects.
It needs Git and Node 22.13 or newer.

```bash
git clone https://github.com/falconsg/procore-mcp.git
cd procore-mcp
npm install
npm run demo        # a walkthrough in the terminal
npm run demo:web    # the approval page, at http://localhost:8788/approvals
```

![The approval page with a daily log note and a draft RFI waiting, and a warning that the RFI may already exist](docs/approvals.png)

## What Claude can do

| Tool | What it does |
| --- | --- |
| `list_projects` | Projects you can see |
| `list_rfis`, `get_rfi` | RFIs by status, only overdue ones, or one with its replies |
| `list_submittals`, `get_submittal` | Submittals by status and due date, or one with its approvers |
| `get_daily_log` | One day on one project: weather, workers, notes, delays, deliveries and more |
| `list_rfi_managers` | People who can be RFI Manager on a project |
| `propose_rfi` | Puts a draft RFI in front of a person |
| `propose_daily_log_note` | Puts a daily log note in front of a person |
| `get_proposals` | Shows what happened to your proposals |

Long lists come in pages with a total, and each RFI, submittal and daily log comes with a link to open it in Procore.

There is **no tool to approve, create, edit, answer, close or delete** anything.
Claude can misread a request, or be misled by text that someone put in an RFI.
The worst it can do here is write a proposal that a person rejects.

It can't create submittals.
Which fields a submittal needs, and who may fill them in, depends on how each company has set up Procore, so there is no simple and safe way to do it for everyone.

## What happens to a proposal

```mermaid
flowchart LR
  A[Claude proposes] --> B[Person reviews]
  B -->|rejects| C[Nothing created]
  B -->|approves| D[Check again, then create]
  D --> E[Read back and compare]
  E -->|matches| F[Created]
  E -->|unclear| G[Everything stops until a person checks]
```

1. Claude proposes a record. The server looks up the project and people in Procore, and refuses ones that don't exist.
2. The proposal waits on the approval page. It shows the exact text, and warns if a similar record is already in Procore.
3. An approver approves or rejects it.
4. The server checks again that nothing has changed, creates the record once, then reads it back and compares it with what was approved.

**An RFI is always saved as a draft.**
It has no number until a person opens it in Procore, checks it and sends it.
Depending on your project's email settings, Procore may still email the RFI Manager when the draft is created.

**A daily log note is added to the day's log straight away.**
If Procore marks it as pending, someone with Admin on the Daily Log tool also approves it in Procore.

Every record carries its proposal number, such as `PCP-0F3E469161`, so you can always find it.
An RFI has it in the Reference field, and a note has it at the end of its text.

### How it avoids creating something twice

- **Claude repeats itself.** The same proposal again returns the one that is already waiting.
- **Someone double-clicks.** Only one approval can claim a proposal.
- **It is already in Procore.** The server looks for an RFI with the same subject, or the same note on the same day, when it is proposed and again when it is approved.
- **The connection drops.** Procore has no documented way to mark a repeated request as the same one, so the server never sends a create twice by itself. It stops creating anything until a person has looked in Procore and said whether the record is there.

## Whose permissions it uses

Everyone signs in with their own Procore account, and the server acts as that person.

- Claude sees only what the person asking can see in Procore. A private RFI stays private.
- A record is created as the approver, so Procore checks that person's permissions and shows their name as the creator.

Procore also offers service accounts, which are one shared login for a whole company.
We didn't use one, because everyone who asks Claude would then see everything that account can see.

## Security

- One list says who may connect Claude, and another says who may approve. Both are checked on every request.
- The server works with one Procore company, set in its configuration. You can also limit it to certain projects.
- Claude connects through OAuth 2.1 with PKCE, after a page that asks you to confirm.
- Procore sign-ins are encrypted (AES-256-GCM) before they are stored, and Claude never receives them. Anyone can remove their own on the approval page.
- Creating records is off until you turn it on (`CREATING_ENABLED`).
- The approval page runs no scripts, can't be shown inside another site, and checks that every click came from the page itself.
- The server records who proposed, approved and rejected what. Its log has the name of each tool used, never what was typed or read.

**Things to know:**

- If you let an AI assistant control a browser where an approver is signed in, it could click the button itself. Approve from a browser your assistant doesn't control.
- Approvers see every proposal, including ones for projects they can't open in Procore, with the names of similar records the proposer could see. Choose them with that in mind.

## Limits

**This has only run against the simulated Procore in this repository.**
It has not been tested with a real Procore account, or with Procore's sandbox.
The simulation follows Procore's published API documentation, but the real service may differ.
Follow [SETUP.md](SETUP.md) with a sandbox before you use it for real work.

What was tested:

- Automated tests of every tool, the proposal steps, sign-in and the approval page, including lost connections, double clicks, expired sign-ins and Procore's request limits.
- One full run of the built server in Cloudflare's own runtime on a computer: connect Claude, read, propose, approve, read back.

What we could not confirm in Procore's documentation:

- Whether the proposer can open a draft RFI that the approver created.
- Whether RFI questions keep their line breaks, and whether Procore's RFI search finds drafts. If it doesn't, the warning about similar RFIs misses them.
- The exact names Procore uses for each kind of daily log entry. Kinds the server doesn't recognize are still counted and named in the answer.
- Who may see daily log entries that are still pending in Procore. The documentation suggests only Admins can. If so, the warning about a note that already exists misses pending ones for everyone else.
- Whether a note can be added to a day that is marked complete. The server refuses, to be safe.
- How long a Procore sign-in lasts when nobody uses it. When it ends, the person signs in again.

Other limits:

- `get_daily_log` shows only entries that are approved in Procore, not pending ones.
- Files and photos are listed by name but not opened. Custom fields are not shown.
- Procore can't filter submittals by due date, so the server checks up to 1,000 per question and says so when there are more.
- There is no tool that searches all projects at once. Claude asks about each project in turn.

## How it's built

TypeScript on Cloudflare Workers.
A Durable Object with SQLite holds the encrypted sign-ins, proposals and activity log.

| Path | Purpose |
| --- | --- |
| `src/mcp/server.ts` | The tools Claude sees |
| `src/proposals/` | What can be proposed, and the steps from proposal to record |
| `src/procore/api.ts` | Requests, paging, request limits and errors |
| `src/procore/client.ts` | What is read and created |
| `src/procore/connection.ts` | Each person's Procore sign-in |
| `src/vault/store.ts` | Storage, with the steps that must happen at once |
| `src/auth/`, `src/web/` | Connecting Claude, signing in, and the approval page |
| `demo/` | The simulated Procore, the walkthrough and the local page |

```bash
npm run check   # types, tests, and one full run in Cloudflare's runtime
```

Procore pages this is based on:

- Sign-in: [choosing a grant type](https://developers.procore.com/documentation/oauth-choose-grant-type), [authorization code](https://developers.procore.com/documentation/oauth-auth-grant-flow), [endpoints](https://developers.procore.com/documentation/oauth-endpoints)
- Requests: [environments](https://developers.procore.com/documentation/development-environments), [company header](https://developers.procore.com/documentation/tutorial-mpz), [paging](https://developers.procore.com/documentation/pagination), [filters](https://developers.procore.com/documentation/filtering-on-list-actions), [request limits](https://developers.procore.com/documentation/rate-limiting), [handling them](https://developers.procore.com/documentation/rate-limit-handling), [errors](https://developers.procore.com/documentation/error-reference)
- Records: [RFIs](https://developers.procore.com/reference/rest/rfis?version=latest), [submittals](https://developers.procore.com/reference/rest/submittals?version=latest), [projects](https://developers.procore.com/reference/rest/projects?version=latest), [daily log notes](https://developers.procore.com/reference/rest/notes-logs?version=latest), [daily log guide](https://developers.procore.com/documentation/daily-logs), [web links](https://developers.procore.com/documentation/side-panel-view-keys)

## Use it with your Procore

[SETUP.md](SETUP.md) has the steps, starting with a Procore developer sandbox.

Licensed under [Apache 2.0](LICENSE).
