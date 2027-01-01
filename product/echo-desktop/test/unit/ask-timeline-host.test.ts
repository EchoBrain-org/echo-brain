import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, fsyncSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { constants } from 'node:buffer';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** A disk that, while `short` is on, takes at most half of what each write gives it, as a write may. */
const { disk } = vi.hoisted(() => ({ disk: { short: false } }));
vi.mock('node:fs', async original => {
  const fs = await original<typeof import('node:fs')>();
  const writeSync = (descriptor: number, data: string | NodeJS.ArrayBufferView, offset?: number, length?: number) => {
    const bytes = typeof data === 'string' ? Buffer.from(data) : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
    const from = typeof data === 'string' ? 0 : offset ?? 0;
    const asked = typeof data === 'string' ? bytes.length : length ?? bytes.length - from;
    return fs.writeSync(descriptor, bytes, from, disk.short ? Math.ceil(asked / 2) : asked);
  };
  return { ...fs, writeSync: vi.fn(writeSync), fsyncSync: vi.fn(fs.fsyncSync), renameSync: vi.fn(fs.renameSync) };
});
import type { AppStatus, AskPrevious, Expect, HostMethodName, HostReply, Result, TimelineTurn } from '../../src/shared/protocol.js';
import { ASK_RUN_SILENCE_MS, HOST_TIMEOUT_MS } from '../../src/shared/protocol.js';
import { PERSON_ASK_PROGRESS_HEARTBEAT_MS_V1 } from '@echo-brain/organization-api';
import { askArgv, askCheckArgv, askCheckRequest, askContext, askPrevious, askThreads } from '../../src/host/ask.js';
import { askText } from '../../src/shared/query.js';
import {
  deleteOtherTimelines, deleteTimeline, keptTimelinePath, MAX_TIMELINE_FILE_BYTES, pruneTurns, putTimeline, readTimeline, TIMELINE_FILE_FRAME_BYTES,
  timelineEntry, timelinePath, timelineTurn,
} from '../../src/host/timeline.js';
import { answerView } from '../../src/host/views.js';
import { blocksAnswer } from '../fixtures/authority.js';
import { askLine } from './ask-line.js';

const ARI: Expect = { authority: 'https://authority.example', membership_id: 'mem_11111111-1111-4111-8111-111111111111' };
const MINA: Expect = { authority: 'https://authority.example', membership_id: 'mem_22222222-2222-4222-8222-222222222222' };
const NOW = Date.parse('2026-10-25T12:00:00.000Z');
const DAY = 24 * 60 * 60_000;
const sha = (digit: string) => `sha256:${digit.repeat(64)}` as const;
const ticketCitation = { kind: 'ticket', tool_id: 'jira', external_scope_id: 'cloud-1', ticket_id: '20482', permalink: 'https://example.atlassian.net/browse/THERM-482',
  text_sha256: sha('a') } as const;
const cited = { citation: ticketCitation, kind: 'ticket', label: 'THERM-482 · Sensor drift', visibility: 'only_me' } as const;

function turn(daysAgo = 0, extra: Partial<TimelineTurn> = {}): TimelineTurn {
  const id = randomUUID();
  return {
    id, asked_at: new Date(NOW - daysAgo * DAY).toISOString(), text: 'what is open?', question: 'What is open on THERM?', scope: { kind: 'global' },
    authored: true, typed: 'what is open?', follows: null, thread: id, carried: [],
    answer: {
      scope: { kind: 'global' }, outcome: 'answered',
      sources: [{ kind: 'ticket', tool_id: 'jira', label: 'THERM-482 · Sensor drift', permalink: ticketCitation.permalink, private: true, cited }],
      parts: [{ question: 'What is open on THERM?', status: 'answered', statements: [{ text: 'THERM-482 is open.', citation_indexes: [0], private: true }],
        blocks: [{ kind: 'text', statements: [0] }] }],
    },
    ...extra,
  };
}

let person: string;
beforeEach(() => { person = mkdtempSync(join(tmpdir(), 'echo-person-')); chmodSync(person, 0o700); });
afterEach(() => { rmSync(person, { recursive: true, force: true }); });

const folder = () => join(person, 'ask-timeline-v1');
const mode = (path: string) => statSync(path).mode & 0o777;
const named = (path: string) => path.split('/').at(-1)!;

