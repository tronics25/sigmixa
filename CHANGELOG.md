# Change Log

## Unreleased

- Added **condition search**. Write a condition such as `[Engine].[Speed] > 3000 and [Gear] == "D"`: name a Signal as `[Frame].[Signal]` (or `[Signal]` when only one frame has that name), compare with `>` `>=` `<` `<=` `==` `!=`, test for a change with `changes`, combine with `and`, `or`, `not` and brackets, and add `for 3s` to require that the condition has held for that long. Signals of other frames are read at their last received value. While typing, the box offers Signal names, then comparisons; click a part of the condition to pick a different one. A condition that cannot be used turns the box red and says why, such as a Signal the log does not have.
- The RAW log's filters are now one box that takes a condition, a keyword, or both. Its direction, frame, channel and time filters, and the keyword, moved into a form that opens under the box while it has focus: what is chosen in the form is written into the box (such as `dir == Tx and ch == 1 and time >= 10 and time <= 20 and [Speed] > 50 and "Door"`); the frame filter is written as `decoded`, `not decoded`, `e2e errors` or `bus events`, and what is typed in the box fills the form. Its time fields are inclusive and show times as the table does (seconds from the start, Unix seconds or time of day); any of these can be typed. A time is read by how it is written, never by how times are shown, so switching the format never changes what the box filters: `10:00:00.123` is clock time on the measurement start's date (in a log that runs past midnight, a time earlier than the start is the next day's), a number from 1e9 is Unix seconds, any other number is seconds from the start; each is compared with a row's time exactly at the log's time resolution, so `time > 10:00:00.1` leaves out the row 0.1 s after a 10:00:00 start. In a log without a start time, clock time and Unix seconds are an error. A condition the form cannot show is edited in the box only and applies as written: an `or` that directly joins a RAW field with another condition, a strict time bound such as `time > 10` (the row at exactly 10 s is left out), or a field written twice, such as `ch == 1 and ch == 2` (no row) or `time >= 10 and time >= 12` (from 12 s). Words with no comparison are a keyword; write a regular expression between slashes, such as `/Door.*Lock/`. The box shows only the rows of frames carrying the Signals a condition names, at the times it holds. Frame fields can be used in a condition too: `id`, `ch`, `dir` (`Rx`/`Tx`, which after `dir ==` or `dir !=` are always the direction, also in a log with Signals of those names; a name in brackets such as `[Tx]` is always a Signal), `dlc`, `data[n]` (byte n) and `time` (seconds from the measurement start), with `&` to test bits, such as `id == 0x2A0 and data[0] & 0x80 != 0`; after `dir ==` and `ch ==` the box offers their values.
- The Table has a condition box above it. It shows only the rows where the condition holds, with the count of all rows beside. Its form adds Signal rows and how long the condition must last.
- Visualize has a **Condition search** panel. Give a start condition and, optionally, an end condition (each with the same form under its box), which must come within a number of seconds after the start when one is given. Each result runs from the moment the start condition turns true to the first moment the end condition turns true after it (without an end condition: for as long as the start condition holds), with a margin added before and after (1 second unless changed). Results are listed with their start, end and duration, and marked on time-series graphs as #1, #2, …; click one to make it the selected range. **Selected to Clip** makes a Clip of the selected result, and **All to Clips** makes one Clip of each result, numbered, after asking once for their name. A search lists at most 10,000 results, and says so when it stops there. Conditions are not saved.
- Condition forms in RAW, Table, and Visualize let you choose **and** or **or** between Signal conditions. In RAW, the direction, channel, time, frame, and keyword filters apply to the entire Signal expression.
- A bracketed Signal name by itself matches rows carrying that Signal in RAW and Table. Choosing a Signal in either form defaults to presence. In Table, a presence check matches only if that Signal is checked in the column selector. It can be combined with direction when rows have a CAN frame, for example `dir == Tx and [Brake Pressure]`. In Table, `dir == Tx` (or `Rx`) also works on its own.
- Clicking the condition form dismisses the search box suggestions.
- The condition form provides a minimum duration field in seconds (s) in RAW, Table, and Visualize. The field stays focused while Signal choices refresh, and a duration entered first applies when a Signal is added. In RAW, the form duration applies to the Signal expression.
- Table CSV export includes the rows that match the active condition, in table order.
- Added a **find bar** to the RAW log and the Table. It floats at the editor’s top right in both views, so opening it leaves the tabs and log in place. Open it with **Find** at the right end of the filter row or with ⌘F / Ctrl+F (the filter box is still there to click). It searches the rows the filter shows without hiding any: it takes the same conditions and keywords as the filter, with the same colours, suggestions and form under the box. The current match is selected and scrolled into view, and every match is highlighted: in the RAW log the Signal's `Name = value`, the keyword, or the cell of a frame field; in the Table the relevant Signal or time cells. **n / total** counts the matches (with `…` while a large log is still being searched). Move with ↑ / ↓, Enter / Shift+Enter or F3 / Shift+F3, which wrap around at either end. Esc or × closes it. The search is not saved.
- Find uses the RAW log’s row order even when frame timestamps go backwards. The Table searches in batches and stops superseded searches, keeping paging available. Invalid input shows the error on hover, and typing with an input method leaves its Enter and Escape keys available.
- Visualize clears previous results and Clip actions when search inputs change. Graph markers follow the visible time range and always label the selected result, and short intervals show sub-millisecond times and durations.
- RAW, Table, and Visualize use the same time comparison for condition durations and Clip boundaries. Visualize includes a result whose end falls exactly on its time limit.
- RAW, Table, and Visualize count time between records for a condition that must hold for a duration. Visualize also finds intervals from a time-only condition, such as `time >= 10`.
- Added an **E2E check** for Frames protected by AUTOSAR End-to-End protection. In the Frame editor, choose the profile (P01, P02, P05, P11, P22, or a plain alive counter) and the CRC and counter Signals; Signals named like a CRC or a counter are chosen for you. Every frame of the CAN ID is then checked on each channel: a CRC that does not match, a counter that repeats, a counter that skips values (with how many frames are missing), and a counter outside its range.
- Frames that fail the E2E check are marked in red: with **E2E** beside their name in the RAW log, and with a red line on their row in **Frame timing**. Hover the mark or the line to see what failed, for example the CRC found and the CRC expected. The RAW log can show only these frames (**E2E errors** in the frame filter). In **Frame timing**, the **E2E errors** button counts them and selects the next one as the time range. The trace has an **E2E** column with the number of failed frames up to the time position.
- HTML reports include the E2E errors in **Frame timing**.
- Added `e2e-check/` to the sample workspace: three protected Frames with deliberate faults.
- E2E settings are saved with the Frame definitions. DBC import and export do not carry them.
- Added a list of bus events. Error frames, overload frames and changes of the error state (Error Warning, Error Passive, Bus Off, and back to Error Active) that an ASC, BLF or MF4 log records are no longer dropped:
  - **Bus events** under the RAW log lists them with the frame each error hit, the error (stuff, form, CRC…), the error counters (TEC, REC) and the frames just before and after on the same channel, as far as the log records them. Click one to see its row in the RAW log.
  - The RAW log shows them among the frames at their time, errors in red, and **Bus events** in the frame filter lists them alone.
  - **Visualize** marks each one with a line across the graphs. Point at a line to see what it is; click it to move the Trace there.
  - They are no longer listed under **Diagnostics** as frames that were not imported.
  - New sample: `sample/bus-errors/`, a bus that goes into Bus Off and comes back.
- Fixed the RAW log listing standard lines of Vector ASC files as unsupported rows. ASC files written by CANoe, CANalyzer or python-can begin and end with lines such as `Begin Triggerblock`, `Start of measurement` and `End TriggerBlock`, which hold no frame. They no longer appear under **Diagnostics**. A line that only starts like one of these (for example `Begin Triggerblock` followed by other words, or a `base` line with extra words) is still listed there, so nothing is skipped without a word. A `date` line whose date cannot be read is listed there too, instead of being skipped; the log then shows times as seconds only.
- Fixed more rows that CANoe and CANalyzer write being listed as unsupported: bus statistics (`Statistic:`), system variables (`SV:`), trigger events (`TriggerEvent:`), J1939 transport protocol messages (`J1939TP`, put together from frames that are in the log as well) and transmit requests (`TxRq`). A remote frame written without its DLC is now read.
- Error frames in ASC files written with Vector's details (`Flags = … CodeExt = … ID = … Position = …`) or with the controller's error code (`ECC: …`) now show the frame's CAN ID, the direction, the error and the bit where it was found.

## 2.5.0 - 2026-11-23

- Added a city drive to the sample workspace: a three-minute drive through city streets, onto a highway and into hard braking behind a car ahead, with prepared views and Clips.
- Added **Frame timing** to Visualize. It shows when each CAN ID's frames were received on the time axis, and marks where the time between frames was much longer than the period.
- Added **Receive interval** to Visualize. Choose CAN IDs to see the time between each one's frames on the time axis, with the deviation from the period and statistics.
- Added **State timeline** to Visualize. It shows the stretches of time a Signal keeps one value as bands, with the names of states that have value labels. Signal names are written in full: when one does not fit beside the rows (or in an HTML report), each name is written above its row.
- Added **Distribution and statistics** to Visualize. For the time span shown, or the selected time range, it shows how each Signal's values are spread, with their count, minimum, maximum, mean and standard deviation, and marks the value at the time position.
- HTML reports now include the Frame timing, Receive interval, State timeline and Distribution and statistics views of Visualize. In a report of a log or Clip they can be added, changed, moved, duplicated and deleted like its graphs.
- **Add graph** in Visualize, on the comparison screen and in HTML reports is now **Add view**.
- Graphs in Visualize and on the comparison screen now follow the wheel and pinch gestures at once when moving and zooming. Before, they did not move until the gesture stopped, and moved in fixed steps.
- Shifting a target in time on the comparison screen no longer stretches or shrinks the time axis.
- DBC import and export now carry `GenMsgCycleTime` as the expected period.
- DBC export now writes CAN FD information.
- Fixed units and value labels of DBC files written in Shift_JIS being garbled.
- Fixed DBC files whose lines end with CR alone not being imported.
- Fixed a Frame not being imported at all from a DBC file with nested multiplexing. Signals selected by a nested multiplexer are not imported, and are listed in the diagnostics.
- In views shared by a group, a Signal the open log does not record now has a warning icon in graph legends, as in the Signal list. Hover the icon to see why.
- Frames now have a **send mode**: periodic, on events, or periodic + events, as in a DBC's `GenMsgSendType`. Set it in the Frame editor, next to the expected period, or import it from a DBC; DBC export writes it. Left automatic, each log estimates it from the frame's receive times: the base cycle at which the frame keeps coming, with frames between the cycle frames counted as events. **Frame timing** names the send mode in a row's hover box, marked "(estimated)" when it was read from the log, and marks the frames sent on events with a dot. The Trace compares intervals with the base cycle found in the log when the Frame defines no expected period (marked `≈`), and marks a frame that has stopped arriving.
- Fixed graphs going blank when **Connect gaps** was turned off ([#2](https://github.com/tronics25/sigmixa/issues/2)). Lines now break where reception broke off for the frame's send mode: where no frame came for 1.6 base cycles. A frame sent on events is never broken. A Signal decoded from a frame follows its frame, so a multiplexed Signal, which is not in the frames of other multiplexer values, and a Plugin's Signal break only where the frame itself stopped. Measured Signals of MF4, MDF and CSV logs are judged from their own times in the same way. A lone value between breaks is drawn as a dot.
- Fixed the views under a graph in Visualize jumping down for a moment, partly out of sight, when a time range was being selected on the graph or the pointer passed near the Trace position. Graphs now keep their height, and time labels that would overlap move aside. On the comparison screen, the pointer's time label likewise moves aside instead of being drawn below the graph.

## 2.4.0 - 2026-11-14

- Added ASAM MDF 4 (.mf4) support for CAN bus logging and measured Signals, and MDF 3 (.mdf) support for measured Signals. Measured Signals are listed by channel group, with structure members and array elements grouped under their structure or array.
- CSV files of measured values now open directly as logs and can be viewed in the Table, Visualize and comparison screen. This replaces External CSV, which overlaid a CSV file's columns on another log's Signals.
- Added MF4, MDF and CSV logs to the sample workspace.
- In the Signal lists of Visualize and the comparison screen, a CSV log's Signals are listed directly, without a "CSV" heading above them, also under "Only in …" on the comparison screen.
- Right-clicking a column heading in the RAW log, the Table or the Trace now opens a menu with options such as fitting the column width and the time format.
- The graph settings can now be made wider or narrower by dragging their left edge.
- In the comparison screen's Signal list, Signals that only some logs have are listed under the names of those logs.
- Fixed a log losing its own view settings when it was switched from **Shared in group** back to **This file**.
- Column widths of the RAW log, the Table and the Trace are no longer saved: every column is fitted to its content each time a log opens. Before, saved widths were used again even when the log's content needed other widths.
- Fixed the RAW log and the Table not scrolling to the end of large logs: past about 1.2 million rows, dragging the scroll bar to the bottom stopped short of the last frames. Every row can now be reached with the scroll bar, the keyboard and drag selection.
- Scroll bars now work as in VS Code, the same on Windows and macOS: an area's scroll bar appears as soon as the pointer enters it or it scrolls, lies over the content without taking room, and fades out when the pointer leaves (or half a second after scrolling). Before, on macOS they showed only while scrolling and could not be brought back by moving the pointer to them, and on Windows they were always shown.
- Fixed the Table's column headers overlapping the TIME header when scrolled sideways.
- Fixed the Table's TIME heading not being emphasized when the pointer was over its column.
- Fixed the Trace's right-click menus staying open when the Trace was scrolled.
- Rotating a 3D trajectory from a preset view (X, Y, Z or Reset View) now zooms in and out automatically, so the trajectory is easier to keep in sight in large graphs.
- Reworked how 3D trajectories are displayed, so rotating, zooming and panning work the same way in Visualize and on the comparison screen. Moving the mouse does less needless work, and the zoom buttons no longer stop working with some saved views.
- Fixed VS Code pausing for seconds after a Frame definition or Plugin was changed on a large log. Decoding again is also faster: about 2.3 to 2.8 times on a log of 50 million frames.
- Fixed memory use growing without limit while reading a damaged BLF file. Parts that cannot be read are shown in the diagnostics.
- Logs at the top of the workspace (outside any analysis group's folder) can now share their view settings too, as the logs of an analysis group do: the workspace root is a group like any other. Before, their view settings could only be saved per file, so the Signal lists of these logs had no button for showing the Signals a log does not have.

## 2.3.2 - 2026-11-03

- Logs of 16 MB or more are now read and decoded on several threads at once: in testing, a log of 10 million frames opened about 4 times as fast (75% less time). The screens stay usable while a log is read, and graphs keep growing as before. The results are the same as before.
- Opening a large log uses less memory: in testing, about 20% less once a log of 50 million frames is open, and about 30% less at most while it is read.
- Fixed VS Code pausing while a BLF log was read: the whole file was read and decoded in one go. BLF logs are now read a piece at a time, without holding the whole file.
- Fixed short pauses while a large log was read, each time its stored data needed more room.

## 2.3.1 - 2026-11-02

- Fixed HTML reports splitting a trajectory with several series into one graph per series, each with its own scale. It is now one graph with all its series on it, as in Visualize. Each series has its own legend entry, and its X, Y and Z are in the graph settings. Saved images list the series too.
- Fixed legends running off saved images of trajectories on the comparison screen and in HTML reports. A legend that does not fit in one row continues on the next.
- Fixed axis titles and tick values overlapping each other on 3D trajectories, in Visualize, on the comparison screen, in HTML reports and on saved images. Where a tick value would meet a title or another tick value, it is left out, for example where the axes start or when an axis is seen end-on. Two titles that would meet are moved apart.
- Fixed axis titles being cut off on 3D trajectories on the comparison screen, in HTML reports and on their saved images, when an axis ends outside the view. The title now stays at the edge of the view, as in Visualize. The view itself is not changed.
- Fixed time-series graphs on the comparison screen keeping the detail they were first drawn with when zoomed in. They now fetch the data again for the zoomed range, as in Visualize, so short peaks show up.
- Fixed graphs with two units placing them on the left and right axes in a different order on the comparison screen and in HTML reports than in Visualize. The unit chosen first is now on the left everywhere, and reports follow the axis layout set in Visualize.
- Fixed HTML reports drawing a Signal in the same color in every graph when it had different colors in different graphs. Each graph now keeps its own colors.
- Fixed markers in HTML reports showing values after the end of the data, outside the Clip, or invalid values. They now show values the same way the comparison screen does.
- Fixed trajectories on the comparison screen and in HTML reports missing the two-point measurement that Visualize has.
- Fixed trajectories with a single series showing values without unit conversion on the comparison screen and in HTML reports.
- Fixed trajectories and time axes of Clips on the comparison screen being drawn beyond the Clip's range.
- Fixed lines disappearing from graphs and swimlanes after a Signal's 2,000th break (a gap in reception or an invalid value) when gaps are not connected. Every break is now kept.
- Fixed automatic column widths in the RAW log and Table being measured on a sample of 300 rows, which could cut off long content. Widths now come from all rows, measured in the background.
- Fixed Plugin values in the CONTENT column of the RAW log appearing only for the last 5,000 frames. They now appear for every frame.
- Fixed BLF files silently dropping error frames, overload frames and other objects SigMixa does not read. They are now reported in the diagnostics. Remote frames are told apart from data frames, and objects outside containers are read too.
- Fixed IEEE floating-point Signals (SIG_VALTYPE_ in DBC files) being read as integers, which gave wrong values. They are now imported from DBC files, can be set in frame definitions and are written back on DBC export.
- Fixed SigMixa running out of memory and stopping partway through opening logs of a few million frames or more. Frames and Signal values are now kept in compact arrays. In testing, a log of 50 million frames opened using about 9 GB of memory. Saved projects and .mixa files are unchanged.
- Fixed reading a log slowing down sharply, with screens pausing, while Visualize, the RAW log or Table was open. Screens now refresh less often when refreshing takes longer, and graphs keep growing while the log is read.
- Fixed keyword searches in the RAW log freezing VS Code on large logs. Matches appear as they are found while the rest of the log is searched in the background.
- Fixed the Trace freezing VS Code while it prepared a large log the first time. It is now prepared in the background.
- Made reading ASC logs, decoding, drawing a whole large log in Visualize and automatic column widths faster. The results are the same as before.

## 2.3.0 - 2026-10-31

- Time-series graphs can now show lanes: a strip for each Signal below the graph, on the same time axis. Each lane shows only the shape of its Signal, scaled to the time span on screen, so a change stands out even when it looks flat on the graph. Read the values on the graph above.
- Click the round button at the lower left of a graph to open or close its lanes. You can hover, click, drag and scroll on the lanes just as on the graph.
- Lanes are also available on the comparison screen and in HTML reports, and open lanes appear in saved images.

## 2.2.1 - 2026-10-30

- Times can be shown as the recorded date and time ([#1](https://github.com/tronics25/sigmixa/issues/1)). BLF logs showed raw Unix epoch seconds such as 1735654183.491113, and ASC logs seconds from the start. Both now show the time of day in the RAW Log, Table, Trace and graphs, and copies and Signal CSV exports hold the full date and time (2024-12-31 14:09:43.491113). Right-click the TIME heading of the RAW Log or Table to switch to seconds from the start. The start is read from the BLF file header and the ASC `date` line; a log that does not record it is shown in seconds as before. No time zone is converted: BLF and ASC record none.
- External CSV import asks how the CSV's times are written: date and time, elapsed from the start, or Unix time (with a unit for numbers), so they line up with the log. CSV files added by earlier versions are read as before.

## 2.2.0 - 2026-10-25

- Analysis Groups pane: the + and Open CAN Log buttons at the top act where the selection is, as in the Explorer: inside a selected group or folder; for a selected log or Clip, inside the group or folder its row is shown in (for a log added to a group, that group); and on the top level of the workspace when nothing is selected, for example after clicking empty space in the pane. In 2.1.0 they always acted on the top level.
- Analysis Groups pane: right-clicking a log or Clip also offers Add Analysis Group, Open CAN Log and Paste Logs, and dropping logs on a log or Clip adds them to the group or folder its row is shown in. Dropping on a Clip failed before.
- Analysis Groups pane: a group you add is selected and scrolled into view.
- Analysis Groups pane: ⌘C / Ctrl+C copies the paths of the selected logs, and ⌘V / Ctrl+V pastes them into the group or folder of the selection.
- Analysis Groups pane: Delete (⌘⌫ on macOS), ⌘C and ⌘V no longer act on the tree while you type in its filter box.
- Fixed deleting logs and Clips together asking twice, where cancelling one dialog still ran the other. One confirmation now covers the whole selection, and Cancel changes nothing, including links to added logs, which were removed before even when the trash was cancelled.
- Fixed the 3D trajectory's camera buttons mirroring the view: the same data at the same angle could look mirrored or not depending on the last button pressed. The buttons now only move the camera. A view saved mirrored by an earlier version opens unmirrored.
- The 3D camera buttons are now **X**, **Y** and **Z** (formerly Top, Front and Side) and look along that axis from its + side, with the − side going away.
- 3D trajectories have a new **Coordinate system** setting: Right-handed (default) or Left-handed, for axes such as X forward, Y right and Z up. It applies to every view of the graph, to the comparison screen and to exported images and reports; when Left-handed, a sideways drag still turns the view in the direction you drag. If your data looked right with Top, Front and Side before, choose Left-handed.
- **X**, **Y**, **Z** and **Reset view** fit the whole trajectory to the view, using its full width and height, also for data far from the origin. The fit follows when the view is resized or a series is added, until you zoom, pan or rotate. Zooming in now goes up to 10,000× (before, 200×), also on the comparison screen, so that long, thin data can fill the view. A camera saved by an earlier version keeps its angle, but its size and position can differ, because the scale now follows the data instead of axis ranges that include the origin; for data far from the origin it can look much larger.
- Fixed the Table showing “No events were found for the selected Signals.” with no Signal checked. This happened when the saved choice held only Signals the current list lacks, such as deleted or renamed ones. The Table, Visualize graphs and comparison graphs now count only the Signals shown checked and ask you to select Signals; the saved choice is kept, so those Signals are checked again if they come back.
- Fixed axis labels with rounding noise, such as 0.6000000000000001, on graphs, comparison graphs and HTML reports. Tick values are now exact decimals.

## 2.1.0 - 2026-10-17

- Graphs and trajectories of long logs miss fewer short peaks and dips when they are drawn with fewer points: each stretch keeps its first, lowest, highest and last sample (before, samples were taken at even spacing).
- HTML reports hold every sample and every table row. The data is packed without loss, which makes the file smaller (how much depends on the data), and rebuilt exactly when the report opens. The choice between Standard (thinned to 20,000 points and rows) and All samples is no longer asked.
- HTML report: the table now holds every Signal the report shows, including the Signals of the graphs and trajectories and those from external CSV files, not only the ones chosen in the Table. Its columns follow the order of the Table, and a Signal the log has no data of is marked instead of looking like data.
- Fixed the + and Open CAN Log buttons at the top of the Analysis Groups pane acting inside the selected group even when the pane was not in use. They now always act on the top level of the workspace; to add a group or open a log inside a group, use the buttons on the group's row or its right-click menu. Likewise, the Frame Definitions pane's + and Export buttons no longer depend on the selected Frame.
- Frame definitions: ⌘Z / Ctrl+Z undoes edits, such as a deleted Signal, and ⇧⌘Z / Ctrl+Y redoes them. Inside a text box, ⌘Z undoes typing as usual.
- ⌘F / Ctrl+F moves to the search box of a log or comparison; pages without one (Frame definitions, Plugin settings) open VS Code's find bar.
- Frame Definitions and Plugins panes: select several items, press Delete (⌘⌫ on macOS) to delete Frames or unregister Plugins, and F2 to rename a Frame. Opening an item from these panes keeps the focus in the pane, as in the Explorer.
- Breadcrumbs: every step above the current page is a link. A group's or a Frame's page links to the Frame definitions of the workspace and of each group above; a Clip links to its whole log. The workspace now has its own Frame definitions page, like a group. The log page no longer repeats the location under VS Code's own breadcrumb.
- VS Code's breadcrumb shows a Clip as its place, log and Clip (brake-analysis › road-test.asc › Stop 1), and a log added to a group under that group, instead of the full path from the root of the disk.

## 2.0.1 - 2026-10-12

- Fixed Signal values of two CAN IDs being mixed: a Frame that a group overrides and the definition it overrides must stay on the same CAN ID, and saving a change that separates them is now refused with the reason.
- Fixed Clips of a copied group folder being changed or deleted together with the Clips they were copied from. A Clip is now identified by its log together with its ID, so the original and the copy are separate Clips and nothing is renamed.
- Fixed a link to a log outside the workspace being lost when it was the only thing set up in the workspace.
- Fixed a group's links to logs and CSV files outside it pointing elsewhere after the group's folder was moved to another depth.
- HTML report: a table row now shows its own value label where the same value has different labels over time.
- HTML report: the time shift of a target steps the same way as on the comparison screen, also to before its first sample.

## 2.0.0 - 2026-10-12

- **Analysis groups.** Several logs can now share graph views and the Frame definitions of one analysis. A group is a folder with a `.sigmixa` folder: it applies its Frame definitions and view settings to every log in it, on top of the workspace's definitions; groups can be nested. Logs from elsewhere can be added to a group and appear there as well as where they are, using the definitions of the place they are opened from. Copy a group's folder to share it. 1.x workspaces open unchanged.
- **Managing logs from the sidebar.** Right-click a log to open, rename or move it to the trash, or to copy its path; rename Clips, groups and folders; remove a group while keeping its folder and logs. F2 renames and Delete deletes the selected item. Drag logs onto a group or folder, open them from there, or paste log files copied in Finder or File Explorer, to add them as links, move them or copy them.
- **Group Frame definitions.** Override a Frame of the workspace or of a group above for one group (starting from the definition above), and promote definitions one level up with per-CAN-ID conflict choices.
- **Visualize.** Any number of graph and 2D/3D trajectory views in one tab, sharing one time position and one time axis: zooming or scrolling any graph moves them all, and zoom, the selected range and Clip creation are at the top of the tab. A trajectory can draw several XYZ series at once.
- **Signal lists.** The lists that choose Signals for graphs, tables and trajectories show the Signals the log contains instead of every defined Signal. Where view settings are shared in a group, a filter button beside the search box lists the others too.
- **Trace.** Every CAN ID's latest values at the time position, with receive count, intervals, an optional expected period per Frame and its deviation, pinned rows and RAW/decoded display.
- **Comparison.** Whole logs can be compared, not only Clips: select logs and Clips in the sidebar and compare them together, shifting each target in either direction by drag, wheel or ◀/▶. All graphs of a comparison share one time axis.
- **Clips.** Create a Clip from a graph's time range or from selected Table rows. A Clip is a named time range that follows its log: it is listed wherever the log is shown and opens with that place's Frame definitions and view settings. The log's graphs mark each Clip's range; click its name to open the Clip, drag either end to change the range, or type an exact range from the sidebar.
- **HTML report.** Export views as one interactive, offline HTML file. The report of a log marks its Clips.
- **Frame definition tables.** Signals can be entered with the keyboard alone, as in a spreadsheet: arrow keys, Enter and Tab move between cells, Esc restores a cell, Ctrl+D (⌘D) copies the cell above, and cells copied in a spreadsheet can be pasted. A new Signal starts from the one above it.
- **Legend emphasis.** Hovering a legend entry emphasizes its line and values.
- **Quieter interface.** Fewer notifications and hover texts: results that are visible on screen are no longer announced, and tooltips name the action instead of explaining it. Export uses the familiar “out of the tray” icon.
- **Plugins.** Output samples may carry a value label. The sample adds a stateful request/response Plugin.
- **Sample workspace.** Reorganised by feature: `sigmixa-basic` (decoding, Plugins, time series, trace), `brake-analysis/` (analysis groups and Clips) and `parking-drive/` (3D and 2D trajectories).

## 1.0.1 - 2026-09-21

- Restored the Version, Installs, and Rating badges after the previous Marketplace badge endpoints were retired.
- Improved Marketplace banner contrast by using light text on the dark SigMixa banner color.

## 1.0.0 - 2026-09-21

- Completed the initial SigMixa feature set for offline CAN and CAN FD analysis in VS Code.
- Added compact CAN ID, channel, direction and Timestamp indexes for large logs. Filter caches now retain compact Frame ordinals instead of duplicate object references.
- Added differential Signal reanalysis: editing an unbound Frame definition decodes only its affected CAN IDs and atomically replaces those results while preserving unrelated Signals, Plugins and External CSV data. Stateful Plugin, Binding and External CSV changes safely fall back to a full rebuild.
- Finalized the transparent, theme-independent SigMixa wordmark and Marketplace icon.
- Expanded Marketplace metadata and refreshed the README with badges and a real VS Code workflow video covering Frame definition, chart inspection, Clips, comparison and 3D Trajectory.
- Corrected the bundled Codicons attribution and license notices.

## 0.11.0 - 2026-09-16

- Replaced the SigMixa wordmark, Marketplace icon and Activity Bar icon with the new hexagonal signal design.
- Matched Time Series and Clip Comparison value-label borders to each plotted line's color and solid/dashed pattern, including pinned markers.
- Made hover values follow the rendered line smoothly with synchronous interpolation, while fixed markers still snap to full-resolution measured samples.
- Consolidated Time Series navigation into one contextual row: selecting a range replaces the ordinary zoom controls with CAN Timestamp edge adjustment, zoom-to-range, Clip creation, and clear actions.
- Expanded Clip Comparison alignment controls with press-and-hold stepping, wheel scrubbing, live drag adjustment, and nearest-CAN-Timestamp snapping on release.
- Standardized press-and-hold repetition across zoom, pan, selected-range edge and Clip-alignment controls, and compacted contextual range and reset actions without adding permanent labels.
- Added true vector SVG export alongside PNG for Time Series, Clip Comparison and Trajectory without adding another permanent toolbar control.
- Removed redundant L/R badges from on-screen and exported chart legends while preserving left/right Y-axis layout behavior.
- Reorganized Time Series, Clip Comparison and Trajectory toolbars into persistent analysis controls and compact right-aligned icon actions with localized tooltips and accessible names.
- Kept marker-clear actions in a stable toolbar position and toned them down as disabled until a marker exists.
- Signal Table highlights changed cells by relative numeric change, named-state transitions and discrete recovery indicators, without altering exported values.
- Added Frame / Unit system grouping to Signal lists in Time Series, Table and Clip Comparison, with selection counts and preserved source actions.
- Made Frame Definition names and expressions responsive while keeping numeric and selection columns compact; narrow layouts scroll within the table, and numeric detail controls no longer stretch with the preview.
- Added clickable Derived Signal dependency diagrams with upstream traversal and unresolved-reference indicators.
- Added DBC Signal value-label (`VAL_`) import/export and per-Signal label editing. State labels follow original RAW integers through decoding and appear beside numeric values in RAW Log, Table, Time Series and Clip Comparison; calculations and CSV values remain numeric.
- RAW Log decoded values now reveal their source bytes and exact bit masks on hover or keyboard focus, without adding permanent panels.
- Signal Table column headers and Signal selection now highlight together; Trajectory axis selectors use the matching axis colors.
- Linked Frame Signal rows and Bit Layout on hover, keyboard focus and selection, with stable Signal colors and MSB/LSB indicators. Editor focus follows Signal identity across redraws.
- Simplified Frame Definition controls and added inline linear-interpolation and filter previews in expandable Derived Signal definitions. Lookup edits preserve row order.
- Linked Time Series and Clip Comparison legends and Signal lists to the corresponding plotted lines.
- Enabled negative Scale in Frame definitions and DBC import/export, including correct exported minimum/maximum bounds.

- Scale now selects arithmetic automatically: power-of-two values shift integer RAW before Offset; other values such as `0.01` retain fractional values. Direct Signal conversion uses exact integer/rational arithmetic until final numeric output, without blanket fractional truncation or an additional Frame setting.
- Time Series and Clip Comparison hover labels and pinned markers now inspect nearest original samples instead of interpolating the reduced plot. Reference lines snap to original sample timestamps, shown below the graph. Value labels omit matching timestamps and show compact signed offsets such as `@-3ms` only for asynchronous samples. Sample dots use their actual positions; gap connection remains a drawing-only option.
- Coalesced measurement requests keep rapid cursor movement bounded, and PNG export waits for pinned-marker measurements.
- Refreshed the README and user documentation, and expanded the single sample workspace with value-label and Multiplexing scenarios for stable release.

## 0.10.0

- Added persistent Clips with scoped RAW Log, Table, Time Series and Trajectory views, source navigation, deletion and multi-Clip comparison.
- Added Signal selection and CAN Timestamp alignment to Clip comparison, plus exact hover values and multiple removable capture markers in both chart views.
- Improved large-log responsiveness with virtualized views, bounded series payloads and indexed Clip alignment navigation.
- Added standard RAW Log row selection, Excel-compatible HTML/TSV clipboard copy and opening selected rows in a VS Code text editor.
- Completed RAW Log usability with accurate filtered-result counts and empty states, unloaded-row range selection, selection/copy feedback, sticky identity columns, keyboard navigation, viewport-aware column growth and display-mode-aware keyword matching.
- Completed Signal Table usability with explicit loading and empty states, resizable Signal selection, group-aware search, result-scoped bulk actions, reorderable columns, multi-row selection, Excel-compatible copy and opening rows in a text editor.
- Simplified Signal Table sizing with automatic content and viewport fitting, responsive resizing and double-click content sizing instead of manual sizing buttons.
- Fixed Clip-range table caching, stale decoded search results after Plugin reload and silent view-setting save failures.
- Cleaned binary floating-point tails from exported CSV Timestamps and Signal values while preserving useful precision.
- Unified RAW Log filtering into one keyword field with a VS Code-style regular-expression toggle and removable active-filter chips, added RAW/Decoded CONTENT modes with RAW fallback for undecoded Frames, replaced manual column-sizing actions with automatic initial sizing and double-click fitting, and improved filter validation, empty-state actions, responsive toolbars, Signal selector state retention, localization and keyboard accessibility.
- Refined Time Series and Clip Comparison with broad engineering-unit conversion and notation aliases, stable physical-quantity ordering independent of Signal selection order, paired left/right Y axes for up to two unit families per graph, visible/whole-file/manual Y-axis ranges with optional zero inclusion, gap-connection controls backed by pre-downsampling discontinuity detection, exact sample-time offsets in hover and marker values, per-graph expanding legends, fixed-height scrollable graph panels, clearer loading states, stable zoom during Signal changes, smoother wheel and trackpad navigation, CAN Timestamp-snapped Clip ranges, collision-aware capture markers and screen-size-independent PNG export.
- Added drag-and-drop graph composition, timestamp/value labels and fixed-resolution image export to Time Series and Clip Comparison.
- Improved Trajectory with X-forward/Y-right/Z-up camera presets, correctly inverted axes and grid values, optional data points and gap connection, coordinate inspection, two-point measurements and fixed-resolution PNG export.
- Replaced all five workflow screenshots and added a Clip Comparison screenshot; refreshed the README for the new analysis workflows.

## 0.9.1

- Renamed the Derived Signal Lookup Table type to Linear interpolation and removed the redundant single-option interpolation selector.

## 0.9.0

- Added CAN Frame multiplexing with per-Signal activation values and ranges, DBC import/export, and Multiplexer-aware decoding and bit-layout previews.
- Added English and Japanese UI localization based on the Visual Studio Code display language.
- Made Frame Definition changes apply automatically while preserving scroll position and sorting Signals by Byte and Bit when reopening the page.
- Improved Signal selection stability so Table and Time Series checkbox changes no longer jump to the top.
- Promoted BLF import from experimental status after validation with python-can fixtures and CANalyzer captures.

## 0.8.1

- Added Marketplace screenshots for Frame Definition, RAW Log, Signal Table, Time Series and 3D Trajectory workflows.
- Updated the Trajectory screenshot showcase to use synchronized vehicle Position X, Y and Z Signals.
- Excluded workspace-specific `.sigmixa` settings from packaged extensions.

## 0.8.0

- Added DBC import/export for Frame and Signal definitions, including Intel/Motorola byte order, signedness, Scale/Offset, limits, units and extended CAN IDs.
- Improved BLF compatibility using python-can fixtures and CANalyzer captures, including base-header LogContainers, cross-container objects, padding, file start timestamps and CAN FD 64-byte records.

## 0.7.0 (Pre-Release)

- Renamed the extension and workspace experience to SigMixa.
- Unified commands, Views, project settings and Plugin SDK names under SigMixa.
- Added virtual RAW Log, Signal Table, Time Series, and Trajectory views.
- Added frame-local Expression, Lookup Table, and Filter derived Signals.
- Added External CSV Signals and stateful Plugins.
- Added incremental ASC and BLF input.
