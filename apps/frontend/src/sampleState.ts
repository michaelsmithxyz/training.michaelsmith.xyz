import {
  EMPTY_STATE,
  addWeeks,
  apply,
  mondayOf,
  milesToMeters,
  uuidv7,
  type ActionArgs,
  type IsoWeek,
  type TrainingState,
} from '@michaelsmithxyz/training-model';

type Day = readonly [miles: number | null, typeId?: string | null, description?: string];
type SampleWeek = { days: readonly [Day, Day, Day, Day, Day, Day, Day]; notes?: string };

const START: IsoWeek = { year: 2026, week: 1 };
const _: Day = [null];

// The API's seeded workout types (migration 1), in the sheet's Settings order.
const WORKOUT_TYPES = [
  ['easy', 'EASY'],
  ['threshold', 'THRESHOLD'],
  ['long', 'LONG'],
  ['speed', 'SPEED'],
  ['specific', 'SPECIFIC'],
  ['specific-speed', 'SPECIFIC SPEED'],
  ['supportive-speed', 'SUPPORTIVE SPEED'],
  ['specific-endurance', 'SPECIFIC ENDURANCE'],
  ['supportive-endurance', 'SUPPORTIVE ENDURANCE'],
  ['base', 'BASE'],
  ['race', 'RACE'],
] as const;

const SAMPLE_WEEKS: readonly SampleWeek[] = [
  { days: [[6, null, 'Strides'], [4], [4], [8, null, 'Strides'], [4], [8], _] },
  { days: [[6], [8], [4], [8, 'threshold', '3′ tempo'], [4], [10, 'long'], _] },
  {
    days: [[6], [8, 'threshold', '10′ tempo + strides'], _, [8], [4], [8], _],
    notes: 'Tempo @ 6:17 /mi',
  },
  {
    days: [
      [8, 'threshold', '15′ tempo'],
      [6],
      [8],
      [4],
      [10, 'long'],
      [null, null, 'Weather'],
      [null, null, 'Weather (X-Train)'],
    ],
    notes: 'Tempo @ 6:18 /mi',
  },
  {
    days: [[8], [6], [6], [8, 'threshold', '20′ tempo'], [6], [10, 'long'], _],
    notes: 'Tempo @ 6:04 /mi',
  },
  {
    days: [[9, 'threshold', '25′ tempo'], [6], [6], [8, 'threshold', '5×1200 threshold w/ 90″'], [6], [10, 'long'], _],
    notes: 'Tempo @ 6:05 /mi\n5×1200 (loop): (4:27, 4:26, 4:27, 4:28, 4:27) ~ 6:04 /mi avg',
  },
  {
    days: [
      [9, 'threshold', '30′ tempo'],
      [6],
      [6],
      [9, 'threshold', '6×1200 threshold w/ 90″'],
      [null, null, 'Travel'],
      [12, 'long'],
      [null, null, 'Travel'],
    ],
    notes: 'Tempo @ 6:10 / mi\n6×1200 (loop): (4:17, 4:18, 4:19, 4:22, 4:23, 4:21) ~ 5:55 /mi avg',
  },
  {
    days: [
      [8],
      [10, 'threshold', '4×2400 threshold w/ 90″'],
      [6],
      [10],
      [null, null, 'Travel'],
      [null, null, 'Travel'],
      [10, 'long', 'Phoenix'],
    ],
    notes: '4×2400 (loop): (9:05, 9:00, 9:00, 9:02) - 6:08 /mi avg',
  },
  {
    days: [_, [8], [10, 'threshold'], [6], [10, 'speed'], [12, 'long'], _],
    notes: '4×2400 (loop): (9:01, 9:02, 9:02, 8:52) - 6:05 /mi avg\nLadder: (5:49, 5:44, 5:36, 5:29, 5:23, 5:00) / mi',
  },
];

/**
 * Builds the sample state the way the sheet importer does: a day with a distance is a run with a
 * planned detail (blank type is EASY), and a day with only text is a day note.
 */
function sampleArgs(): ActionArgs<'importSheet'> {
  const sessions: ActionArgs<'importSheet'>['sessions'] = [];
  const notes: ActionArgs<'importSheet'>['notes'] = [];
  SAMPLE_WEEKS.forEach(({ days, notes: weekNotes }, i) => {
    const monday = mondayOf(addWeeks(START, i)).getTime();
    days.forEach(([miles, typeId = null, description = ''], day) => {
      const time = monday + day * 86_400_000;
      const date = new Date(time).toISOString().slice(0, 10);
      if (miles === null) {
        if (description !== '') notes.push({ scope: 'day', date, body: description });
        return;
      }
      sessions.push({
        id: uuidv7(time),
        date,
        position: 0,
        planned: {
          typeId: typeId ?? 'easy',
          distanceM: milesToMeters(miles),
          description: description === '' ? null : description,
        },
      });
    });
    if (weekNotes !== undefined)
      notes.push({ scope: 'week', date: new Date(monday).toISOString().slice(0, 10), body: weekNotes });
  });
  return {
    workoutTypes: WORKOUT_TYPES.map(([id, name], sortOrder) => ({ id, name, sortOrder, hidden: id === 'easy' })),
    sessions,
    notes,
  };
}

/** Sample data transcribed from the first nine weeks of the spreadsheet. */
export const SAMPLE_STATE: TrainingState = apply(EMPTY_STATE, {
  name: 'importSheet',
  version: 1,
  args: sampleArgs(),
}).state;