describe('the timeline file (C5)', () => {
  it('keeps the same private note request across restarts and accepts only words typed on this turn', () => {
    const text = 'Update inventory with 92 rollers.';
    const saved = turn(0, { text, typed: text, answer: {
      scope: { kind: 'global' }, outcome: 'answered', sources: [], parts: [], document_update: { text, request_id: randomUUID() },
    } });
    putTimeline(person, ARI, saved);
    expect(readTimeline(person, ARI)).toEqual([saved]);
    expect(timelineTurn({ ...saved, typed: 'Who updated inventory?' })).toBeNull();
    expect(timelineTurn({ ...saved, authored: false })).toBeNull();
    expect(timelineTurn({ ...saved, again_of: randomUUID() })).toBeNull();
  });

  it('is one owner-only file per account, by the hash of who it is, in an owner-only folder beside the session', () => {
    const first = turn();
    putTimeline(person, ARI, first);
    const path = timelinePath(person, ARI);
    expect(path).toBe(join(folder(), `${createHash('sha256').update(`${ARI.authority} ${ARI.membership_id}`).digest('hex')}.json`));
    expect(mode(folder())).toBe(0o700);
    expect(mode(path)).toBe(0o600);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ schema_version: 2, kind: 'echo-desktop-ask-timeline-v2', turns: [first] });
    expect(readdirSync(folder())).toEqual([path.split('/').at(-1)]);
    expect(readTimeline(person, MINA)).toEqual([]);
    expect(readTimeline(person, ARI)).toEqual([first]);
  });

  it('binds a recall response to the messages this request actually sent and saves only local references', () => {
    const prior = turn(1, { clarification: ['One.', 'Two.\nAnd three.'] });
    const result = (recalled: number[]) => askLine({ schema_version: 8, kind: 'echo-clean-person-answer-v8', scope: prior.scope,
      question: 'What did I ask?', outcome: recalled.length ? 'answered' : 'not_found', parts: [], citations: [], recalled });
    const view = (indexes: number[], messages?: string[]) => answerView(result(indexes), prior.scope, undefined,
      { purpose: 'follow_up', question: prior.text, asked_at: prior.asked_at, statements: [], citations: [], ...(messages === undefined ? {} : { messages }) });
    expect(view([], []).recalled).toEqual([]);
    expect(view([0], ['My question']).recalled).toEqual([0]);
    expect(() => view([], undefined)).toThrow();
    expect(() => view([1], ['My question'])).toThrow();
    const stored = turn(0, { recalled: [{ turn: prior.id, clarification: 2 }] });
    putTimeline(person, ARI, prior);
    putTimeline(person, ARI, stored);
    expect(readTimeline(person, ARI)).toEqual([prior, stored]);
    for (const clarification of ['One.', [], [' '], ['One.', 7], null]) expect(timelineTurn({ ...prior, clarification })).toBeNull();
    for (const ref of [{ turn: 'missing id' }, { turn: prior.id, text: 'generated text' }, { turn: prior.id, clarification: false }]) {
      expect(timelineTurn({ ...stored, recalled: [ref] })).toBeNull();
    }
  });

  it('keeps a quote-only reply, a miss, a mixed reply and an answer on a selected subject as the page wrote them, through other writes', () => {
    const mixed = turn(1, { recalled: [{ turn: randomUUID() }] });
    const quote = turn(0, { recalled: mixed.recalled, answer: { scope: mixed.scope, outcome: 'answered', sources: [], parts: [] } });
    const miss = turn(0, { recalled: [], answer: { ...quote.answer, outcome: 'not_found' } });
    const selected = turn(1, { subject_citations: [ticketCitation], unreadable: [1] });
    const entries = [quote, miss, mixed, selected];
    for (const entry of entries) putTimeline(person, ARI, entry);
    expect(readTimeline(person, ARI)).toEqual(entries);
    const later = turn();
    putTimeline(person, ARI, later);
    expect(readTimeline(person, ARI)).toEqual([...entries, later]);
  });

  it('persists the selected source revision’s coordinates without its optional display label', () => {
    const coordinates = { kind: 'source_revision' as const, source_id: `source:${'3'.repeat(64)}` as const, revision_id: 'r1', source_sha256: sha('4'),
      representation_sha256: sha('5'), anchor_sha256: sha('6') };
    putTimeline(person, ARI, { ...turn(), subject_citations: [{ ...coordinates, label: 'Restricted personnel review' }] });
    const file = readFileSync(timelinePath(person, ARI), 'utf8');
    expect(file).not.toContain('Restricted personnel review');
    expect(readTimeline(person, ARI)[0]).toMatchObject({ subject_citations: [coordinates] });
  });

  it('keeps where each cited source is filed as the answer said it (ADR-0058)', () => {
    const scope = { kind: 'global' } as const;
    const filedIn = ['prj_11111111-1111-4111-8111-111111111111', 'prj_22222222-2222-4222-8222-222222222222'];
    const recordCitation = { kind: 'approved_record', atom_id: sha('7'), record_sha256: sha('8'), policy_id: 'project-members-readable-person-v1' };
    const { receipt: _receipt, ...answer } = answerView(askLine({ schema_version: 8, kind: 'echo-clean-person-answer-v8', scope, outcome: 'answered',
      citations: [{ citation: recordCitation, kind: 'decision', label: 'Weekly sync', visibility: 'projects', ref: `meeting:${sha('8')}`, projects: filedIn }],
      parts: [{ question: 'What did we decide?', status: 'answered', statements: [{ text: 'Ship on Tuesday.', citation_indexes: [0], private: false }], blocks: [{ kind: 'answer', statements: [0] }] }] }), scope);
    expect(answer.sources[0]!.cited).toMatchObject({ projects: filedIn });
    const filed = turn(1, { answer });
    putTimeline(person, ARI, filed);
    expect(readTimeline(person, ARI)).toEqual([filed]);
  });

  it('reopens unfinished questions and fills the original row even when another question finished first', () => {
    const first = turn(3), last = turn(1);
    const pending = { id: first.id, asked_at: first.asked_at, text: first.text, scope: first.scope, follows: null, authored: true };
    putTimeline(person, ARI, pending);
    putTimeline(person, ARI, last);
    for (const bad of [{ authored: undefined }, { clarification: 'One.' }, { action: 'again' }, { action: 'other', follows: last.id }, { follows: 'turn-0' }, { follows: undefined },
      { fixed: false }, { candidate: false }, { needs_clarification: false }, { thread: first.thread }, { question: first.question }]) expect(timelineEntry({ ...pending, ...bad })).toBeNull();
    putTimeline(person, ARI, { ...pending, needs_clarification: true });
    expect(readTimeline(person, ARI)).toEqual([{ ...pending, needs_clarification: true }, last]);
    expect(readTimeline(person, MINA)).toEqual([]);
    const finished = { ...first, thread: last.id, clarification: ['The March one.'] };
    putTimeline(person, ARI, finished);
    expect(readTimeline(person, ARI)).toEqual([finished, last]);
    putTimeline(person, ARI, pending);
    expect(readTimeline(person, ARI)).toEqual([finished, last]);
    const again = { ...pending, id: randomUUID(), follows: last.id, authored: false, action: 'again' as const };
    putTimeline(person, ARI, again);
    expect(readTimeline(person, ARI)).toEqual([finished, last, again]);
  });

  it('keeps a new turn at the end and one already kept in its place, writing the file whole and leaving no temporary file', () => {
    const [first, second] = [turn(2), turn(1)];
    putTimeline(person, ARI, first);
    putTimeline(person, ARI, second);
    const marked = { ...first, unreadable: [0] };
    putTimeline(person, ARI, marked);
    expect(readTimeline(person, ARI)).toEqual([marked, second]);
    expect(readdirSync(folder()).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });

  it('updates source visibility in place only for a turn already in the file', () => {
    const [first, second] = [turn(2), turn(1)];
    const marked = { ...first, unreadable: [0] };
    putTimeline(person, ARI, marked, true);
    expect(existsSync(timelinePath(person, ARI))).toBe(false);
    putTimeline(person, ARI, first);
    vi.mocked(renameSync).mockClear();
    putTimeline(person, ARI, { ...second, unreadable: [0] }, true);
    expect(renameSync).not.toHaveBeenCalled();
    expect(readTimeline(person, ARI)).toEqual([first]);
    putTimeline(person, ARI, second);
    putTimeline(person, ARI, marked, true);
    expect(readTimeline(person, ARI)).toEqual([marked, second]);
  });

  it('leaves invalid or unreadable history untouched on a source visibility update', () => {
    const first = turn(1);
    const marked = { ...first, unreadable: [0] };
    putTimeline(person, ARI, first);
    const path = timelinePath(person, ARI);
    for (const text of ['not json', '[]', JSON.stringify({ schema_version: 3, kind: 'echo-desktop-ask-timeline-v2', turns: [] })]) {
      writeFileSync(path, text, { mode: 0o600 });
      expect(() => putTimeline(person, ARI, marked, true)).toThrow();
      expect(readFileSync(path, 'utf8')).toBe(text);
      expect(readdirSync(folder())).toEqual([named(path)]);
    }
    putTimeline(person, ARI, first);
    chmodSync(path, 0o000);
    try {
      expect(() => putTimeline(person, ARI, marked, true)).toThrow();
      expect(readTimeline(person, ARI)).toEqual([]);
    } finally {
      chmodSync(path, 0o600);
    }
    expect(readTimeline(person, ARI)).toEqual([first]);
  });

  it('leaves out a saved label that is not in form and shows its turn: a label that fails is dropped, never the answer it came with (R2)', () => {
    mkdirSync(folder(), { mode: 0o700 });
    const [first, second, third] = [turn(3), turn(2), turn(1)];
    writeFileSync(timelinePath(person, ARI), JSON.stringify({ schema_version: 2, kind: 'echo-desktop-ask-timeline-v2',
      turns: [{ ...first, label: 'pilot\nstart' }, { ...second, label: 7 }, { ...third, label: 'pilot: start' }] }), { mode: 0o600 });
    expect(readTimeline(person, ARI)).toEqual([first, second, { ...third, label: 'pilot: start' }]);
  });

  it('keeps, on a put, the thread the file has a turn in: no write moves a turn between threads (R12)', () => {
    const [named, other] = [turn(2), turn(1)];
    putTimeline(person, ARI, named);
    putTimeline(person, ARI, other);
    putTimeline(person, ARI, { ...named, thread: other.id, unreadable: [0] });
    expect(readTimeline(person, ARI)).toEqual([{ ...named, unreadable: [0] }, other]);
  });

  it('fails a put whose folder cannot be synced, and one that cannot take its name leaves the file as it was', () => {
    const [first, second] = [turn(2), turn(1)];
    putTimeline(person, ARI, first);
    const real = vi.mocked(fsyncSync).getMockImplementation()!;
    vi.mocked(fsyncSync).mockImplementationOnce(real).mockImplementationOnce(() => { throw new Error('EIO'); });
    expect(() => putTimeline(person, ARI, second)).toThrow('EIO');
    vi.mocked(renameSync).mockImplementationOnce(() => { throw new Error('EIO'); });
    expect(() => putTimeline(person, ARI, turn())).toThrow('EIO');
    expect(readTimeline(person, ARI)).toHaveLength(2);
  });

  it('writes every byte however little a write takes, and has the file and its new name on disk before a put returns', () => {
    const [first, second] = [turn(2), turn(1)];
    putTimeline(person, ARI, first);
    vi.mocked(fsyncSync).mockClear();
    vi.mocked(renameSync).mockClear();
    disk.short = true;
    try {
      putTimeline(person, ARI, second);
    } finally {
      disk.short = false;
    }
    expect(readTimeline(person, ARI)).toEqual([first, second]);
    const renamed = vi.mocked(renameSync).mock.invocationCallOrder;
    const synced = vi.mocked(fsyncSync).mock.invocationCallOrder;
    expect(renamed).toHaveLength(1);
    expect(synced.filter(order => order < renamed[0]!)).toHaveLength(1);
    expect(synced.filter(order => order > renamed[0]!)).toHaveLength(1);
  });

  it('keeps every turn, however old and however many, while the file holds them', () => {
    const old = turn(400);
    putTimeline(person, ARI, old);
    const recent = turn(89);
    putTimeline(person, ARI, recent);
    expect(readTimeline(person, ARI)).toEqual([old, recent]);
    const many = Array.from({ length: 205 }, (_, at) => turn(0, { asked_at: new Date(NOW - (205 - at) * 60_000).toISOString() }));
    expect(pruneTurns(many)).toEqual(many);
    for (const each of many) putTimeline(person, ARI, each);
    const kept = readTimeline(person, ARI);
    expect(kept).toHaveLength(207);
    expect(kept.at(-1)).toEqual(many.at(-1));
  });

  it('lets the oldest turns go only when the file would pass what it can hold, never the newest', () => {
    const many = Array.from({ length: 10 }, (_, at) => turn(10 - at));
    const one = Buffer.byteLength(JSON.stringify(many[0]));
    const room = TIMELINE_FILE_FRAME_BYTES + 4 * (one + 1);
    expect(pruneTurns(many, room)).toEqual(many.slice(6));
    expect(pruneTurns(many, 1)).toEqual(many.slice(9));
    expect(MAX_TIMELINE_FILE_BYTES).toBe(constants.MAX_STRING_LENGTH);
  });

  it('reads a file that is not a timeline file as empty, and the next put starts a new one', () => {
    mkdirSync(folder(), { mode: 0o700 });
    const path = timelinePath(person, ARI);
    const file = (schema_version: number, version: string) => JSON.stringify({ schema_version, kind: `echo-desktop-ask-timeline-${version}`, turns: [turn()] });
    for (const text of ['not json', '[]', file(1, 'v1'), file(2, 'v1'), file(3, 'v2')]) {
      writeFileSync(path, text, { mode: 0o600 });
      expect(readTimeline(person, ARI)).toEqual([]);
    }
    const fresh = turn();
    putTimeline(person, ARI, fresh);
    expect(readTimeline(person, ARI)).toEqual([fresh]);
  });

  it.each<[string, (whole: Buffer) => Buffer]>([
    ['cut off halfway', whole => Buffer.from(whole.subarray(0, whole.length >> 1))],
    ['with one extra top-level key', whole => Buffer.from(JSON.stringify({ ...JSON.parse(whole.toString('utf8')), note: 'mine' }))],
    ['of schema_version 3, as a newer desktop may write', whole => Buffer.from(JSON.stringify({ ...JSON.parse(whole.toString('utf8')), schema_version: 3 }))],
    ['left empty', () => Buffer.alloc(0)],
  ])('keeps a file %s beside the new one, owner-only, before a put writes: a question never erases a history it could not read', (_damage, damage) => {
    for (const each of [turn(3), turn(2), turn(1)]) putTimeline(person, ARI, each);
    const path = timelinePath(person, ARI);
    const damaged = damage(readFileSync(path));
    // As a hand edit may leave it: open to others' reading.
    writeFileSync(path, damaged);
    chmodSync(path, 0o644);
    expect(readTimeline(person, ARI)).toEqual([]);
    const fresh = turn();
    putTimeline(person, ARI, fresh);
    const kept = keptTimelinePath(person, ARI);
    expect(kept).toBe(join(folder(), `${createHash('sha256').update(`${ARI.authority} ${ARI.membership_id}`).digest('hex')}.unread.json`));
    expect(readFileSync(kept).equals(damaged)).toBe(true);
    expect(mode(kept)).toBe(0o600);
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ schema_version: 2, kind: 'echo-desktop-ask-timeline-v2', turns: [fresh] });
    expect(mode(path)).toBe(0o600);
    expect(readdirSync(folder()).sort()).toEqual([named(path), named(kept)].sort());
    expect(readTimeline(person, ARI)).toEqual([fresh]);
  });

  it('keeps nothing when there was no file, or one it could read', () => {
    putTimeline(person, ARI, turn(1));
    putTimeline(person, ARI, turn());
    expect(readdirSync(folder())).toEqual([named(timelinePath(person, ARI))]);
  });

  it('keeps only the newest file it could not read for an account: a later one takes the earlier one\'s place', () => {
    mkdirSync(folder(), { mode: 0o700 });
    const [path, kept] = [timelinePath(person, ARI), keptTimelinePath(person, ARI)];
    writeFileSync(path, 'the first damage', { mode: 0o600 });
    putTimeline(person, ARI, turn(1));
    expect(readFileSync(kept, 'utf8')).toBe('the first damage');
    writeFileSync(path, 'the second damage');
    const fresh = turn();
    putTimeline(person, ARI, fresh);
    expect(readFileSync(kept, 'utf8')).toBe('the second damage');
    expect(readdirSync(folder()).sort()).toEqual([named(path), named(kept)].sort());
    expect(readTimeline(person, ARI)).toEqual([fresh]);
  });

  it('keeps a file its owner cannot open, and can open it again', () => {
    const first = turn(1);
    putTimeline(person, ARI, first);
    const path = timelinePath(person, ARI);
    const whole = readFileSync(path, 'utf8');
    chmodSync(path, 0o000);
    const fresh = turn();
    putTimeline(person, ARI, fresh);
    const kept = keptTimelinePath(person, ARI);
    expect(mode(kept)).toBe(0o600);
    expect(readFileSync(kept, 'utf8')).toBe(whole);
    expect(readTimeline(person, ARI)).toEqual([fresh]);
  });

  it('keeps no link: one where the file should be is replaced as before, and what it points at is left as it was', () => {
    mkdirSync(folder(), { mode: 0o700 });
    const elsewhere = mkdtempSync(join(tmpdir(), 'echo-elsewhere-'));
    try {
      const target = join(elsewhere, 'timeline.json');
      writeFileSync(target, 'not json', { mode: 0o644 });
      chmodSync(target, 0o644);
      symlinkSync(target, timelinePath(person, ARI));
      const fresh = turn();
      putTimeline(person, ARI, fresh);
      expect(readFileSync(target, 'utf8')).toBe('not json');
      expect(mode(target)).toBe(0o644);
      expect(readdirSync(folder())).toEqual([named(timelinePath(person, ARI))]);
      expect(readTimeline(person, ARI)).toEqual([fresh]);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it('skips only a turn it cannot show, and a put keeps that turn in the file and every other with it', () => {
    mkdirSync(folder(), { mode: 0o700 });
    const path = timelinePath(person, ARI);
    const [first, second] = [turn(3), turn(2)];
    const unshown = { ...turn(1), answer: { ...turn().answer, parts: 'many' } };
    const nameless = { ...turn(1), id: 'one' };
    writeFileSync(path, JSON.stringify({ schema_version: 2, kind: 'echo-desktop-ask-timeline-v2', turns: [first, unshown, nameless, second, { ...second, text: 'again' }] }), { mode: 0o600 });
    expect(readTimeline(person, ARI)).toEqual([first, second]);
    const fresh = turn();
    putTimeline(person, ARI, fresh);
    expect((JSON.parse(readFileSync(path, 'utf8')) as { turns: unknown[] }).turns).toEqual([first, unshown, nameless, second, fresh]);
    expect(readTimeline(person, ARI)).toEqual([first, second, fresh]);
  });

  it('never uses a folder that is a link, nor reads one open to others; a put makes it owner-only again', () => {
    const elsewhere = mkdtempSync(join(tmpdir(), 'echo-elsewhere-'));
    try {
      symlinkSync(elsewhere, folder());
      expect(() => putTimeline(person, ARI, turn())).toThrow();
      expect(readdirSync(elsewhere)).toEqual([]);
      expect(readTimeline(person, ARI)).toEqual([]);
    } finally {
      rmSync(folder(), { force: true });
      rmSync(elsewhere, { recursive: true, force: true });
    }
    const first = turn();
    putTimeline(person, ARI, first);
    chmodSync(folder(), 0o755);
    expect(readTimeline(person, ARI)).toEqual([]);
    putTimeline(person, ARI, turn());
    expect(mode(folder())).toBe(0o700);
    expect(readTimeline(person, ARI)).toHaveLength(2);
  });

  it('goes with our own sign-out; an account change leaves nothing of the last account, nor a write left half done', () => {
    putTimeline(person, ARI, turn());
    putTimeline(person, MINA, turn());
    writeFileSync(join(folder(), `.${'0'.repeat(24)}.tmp`), 'half', { mode: 0o600 });
    deleteOtherTimelines(person, MINA);
    expect(existsSync(timelinePath(person, ARI))).toBe(false);
    expect(readdirSync(folder())).toEqual([timelinePath(person, MINA).split('/').at(-1)]);
    expect(readTimeline(person, MINA)).toHaveLength(1);
    deleteTimeline(person, MINA);
    expect(readdirSync(folder())).toEqual([]);
    deleteTimeline(person, ARI);
  });

  it('lets a kept file go with its account: an account change removes the last account\'s and leaves this one\'s, and our own sign-out removes this one\'s', () => {
    mkdirSync(folder(), { mode: 0o700 });
    for (const account of [ARI, MINA]) {
      writeFileSync(timelinePath(person, account), 'not json', { mode: 0o600 });
      putTimeline(person, account, turn());
    }
    expect(readdirSync(folder())).toHaveLength(4);
    deleteOtherTimelines(person, MINA);
    expect(readdirSync(folder()).sort()).toEqual([named(timelinePath(person, MINA)), named(keptTimelinePath(person, MINA))].sort());
    expect(readFileSync(keptTimelinePath(person, MINA), 'utf8')).toBe('not json');
    deleteTimeline(person, MINA);
    expect(readdirSync(folder())).toEqual([]);
  });

  it('deletes from a folder open to others all the same, but never through a link or from a folder that is not yours to use', () => {
    putTimeline(person, ARI, turn());
    putTimeline(person, MINA, turn());
    chmodSync(folder(), 0o755);
    expect(readTimeline(person, MINA)).toEqual([]);
    deleteOtherTimelines(person, MINA);
    expect(existsSync(timelinePath(person, ARI))).toBe(false);
    expect(existsSync(timelinePath(person, MINA))).toBe(true);
    deleteTimeline(person, MINA);
    expect(readdirSync(folder())).toEqual([]);
    rmSync(folder(), { recursive: true });
    const elsewhere = mkdtempSync(join(tmpdir(), 'echo-elsewhere-'));
    try {
      const name = timelinePath(person, ARI).split('/').at(-1)!;
      writeFileSync(join(elsewhere, name), 'kept', { mode: 0o600 });
      symlinkSync(elsewhere, folder());
      deleteTimeline(person, ARI);
      deleteOtherTimelines(person, MINA);
      expect(readdirSync(elsewhere)).toEqual([name]);
    } finally {
      rmSync(folder(), { force: true });
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it('takes only a turn as a put writes it: a page that sends anything else is refused', () => {
    const good = turn(0, { since: [], again_of: randomUUID(), unreadable: [0], typed: 'whats open', follows: randomUUID(), thread: randomUUID() });
    expect(timelineTurn(good)).toEqual(good);
    for (const field of ['authored', 'typed', 'follows', 'thread', 'carried'] as const) expect(timelineTurn({ ...good, [field]: undefined })).toBeNull();
    for (const thread of ['thread-1', '', 7, null, { id: good.id }]) expect(timelineTurn({ ...good, thread })).toBeNull();
    const [one, two] = [randomUUID(), randomUUID()];
    for (const carried of [[], [one], [one, two]]) expect(timelineTurn({ ...good, carried })).toEqual({ ...good, carried });
    for (const carried of [[one, one], ['turn-1'], [7], one, null, {}]) expect(timelineTurn({ ...good, carried })).toBeNull();
    for (const continues of [[], [one], [one, two]]) expect(timelineTurn({ ...good, continues })).toEqual({ ...good, continues });
    for (const continues of [[one, one], ['thread-1'], [7], one, null]) expect(timelineTurn({ ...good, continues })).toBeNull();
    for (const label of ['pilot: start, owns', 'x'.repeat(80)]) expect(timelineTurn({ ...good, label })).toEqual({ ...good, label });
    for (const label of ['', ' pilot', 'pilot\nstart', 'x'.repeat(81), '...', 7, null]) expect(timelineTurn({ ...good, label })).toBeNull();
    const { blocks: _blocks, ...bare } = good.answer.parts[0]!;
    for (const bad of [
      // Never what a put writes: a part's statements without blocks (ADR-0051), a scope the page has not got, and blocks with nothing to arrange.
      { ...good, answer: { ...good.answer, parts: [bare] } },
      { ...good, scope: { kind: 'mine' } }, { ...good, answer: { ...good.answer, parts: [{ ...good.answer.parts[0]!, statements: [] }] } },
      { ...good, id: 'turn-1' }, { ...good, asked_at: 'yesterday' }, { ...good, scope: { kind: 'project', project_id: 'Apollo' } },
      { ...good, again_of: 'turn-0' }, { ...good, authored: 1 }, { ...good, typed: 7 }, { ...good, typed: ' ' }, { ...good, follows: 'turn-0' }, { ...good, follows: 7 },
      // What a check found unreadable: distinct places among the answer's own sources.
      { ...good, unreadable: [0, 0] }, { ...good, unreadable: [good.answer.sources.length] }, { ...good, unreadable: [-1] }, { ...good, unreadable: ['0'] },
      { ...good, subject_citations: [] }, { ...good, subject_citations: [{ kind: 'ticket' }] },
      { ...good, answer: { ...good.answer, outcome: 'clarify' } }, { ...good, answer: { ...good.answer, sources: [{ kind: 'ticket', label: 'T' }] } },
      { ...good, answer: { ...good.answer, sources: [{ ...good.answer.sources[0], cited: { ...cited, citation: undefined } }] } },
      { ...good, answer: { ...good.answer, sources: [{ ...good.answer.sources[0], cited: { ...cited, citation: { ...ticketCitation, kind: 7 } } }] } },
    ]) expect(timelineTurn(bad)).toBeNull();
  });

  it('persists bounded typed gap details and rejects malformed saved reasons', () => {
    const original = turn();
    const answer = { ...original.answer, outcome: 'partial' as const, parts: [{ ...original.answer.parts[0]!, status: 'partial' as const,
      gap: 'Not found: the owner. Some list rows did not fit.', gap_details: { not_found: 'Not found: the owner.', unsupported_action: true as const } }] };
    const kept = { ...original, answer };
    putTimeline(person, ARI, kept);
    expect(readTimeline(person, ARI)).toEqual([kept]);
    for (const gap_details of [{}, { unsupported_action: false }, { interrupted: 'true' }, { not_found: '' }, { technical: true }]) {
      expect(timelineTurn({ ...kept, answer: { ...answer, parts: [{ ...answer.parts[0], gap_details }] } })).toBeNull();
    }
  });

  it('keeps the ids of the follow-ups an answer drafted, and never a card itself (ADR-0053)', () => {
    const original = turn();
    const kept = { ...original, answer: { ...original.answer, follow_ups: ['itm_chat-0001', 'itm_chat-0002'] } };
    putTimeline(person, ARI, kept);
    expect(readTimeline(person, ARI)).toEqual([kept]);
    for (const follow_ups of [[], ['itm_chat-0001', 'itm_chat-0001'], ['run_1'], [{ item_id: 'itm_chat-0001', expected: 'Update the pricing page' }], 'itm_chat-0001']) {
      expect(timelineTurn({ ...kept, answer: { ...kept.answer, follow_ups } })).toBeNull();
    }
    const many = Array.from({ length: 11 }, (_, at) => `itm_chat-${String(at).padStart(4, '0')}`);
    expect(timelineTurn({ ...kept, answer: { ...kept.answer, follow_ups: many } })).not.toBeNull();
  });

  it('keeps an answer arranged in blocks (ADR-0051) as the page wrote it, and refuses blocks the page could not draw', () => {
    const scope = { kind: 'global' } as const;
    const kept = (result: Record<string, unknown>): TimelineTurn['answer'] => {
      const { receipt: _receipt, question: _question, since: _since, choices: _choices, ...answer } = answerView(askLine(result), scope);
      return answer;
    };
    const arranged = turn(1, { answer: kept(blocksAnswer('Can THERM start PVT?', scope)) });
    putTimeline(person, ARI, arranged);
    const [readArranged] = readTimeline(person, ARI);
    expect(readArranged).toEqual(arranged);
    expect(readArranged && 'answer' in readArranged && readArranged.answer.parts[0]!.blocks!.map(block => block.kind)).toEqual(['answer', 'table', 'timeline', 'card', 'points', 'text', 'quote']);
    const part = arranged.answer.parts[0]!;
    const blocks = part.blocks! as unknown as Record<string, unknown>[];
    const timeline = blocks[2] as { events: Record<string, unknown>[] };
    const card = blocks[3] as { facts: Record<string, unknown>[] };
    const changed = (at: number, fields: Record<string, unknown>) => ({ ...arranged, answer: { ...arranged.answer, parts: [{ ...part,
      blocks: blocks.map((block, place) => place === at ? { ...block, ...fields } : block) }] } });
    expect(timelineTurn(changed(4, { ordered: false }))).not.toBeNull();
    expect(timelineTurn(changed(3, { entity: 'meeting' }))).not.toBeNull();
    for (const bad of [
      changed(0, { kind: 'lead' }), changed(0, { kind: 7 }), changed(0, { statements: [10] }), changed(5, { title: 7 }), changed(4, { ordered: 'yes' }),
      changed(1, { rows: [{ cells: 'THERM-52', citation_indexes: [4] }] }),
      // An event, a fact and a quote are each one sentence: the page reads them by its place.
      changed(2, { events: [timeline.events[0]] }), changed(2, { events: [timeline.events[0], { text: 'No day.' }] }),
      changed(3, { entity: 7 }), changed(3, { title: undefined }), changed(3, { facts: [card.facts[0], { label: 'Owner' }] }),
      changed(6, { statements: [8, 9] }), changed(6, { text: null }),
    ]) expect(timelineTurn(bad)).toBeNull();
  });
});

describe('a put sent to the host', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    delete (process as { parentPort?: unknown }).parentPort;
  });

  it('replies failed when the turn could not be written, and still writes the next one', async () => {
    const replies = new Map<number, (result: Result<unknown>) => void>();
    let deliver!: (event: { data: unknown }) => void;
    Object.assign(process, { parentPort: {
      on: (_event: 'message', listener: typeof deliver) => { deliver = listener; },
      postMessage: ({ id, result }: HostReply) => replies.get(id)!(result),
    } });
    vi.stubGlobal('__ECHO_TEST_HOOK__', true);
    vi.stubEnv('ECHO_PERSON_CLIENT_ENTRY', fileURLToPath(new URL('../../../../src/product/person-client/dist/composition.js', import.meta.url)));
    vi.stubEnv('ECHO_HOME', realpathSync(person));
    vi.stubEnv('ECHO_DESKTOP_TEST_FIXTURES', fileURLToPath(new URL('../fixtures', import.meta.url)));
    await import('../../src/host/host.js');
    const call = (method: HostMethodName, params: unknown) => new Promise<Result<unknown>>(resolve => {
      const id = replies.size + 1;
      replies.set(id, resolve);
      deliver({ data: { id, method, params } });
    });

    const status = await call('app.status', {}) as Result<AppStatus>;
    if (!status.ok) throw new Error(status.failure.code);
    const { authority, membership_id } = status.value.account!;
    const account: Expect = { authority, membership_id };
    const [lost, kept] = [turn(1), turn()];
    vi.mocked(renameSync).mockImplementationOnce(() => { throw new Error('EIO'); });
    expect(await call('timeline.put', { expect: account, turn: lost })).toMatchObject({ ok: false, failure: { code: 'failed' } });
    expect(await call('timeline.put', { expect: account, turn: kept })).toEqual({ ok: true, value: {} });
    expect(await call('timeline.read', { expect: account })).toEqual({ ok: true, value: { turns: [kept] } });
  });
});

describe('what the page sends with an Ask and a check', () => {
  const previous: AskPrevious = {
    purpose: 'follow_up', question: 'What is open on THERM?', asked_at: '2026-10-25T11:30:00.000Z',
    statements: [{ text: 'THERM-482 is open.', citation_indexes: [0] }], citations: [cited],
  };

  it('sends a long natural-language question on two lines whole, as the person typed it', () => {
    const question = 'Can you summarize what the hardware and firmware teams decided about the thermal fix, who owns each follow-up, '
      + "what's still blocked on supplier samples, and what changed since last Tuesday's review?\nAnd which of those are due before Friday's build review?";
    expect(askArgv(askText(` ${question} `), { kind: 'global' })).toEqual(['ask', `--question=${question}`, '--progress', '--research-clarification']);
  });

  it('waits on liveness: an Ask\'s silence outlasts the client\'s own 40 s stall and two session refreshes; a cited passage its 15 s read and 15 s session', () => {
    expect(HOST_TIMEOUT_MS['ask.run']).toBe(ASK_RUN_SILENCE_MS);
    expect(ASK_RUN_SILENCE_MS).toBeGreaterThan(4 * PERSON_ASK_PROGRESS_HEARTBEAT_MS_V1 + 2 * 15_000);
    expect(HOST_TIMEOUT_MS['ask.source']).toBeGreaterThan(30_000);
  });

  it('carries the earlier turn as the client takes it, only on an Ask that has one', () => {
    expect(askArgv('Who owns it?', { kind: 'global' })).not.toContainEqual(expect.stringMatching(/^--previous=/u));
    expect(askArgv('Who owns it?', { kind: 'global' }, previous).at(-1)).toBe(`--previous=${JSON.stringify(previous)}`);
  });

  it('takes an earlier turn only within C3\'s bounds', () => {
    const global = { kind: 'global' } as const;
    const asked = (value: unknown) => askPrevious(value, 'Who owns it?', global);
    expect(asked(previous)).toEqual(previous);
    expect(askPrevious({ ...previous, purpose: 'ask_again', statements: [], citations: [] }, previous.question, global)).not.toBeNull();
    expect(askPrevious({ ...previous, purpose: 'ask_again' }, 'Who owns it?', global)).toBeNull();
    expect(askPrevious(previous, '?', global)).toEqual(previous);
    expect(askPrevious(previous, `${'Who owns the retest and what is blocked? '.repeat(10).trim()}\nAnd when?`, global)).toEqual(previous);
    for (const bad of [
      { ...previous, purpose: 'guess' }, { ...previous, question: '' }, { ...previous, question: ` ${previous.question}` }, { ...previous, asked_at: 'today' },
      { ...previous, asked_at: '2026-10-25T11:30:00Z' }, { ...previous, extra: true },
      { ...previous, statements: [{ text: 'Open.', citation_indexes: [1] }] },
      { ...previous, statements: [{ text: 'Open.', citation_indexes: [0], private: true }] },
      { ...previous, citations: [{ ...cited, visibility: 'everyone' }] }, { ...previous, citations: [ticketCitation] },
      // Each citation once, and each sentence citing each once.
      { ...previous, citations: [cited, cited] }, { ...previous, statements: [{ text: 'Open.', citation_indexes: [0, 0] }] },
    ]) expect(asked(bad)).toBeNull();
  });

  it('carries the asker\'s other threads only as the request takes them, as the client takes them: a list it would refuse is not sent (ADR-0056, T6)', () => {
    const thread = { questions: ['When does Apollo launch?', 'did that change?'], asked_at: '2026-10-24T09:00:00.000Z' };
    const earlier = { question: 'When does Apollo launch?', asked_at: '2026-10-20T09:00:00.000Z', statements: [], citations: [] };
    expect(askArgv('Who owns it?', { kind: 'global' }, previous)).not.toContainEqual(expect.stringMatching(/^--threads=/u));
    expect(askArgv('Who owns it?', { kind: 'global' }, previous, [thread]).slice(-2)).toEqual([`--previous=${JSON.stringify(previous)}`, `--threads=${JSON.stringify([thread])}`]);
    expect(askArgv('Who owns it?', { kind: 'project', project_id: 'prj_11111111-1111-4111-8111-111111111111' }, undefined, [thread]).at(-1)).toBe(`--threads=${JSON.stringify([thread])}`);
    expect(askArgv('Who owns it?', { kind: 'global' }, previous, []).at(-1)).toBe('--threads=[]');
    const many = Array.from({ length: 300 }, () => ({ ...thread, questions: Array.from({ length: 20 }, (_, at) => `Question ${at}?`) }));
    for (const [threads, sentWith] of [[[thread], undefined], [[thread], { ...previous, earlier: [earlier] }], [many, previous], [[], previous], [[], undefined]] as const) {
      expect(askThreads(threads, 'Who owns it?', sentWith)).toEqual(threads);
    }
    // Refused: what the request would refuse, a list beside an Ask again, and a list that does not fit the body with the turn.
    for (const bad of [
      [{ ...thread, questions: [] }], [{ ...thread, questions: [' padded '] }], [{ ...thread, asked_at: 'today' }], [{ ...thread, name: 'Apollo' }], [{ questions: thread.questions }],
      'threads', null, {},
    ]) expect(askThreads(bad, 'Who owns it?', previous)).toBeNull();
    expect(askThreads([thread], previous.question, { ...previous, purpose: 'ask_again' })).toBeNull();
    expect(askThreads([{ ...thread, questions: ['é'.repeat(600_000)] }], 'Who owns it?', previous)).toBeNull();
  });

  it('leaves the other threads out with an earlier turn it refuses: listed without that turn\'s own thread, they would place the question anywhere but where it was typed', () => {
    const global = { kind: 'global' } as const;
    const thread = { questions: ['When does Apollo launch?'], asked_at: '2026-10-24T09:00:00.000Z' };
    expect(askContext(previous, [thread], 'Who owns it?', global)).toEqual({ previous, threads: [thread], refused: [] });
    expect(askThreads([thread], 'Who owns it?', undefined)).toEqual([thread]);
    expect(askContext({ ...previous, purpose: 'guess' }, [thread], 'Who owns it?', global)).toEqual({ refused: ['previous', 'threads'] });
    expect(askContext({ ...previous, purpose: 'guess' }, [], 'Who owns it?', global)).toEqual({ refused: ['previous', 'threads'] });
    expect(askContext({ ...previous, purpose: 'guess' }, undefined, 'Who owns it?', global)).toEqual({ refused: ['previous'] });
    expect(askContext(previous, [{ ...thread, questions: [] }], 'Who owns it?', global)).toEqual({ previous, refused: ['threads'] });
    expect(askContext(undefined, undefined, 'Who owns it?', global)).toEqual({ refused: [] });
    expect(askContext(undefined, [], 'Who owns it?', global)).toEqual({ threads: [], refused: [] });
    expect(askContext(undefined, [thread], 'Who owns it?', global)).toEqual({ threads: [thread], refused: [] });
  });

  it('checks any number of items, each a citation that can go, within the 1 MiB request body', () => {
    const item = { asked_at: '2026-10-25T11:30:00.000Z', citation: ticketCitation };
    const record = { asked_at: item.asked_at, citation: { kind: 'approved_record', atom_id: sha('1'), record_sha256: sha('2'), policy_id: 'project-members-readable-person-v1' } };
    const followUp = { asked_at: item.asked_at, citation: { kind: 'follow_up', item_id: 'itm_timeline-1' } };
    const request = askCheckRequest([item, record, followUp]);
    expect(JSON.parse(request!)).toEqual({ schema_version: 1, kind: 'echo-person-ask-check-request-v1', items: [item, record, followUp] });
    expect(askCheckArgv(request!)).toEqual(['ask-check', `--request=${request}`]);
    expect(JSON.parse(askCheckRequest(Array.from({ length: 101 }, () => item))!).items).toHaveLength(101);
    for (const bad of [[], [{ ...item, asked_at: 'now' }],
      [{ asked_at: item.asked_at, citation: { kind: 'person', membership_id: ARI.membership_id } }], [{ ...followUp, citation: { kind: 'follow_up', item_id: 'x' } }],
      [{ ...item, extra: 1 }], 'items']) expect(askCheckRequest(bad)).toBeNull();
    const long = { ...ticketCitation, permalink: `https://example.atlassian.net/browse/${'T'.repeat(1_900)}` };
    expect(askCheckRequest(Array.from({ length: 600 }, () => ({ ...item, citation: long })))).toBeNull();
  });
});
