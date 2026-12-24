import type { CaptureTaskStatus } from '@echo-brain/organization-api';
import { taskLabel } from './meeting-actions.js';
import type { ListItem, ProjectSummary } from '../../shared/protocol.js';
import { dateTime, documentDetail, initial, startOfDay } from '../format.js';
import { monthDay } from '../needs.js';
import { Tile } from './altitude.js';
import { Calendar, Note, Page } from './icons.js';

const KINDS: Readonly<Record<ListItem['ref']['kind'], { word: string; Icon: typeof Note }>> = {
  note: { word: 'Note', Icon: Note }, meeting: { word: 'Meeting', Icon: Calendar }, imported_meeting: { word: 'Meeting', Icon: Calendar },
  document: { word: 'File', Icon: Page },
};

const TILES = 3;
const DAY = 86_400_000;
// Made on each call: a formatter keeps the time zone it was made in, and ECHO runs for days, across a move to another zone.
const CLOCK: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };

export function shortAge(iso: string, now: number): string {
  const time = Date.parse(iso);
  if (Number.isNaN(time)) return '';
  const today = startOfDay(now);
  if (time >= today) return new Date(time).toLocaleTimeString('en-US', CLOCK);
  // Whole days between midnights, rounded over a clock change.
  const days = Math.round((today - startOfDay(time)) / DAY);
  return days < 7 ? `${days}d` : monthDay(iso) ?? '';
}

/** Rows carry project names only, so a name two projects share maps to null. */
export function projectsByName(projects: readonly ProjectSummary[]): ReadonlyMap<string, ProjectSummary | null> {
  const byName = new Map<string, ProjectSummary | null>();
  for (const project of projects) byName.set(project.name, byName.has(project.name) ? null : project);
  return byName;
}

function FiledTile({ name, project }: { name: string; project: ProjectSummary | null }) {
  return project ? <Tile project={project} /> : <span class="alt-tile only-me-unplaced" aria-hidden="true">{initial(name)}</span>;
}

export function OnlyMeRow({ item, byName, now, onOpen, meeting, onTasks }: {
  meeting?: CaptureTaskStatus | undefined; onTasks?: () => void;
  item: ListItem; byName: ReadonlyMap<string, ProjectSummary | null>; now: number; onOpen: () => void;
}) {
  const { word, Icon } = KINDS[meeting ? 'meeting' : item.ref.kind];
  const names = item.projects;
  const added = `Added ${dateTime(item.added_at)}`;
  const filed = names.length > 0 ? names.join(', ') : undefined;
  const label = [`${word}: ${item.title}`, filed && `Filed in ${filed}`, added].filter(Boolean).join('. ');
  const row = (
    <button type="button" class="only-me-row" data-testid="only-me-row" data-kind={item.ref.kind} aria-label={label} onClick={onOpen}>
      <span class="only-me-kind" data-testid="only-me-kind" title={item.document ? `${word} · ${documentDetail(item.document)}` : word}><Icon /></span>
      <span class="only-me-title" data-testid="only-me-title">{item.title}</span>
      <span class="only-me-tiles" data-testid="only-me-tiles" title={filed}>
        {names.slice(0, TILES).map((name, index) => <FiledTile key={index} name={name} project={byName.get(name) ?? null} />)}
        {names.length > TILES && <span class="only-me-tiles-more" data-testid="only-me-tiles-more">+{names.length - TILES}</span>}
      </span>
      <span class="only-me-age" data-testid="only-me-age" title={added}>{shortAge(item.added_at, now)}</span>
    </button>
  );
  return meeting ? <div class="only-me-meeting">{row}<button type="button" class="link-button meeting-tasks-line" onClick={onTasks}>{taskLabel(meeting)}</button></div> : row;
}
