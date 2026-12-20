import { randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import {
  ActionResultsSchema,
  formatDistance,
  isoWeekOf,
  parseAction,
  type Action,
} from '@michaelsmithxyz/training-model';

import { buildSheetImport, type SheetImport } from './sheet-import.ts';

const HELP = `Usage: node apps/import/src/cli.ts <folder> [--post [--replace] --api <url> [--token <token>]]

Parses every .csv year tab export in <folder> (one file per tab), merges them, and prints the cells to
review and the totals for each year. Nothing is sent unless --post is given.

Options:
  --post         Send the import to the API as one importSheet action. The log must have no sessions
                 or notes yet.
  --replace      With --post, first delete every session, note, logged action, and added workout
                 type in the log, then import.
  --api <url>    The API's base URL, such as https://training.example.com.
  --token <jwt>  A Cloudflare Access token for the API, sent as cf-access-token. Defaults to
                 $CF_ACCESS_TOKEN. Get one with: cloudflared access login <url>, then
                 cloudflared access token -app=<url>. Service tokens are refused (403).
  -h, --help     Show this help.
`;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      post: { type: 'boolean', default: false },
      replace: { type: 'boolean', default: false },
      api: { type: 'string' },
      token: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
  const [folder] = positionals;
  if (values.help || folder === undefined || positionals.length > 1) {
    (values.help ? process.stdout : process.stderr).write(HELP);
    return values.help ? 0 : 2;
  }
  if (values.post && values.api === undefined) {
    process.stderr.write('--post requires --api <url>\n');
    return 2;
  }
  if (values.replace && !values.post) {
    process.stderr.write('--replace requires --post\n');
    return 2;
  }

  const files = (await readdir(folder)).filter((file) => file.toLowerCase().endsWith('.csv')).toSorted();
  if (files.length === 0) {
    process.stderr.write(`No .csv files in ${folder}\n`);
    return 1;
  }
  const tabs = await Promise.all(
    files.map(async (file) => ({ file, csv: await readFile(join(folder, file), 'utf8') })),
  );
  const sheet = buildSheetImport(tabs);

  const action = {
    id: randomUUID(),
    name: 'importSheet',
    version: 1,
    createdAt: new Date().toISOString(),
    args: sheet.args,
  } satisfies Action;
  const body = JSON.stringify({ actions: [action] });
  const { args } = sheet;
  console.log(`Parsed ${files.length} tabs: ${files.join(', ')}`);
  console.log(
    `Import: ${args.sessions.length} sessions, ${args.notes.length} notes, ` +
      `${args.workoutTypes.length} new workout types (${args.workoutTypes.map((type) => type.name).join(', ') || 'none'}), ` +
      `${Math.ceil(Buffer.byteLength(body) / 1024)} KB`,
  );
  printReview(sheet);
  printYearTotals(sheet);

  const parsed = parseAction(action);
  if (!parsed.success) {
    console.error('\nThe import is not a valid importSheet action:');
    for (const issue of parsed.error.issues) {
      console.error(`  ${issue.path.join('.')}: ${issue.message}`);
    }
    return 1;
  }
  if (!values.post || values.api === undefined) {
    console.log('\nDry run: nothing was sent. Add --post --api <url> to import.');
    return 0;
  }
  const token = values.token ?? process.env['CF_ACCESS_TOKEN'];
  if (values.replace && !(await resetLog(new URL('/api/log', values.api), token))) {
    return 1;
  }
  return post(new URL('/api/actions', values.api), body, token);
}

async function resetLog(url: URL, token: string | undefined): Promise<boolean> {
  console.log(`\nClearing the log at ${url.href}`);
  const response = await fetch(url, {
    method: 'DELETE',
    headers: token === undefined ? {} : { 'cf-access-token': token },
  });
  if (!response.ok) {
    console.error(`The API responded ${response.status}: ${await response.text()}`);
    return false;
  }
  return true;
}

function printReview({ review }: SheetImport): void {
  console.log(`\nReview (${review.length})`);
  for (const [kind, items] of Map.groupBy(review, (item) => item.kind)) {
    console.log(`  ${kind} (${items.length})`);
    for (const item of items) {
      const where = item.cell === null ? item.file : `${item.file} ${item.cell}`;
      console.log(`    ${where}  ${JSON.stringify(item.text)}  ${item.message}`);
    }
  }
}

/** Prints, per ISO week year, the week and session counts and the planned miles beside the sheet's Σ rows. */
function printYearTotals({ weeks, args }: SheetImport): void {
  const sessionsByYear = Map.groupBy(args.sessions, (session) => yearOf(session.date));
  const rows = [...Map.groupBy(weeks, (week) => yearOf(week.monday))].map(([year, yearWeeks]) => [
    String(year),
    String(yearWeeks.length),
    String(sessionsByYear.get(year)?.length ?? 0),
    formatDistance(yearWeeks.reduce((sum, week) => sum + week.plannedMiles, 0)),
    formatDistance(yearWeeks.reduce((sum, week) => sum + (week.totalMiles ?? 0), 0)),
  ]);
  const table = [['Year', 'Weeks', 'Sessions', 'Planned', 'Σ'], ...rows];
  const widths = table[0]?.map((_, column) => Math.max(...table.map((row) => row[column]?.length ?? 0))) ?? [];
  console.log('\nTotals by year');
  for (const row of table) {
    console.log(`  ${row.map((text, column) => text.padStart(widths[column] ?? 0)).join('  ')}`);
  }
}

function yearOf(date: string): number {
  return isoWeekOf(new Date(`${date}T00:00:00Z`)).year;
}

async function post(url: URL, body: string, token: string | undefined): Promise<number> {
  console.log(`\nPosting to ${url.href}`);
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token !== undefined && { 'cf-access-token': token }) },
    body,
  });
  const text = await response.text();
  if (!response.ok) {
    console.error(`The API responded ${response.status}: ${text}`);
    return 1;
  }
  const [result] = ActionResultsSchema.parse(JSON.parse(text)).results;
  if (result?.status !== 'applied') {
    const reason = result?.status === 'rejected' ? result.reason : JSON.stringify(result);
    console.error(`The import was not applied: ${reason}`);
    return 1;
  }
  console.log(`Imported as action ${result.seq}`);
  return 0;
}

process.exitCode = await main();
