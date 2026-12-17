We're building a training calendar frontend component emulating my Google Sheets
training log: https://docs.google.com/spreadsheets/d/1UNCvEFJ5pQLgN9YeTQWb5pzav52b0X0-sZ_1-C88x7Y/edit?gid=2026#gid=2026

See also `./layout.png` for a direct visual representation

For now, we're just building a front end component / set of components implementing the layout and basic functionality.
Later this may be extended to a full app, but for now we're just building the beginnings of the frontend.

Our basic design goals:

1. Match the layout of the spreadsheet almost exactly, with minimal styling
2. Keep the year / ISO week data model
3. Eventually we'll want it to be editable in a similar manner to the spreadsheet, with some
   additional UX affordances (e.g. not everything is free text)

Technical design goals:

1. Use the newest TypeScript and the newest React
2. Use `pnpm`
3. Use the BARE MINIMUM external dependencies
4. Style with whatever the current state of the art of CSS-in-JS is
5. There's no excuse for this not to have excellent performance. Modern web bloat and poor performance is unacceptable here
