# Setup

Start with a Procore **Developer Sandbox**, which comes with a sample project.
Move to your real company only after you have approved and rejected a few test proposals there.

You need:

- A Cloudflare account with a domain on it. The server gets its own address on that domain. The Workers Paid plan is recommended, because the Free plan allows only 10 ms of computing time per request.
- A Procore developer account. Procore [offers it free](https://developers.procore.com/documentation/building-apps-create-new).
- Node 22.19 or newer, and Claude with custom connectors.

Procore's documentation doesn't mention a charge for a Developer Sandbox, but it doesn't say in so many words that it is free.
Check that when you create one.

These steps were written from Procore's documentation and have not been carried out with a real account yet.

## 1. Choose the address

Pick an address on your domain, for example `procore.example.com`.

Then download the code, sign in to Cloudflare, and create the storage for Claude's sign-in:

```bash
git clone https://github.com/falconsg/procore-mcp.git && cd procore-mcp && npm install
```

```bash
npx wrangler login
```

```bash
npx wrangler kv namespace create OAUTH_KV
```

Now open `wrangler.jsonc`:

- Uncomment the `routes` line and put your address in it. The file switches off Cloudflare's shared test addresses, so this is the only way to reach the server.
- Paste the ID from the last command into `kv_namespaces`.

## 2. Create the Procore sandbox and app

1. In the [Procore Developer Portal](https://developers.procore.com/developers), choose **Sign Up** and create an account.
2. On the **Sandboxes** tab, choose **Create Developer Sandbox**. It is usually ready within five minutes. Note its **Sandbox Company ID**, and set the sandbox password from the email Procore sends you. [Procore's guide](https://developers.procore.com/documentation/manage-developer-sandboxes)
3. On **My Apps**, choose **Create a New App**. The people in your company will see its name.
4. Choose **Create Version**, then **Edit Components**. In the **Data Connector** group, select **User Level Authentication** only, and save the version. [Procore's guide](https://developers.procore.com/documentation/building-data-connection-apps)
5. On the **Credentials** tab, under **Developer Sandbox OAuth Credentials**, add both of these redirect addresses, then copy the Client ID and Client Secret. [Procore's guide](https://developers.procore.com/documentation/oauth-keys)
   - `https://procore.example.com/callback` (connecting Claude)
   - `https://procore.example.com/login/callback` (the approval page)

Leave **Service Account Authentication** off.
This server acts as the person who is signed in, so the app itself needs no permissions of its own.

## 3. Install the app in the sandbox

1. On the app's **App Details & Versions** tab, copy the **Sandbox Installation Key**.
2. Sign in to the sandbox with **Sandbox Login** on the **Sandboxes** tab.
3. Go to **Company Tools > Admin > App Management**, choose **Install App > Install Custom App**, and paste the key. [Procore's guide](https://developers.procore.com/documentation/install-version-sandbox)

## 4. Settings

In `wrangler.jsonc`:

| Setting | Value |
| --- | --- |
| `ALLOWED_EMAILS` | Emails of the people who may connect Claude, separated by commas. Use the email each one signs in to Procore with. |
| `APPROVER_EMAILS` | Emails of the people who may approve. Someone who does both goes on both lists. |
| `PROCORE_ENVIRONMENT` | `sandbox` |
| `PROCORE_COMPANY_ID` | The Sandbox Company ID |
| `PROCORE_PROJECT_IDS` | Leave empty for every project a person can see, or list project IDs separated by commas |
| `CREATING_ENABLED` | Leave it `false` for now. Step 6 turns it on. |

Deploy once, so there is a server to give the secrets to:

```bash
npx wrangler deploy
```

Make an encryption key and copy what it prints:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Then set the three secrets.
Each command asks for its value:

```bash
npx wrangler secret put PROCORE_CLIENT_ID
```

```bash
npx wrangler secret put PROCORE_CLIENT_SECRET
```

```bash
npx wrangler secret put TOKEN_ENCRYPTION_KEY
```

After you change `wrangler.jsonc` later, run `npx wrangler deploy` again.

## 5. Check each person's Procore permissions

The server can do only what the signed-in person can do, so check these in each project's **Permissions** tool:

| Person | Tool | Level | Why |
| --- | --- | --- | --- |
| Asks Claude | RFIs, Submittals, Daily Log | Read Only or higher | To read them. Private items also need the person to be on that item. |
| Approves RFIs | RFIs | Standard or Admin | [Standard can create draft RFIs](https://support.procore.com/products/online/user-guide/project-level/rfi/tutorials/create-an-rfi), which is all this server creates |
| Approves daily log notes | Daily Log | Standard or Admin | To add an entry. Entries from people set to "Collaborator Entry Only" wait for an Admin in Procore. |

Two points to check in your sandbox, because Procore's documentation is not explicit:

- Whether Read Only is enough to read everything the tools show.
- Procore's API reference says that only Admins can set the RFI Manager, unless the project's settings allow Standard users to. Every RFI needs one. If an approver with Standard gets "permissions do not allow this", change that project setting or use an approver with Admin.

## 6. Connect

1. Open `https://procore.example.com/approvals` and sign in as an approver.
2. In Claude, add a custom connector with the address `https://procore.example.com/mcp`, and sign in to Procore.
3. Ask Claude: "Which RFIs are open in the sandbox project?"
4. Ask Claude: "Propose a test RFI asking which paint color to use in the lobby."
5. Set `CREATING_ENABLED` to `true` in `wrangler.jsonc` and run `npx wrangler deploy`. Until then, nothing can be approved.
6. On the approval page, approve the test RFI, then open the link and look at the draft in Procore. Its Reference field has the proposal number.

## Done when

- [ ] A test RFI and a test daily log note show up in the sandbox exactly as approved.
- [ ] The RFI is a draft, and you know who got an email about it.
- [ ] A rejected proposal doesn't show up.
- [ ] Proposing the same RFI again shows the warning that it may already exist.
- [ ] A person who isn't on the lists is refused, both in Claude and on the approval page.
- [ ] A private RFI doesn't show up for someone who can't open it in Procore.

## Moving to your real company

1. **Get verified.** Procore [checks your organization once](https://developers.procore.com/documentation/verification-and-production-access), and needs a business email address. If you use Procore and are building this for your own company, apply as a Private Developer and say that the app is internal. If a consultant sets it up for you under contract, the consultant applies and also requests production access for the app.
2. **Promote the version.** On the app's **App Details & Versions** tab, choose **Promote to Production**. This can't be undone. [Procore's guide](https://developers.procore.com/documentation/building-apps-promote-manifest)
3. **Get the production credentials.** On the **Credentials** tab, add the same two redirect addresses to the production panel and choose **Generate Client Secret**. Procore shows it once.
4. **Install it.** Someone with Admin on the company's Directory tool goes to **App Management > Install App > Install Custom App** and pastes the Production Installation Key. [Procore's guide](https://support.procore.com/products/online/user-guide/company-level/admin/tutorials/install-a-custom-app)
5. **Change the settings.** Set `PROCORE_ENVIRONMENT` to `production` and `PROCORE_COMPANY_ID` to your company's ID, and start with one project in `PROCORE_PROJECT_IDS`. Set `PROCORE_CLIENT_ID` and `PROCORE_CLIENT_SECRET` to the production values, then deploy.
6. **Connect again.** Sandbox sign-ins don't carry over. Everyone signs in again on the approval page, and disconnects and reconnects the connector in Claude, which doesn't ask for this by itself. Sandbox proposals stay separate from real ones.
