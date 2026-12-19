import { addWeeks, isoWeekKey, type IsoWeek, type IsoWeekKey } from '@michaelsmithxyz/training-model';

import { type DayEntry, type TrainingLog, type WeekEntry, type WorkoutType } from './training/model.ts';

type Day = readonly [distance: number | null, workout?: WorkoutType | null, note?: string];
type SampleWeek = { days: readonly [Day, Day, Day, Day, Day, Day, Day]; notes?: string };

const START: IsoWeek = { year: 2026, week: 1 };
const _: Day = [null];

const SAMPLE_WEEKS: readonly SampleWeek[] = [
  { days: [[6, null, 'Strides'], [4], [4], [8, null, 'Strides'], [4], [8], _] },
  { days: [[6], [8], [4], [8, 'THRESHOLD', '3′ tempo'], [4], [10, 'LONG'], _] },
  {
    days: [[6], [8, 'THRESHOLD', '10′ tempo + strides'], _, [8], [4], [8], _],
    notes: 'Tempo @ 6:17 /mi',
  },
  {
    days: [
      [8, 'THRESHOLD', '15′ tempo'],
      [6],
      [8],
      [4],
      [10, 'LONG'],
      [null, null, 'Weather'],
      [null, null, 'Weather (X-Train)'],
    ],
    notes: 'Tempo @ 6:18 /mi',
  },
  {
    days: [[8], [6], [6], [8, 'THRESHOLD', '20′ tempo'], [6], [10, 'LONG'], _],
    notes: 'Tempo @ 6:04 /mi',
  },
  {
    days: [[9, 'THRESHOLD', '25′ tempo'], [6], [6], [8, 'THRESHOLD', '5×1200 threshold w/ 90″'], [6], [10, 'LONG'], _],
    notes: 'Tempo @ 6:05 /mi\n5×1200 (loop): (4:27, 4:26, 4:27, 4:28, 4:27) ~ 6:04 /mi avg',
  },
  {
    days: [
      [9, 'THRESHOLD', '30′ tempo'],
      [6],
      [6],
      [9, 'THRESHOLD', '6×1200 threshold w/ 90″'],
      [null, null, 'Travel'],
      [12, 'LONG'],
      [null, null, 'Travel'],
    ],
    notes: 'Tempo @ 6:10 / mi\n6×1200 (loop): (4:17, 4:18, 4:19, 4:22, 4:23, 4:21) ~ 5:55 /mi avg',
  },
  {
    days: [
      [8],
      [10, 'THRESHOLD', '4×2400 threshold w/ 90″'],
      [6],
      [10],
      [null, null, 'Travel'],
      [null, null, 'Travel'],
      [10, 'LONG', 'Phoenix'],
    ],
    notes: '4×2400 (loop): (9:05, 9:00, 9:00, 9:02) - 6:08 /mi avg',
  },
  {
    days: [_, [8], [10, 'THRESHOLD'], [6], [10, 'SPEED'], [12, 'LONG'], _],
    notes: '4×2400 (loop): (9:01, 9:02, 9:02, 8:52) - 6:05 /mi avg\nLadder: (5:49, 5:44, 5:36, 5:29, 5:23, 5:00) / mi',
  },
];

function toDayEntry([distance, workout = null, note = '']: Day): DayEntry {
  return { distance, workout, note };
}

/** Sample data transcribed from the first nine weeks of the spreadsheet. */
export const SAMPLE_LOG: TrainingLog = {
  weeks: Object.fromEntries(
    SAMPLE_WEEKS.map(({ days, notes = '' }, i): [IsoWeekKey, WeekEntry] => [
      isoWeekKey(addWeeks(START, i)),
      {
        days: [
          toDayEntry(days[0]),
          toDayEntry(days[1]),
          toDayEntry(days[2]),
          toDayEntry(days[3]),
          toDayEntry(days[4]),
          toDayEntry(days[5]),
          toDayEntry(days[6]),
        ],
        notes,
      },
    ]),
  ),
};
