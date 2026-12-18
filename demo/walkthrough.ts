/** `npm run demo`: what Claude can answer, what it can propose, and what happens when things go wrong. */
import { demoEnvironment } from './environment';
import { CLINIC, DEMO_COMPANY, demoDay, PEOPLE } from './fake-procore';
import { connectClient } from './mcp-client';

const heading = (text: string) => console.log(`\n${text}\n${'-'.repeat(text.length)}`);
const say = (text: string) => console.log(`  ${text}`);

export async function run(): Promise<void> {
  const demo = await demoEnvironment();
  const { client, call } = await connectClient(demo);
  const { morgan } = demo;
  const { proposals } = demo.services;
  const created = () => demo.procore.creates.length;

  console.log(`Company: ${DEMO_COMPANY.name}. Everything here is made up and runs on this computer.`);
  console.log(`${PEOPLE.jordan.name} asks Claude. ${PEOPLE.morgan.name} approves.`);

  heading('1. What Claude can use');
  for (const tool of (await client.listTools()).tools) say(tool.name);
  say('There is no tool to approve, create, edit, close or delete.');

  heading('2. "What is overdue this week?"');
  for (const project of (await call('list_projects')).data.projects) {
    say(project.name);
    const rfis = (await call('list_rfis', { project_id: project.id, overdue: true })).data;
    const submittals = (await call('list_submittals', { project_id: project.id, overdue: true })).data;
    for (const r of rfis.rfis) say(`  RFI ${r.number}: ${r.subject}. ${r.days_overdue} days overdue, waiting on ${r.waiting_on}`);
    for (const s of submittals.submittals) say(`  Submittal ${s.number}: ${s.title}. ${s.days_overdue} days overdue, waiting on ${s.waiting_on}`);
    if (!rfis.total && !submittals.total) say('  Nothing overdue');
  }

  heading('3. "Has anyone answered the panel question?"');
  const rfi = (await call('get_rfi', { project_id: CLINIC, rfi_id: 9001 })).data;
  say(`Question, ${rfi.questions[0].by}: ${rfi.questions[0].text}`);
  for (const a of rfi.questions[0].answers) say(`Reply, ${a.by}: ${a.text}`);
  say(`Open it: ${rfi.link}`);

  heading('4. Claude proposes an RFI');
  const manager = (await call('list_rfi_managers', { project_id: CLINIC, search: 'Morgan' })).data.people[0];
  const draft = {
    project_id: CLINIC,
    subject: 'Temporary power while panel LP-2 is on hold',
    question: 'RFI 12 puts the panel LP-2 rough-in on hold. May we feed level 2 from LP-1 until the new location is confirmed?',
    rfi_manager_id: manager.id,
    drawing_number: 'E-201',
  };
  const first = (await call('propose_rfi', draft)).data;
  const id = first.proposal.id as string;
  say(`${id}: "${first.proposal.title}", RFI Manager ${first.proposal['RFI Manager']}`);
  say(first.message);
  const repeat = (await call('propose_rfi', draft)).data;
  say(`Claude repeats itself: ${repeat.message}`);
  say(`Records created in Procore: ${created()}`);

  heading('5. A person approves, and clicks twice');
  const clicks = await Promise.all([proposals.approve(id, morgan, []), proposals.approve(id, morgan, [])]);
  for (const click of clicks) say(click.message);
  say(`Records created in Procore: ${created()}`);

  heading('6. Claude reads it back');
  const mine = (await call('get_proposals')).data.proposals[0];
  const saved = (await call('get_rfi', { project_id: CLINIC, rfi_id: mine.procore_id })).data;
  say(`Proposal ${mine.id}: ${mine.status}`);
  say(`In Procore: "${saved.subject}", status ${saved.status}, created by ${saved.created_by}, reference ${saved.reference}`);
  say(`Open it: ${saved.link}`);

  heading('7. The connection drops while creating');
  const note = (comment: string) => call('propose_daily_log_note', { project_id: CLINIC, date: demoDay(0), comment });
  const lost = (await note('Level 2 rough-in stopped at grid B, waiting for RFI 12.')).data.proposal.id;
  const next = (await note('Electrical crew moved to level 1.')).data.proposal.id;
  demo.procore.nextCreate = 'saved_but_no_answer';
  say((await proposals.approve(lost, morgan, [])).message);
  say(`Next approval: ${(await proposals.approve(next, morgan, [])).message}`);
  await proposals.resolve(lost, true, morgan);
  say('The person finds the note in Procore and confirms it.');
  say(`Next approval again: ${(await proposals.approve(next, morgan, [])).message}`);

  heading('8. Result');
  say(`Claude proposed 3 records. ${PEOPLE.morgan.name} approved each one, and Procore has ${created()} new records.`);
  console.log('\nTo click through the approval page yourself: npm run demo:web');
  await client.close();
}
