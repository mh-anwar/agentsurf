# Turn the library demo into two editable tests

With agentsurf installed, run these commands in a shell. If you just ran
`npx -y agentsurf demo`, use `npx --offline -y agentsurf` in place of
`agentsurf` to reuse the cached package.

```sh
agentsurf init
cd agentsurf-example
agentsurf test library.aw --verbose
```

Look for **2 passed**. The page and both engines are local. Set the environment
variable `DO_NOT_TRACK=1` to also skip the packaged CLI's [install count](TELEMETRY.md).
You need no browser download, running app or agent configuration.

- **Check Sunday hours** uses `wire` to read the title and posted hours from
  `library.html`.
- **Show Saturday hours** uses `ghost` to run the page's JavaScript. It
  checks that Saturday's hours are absent, clicks the button by its label,
  then checks that the hours appeared. Open the HTML file yourself to try it.

## See a failure and fix it

1. In `library.html`, change `Sunday closed` to `Sunday noon to 4 pm`.
2. Run `agentsurf test library.aw --grep-test Sunday`. The report points to
   the failing line in `library.aw` and shows the new hours in the page excerpt.
3. In `library.aw`, change that line to `expect('Sunday noon to 4 pm')`.
   Run `agentsurf test library.aw` again. Both tests should pass.

## Add your own test

Append this block to `library.aw`. Each `##` title starts a fresh test.

```text
## Check weekday hours
open('file:./library.html')
expect('Monday to Friday 9 am to 6 pm')
```

Run `agentsurf test library.aw` and look for **3 passed**. For your own
local page, put it beside the test file and change the filename and expected
text. The `file:./` path starts at the test file, so the pair can move together.
Run from their folder or a parent folder with no hidden directories in
between. The [test guide](GUIDE.md#testing-with-agentsurf) covers web
addresses, forms and more assertions.

For a fresh copy, use `agentsurf init "another example"`. If either filename
already exists, `init` leaves both alone. You can rerun tests as often as you
like without running `init` again.

## Learn to diagnose a failure

Use `agentsurf init --workshop` for a second example with a deliberately broken quiz.
It runs offline with sandboxed Chrome or Chromium.

```sh
agentsurf init --workshop
cd agentsurf-workshop
agentsurf test field-guide.aw --report-file report.html
```

Expect one pass, one failure and exit code 1. Open `report.html` and compare the
phone and desktop screenshots with the final screen. The console message identifies
a missing hint. The generated README walks through a one-line fix in `quiz.html`.
Rerun with `--report-file after.html` to keep both reports.

![The missing hint in the test report alongside phone and desktop screenshots](images/workshop.jpg)
