# SigMixa User Guide

SigMixa analyzes CAN captures locally inside Visual Studio Code. A typical workflow:

1. Open the folder that holds your logs.
2. Define Frames, or import them from DBC.
3. Open a log and inspect it in **RAW Log**, **Table** and **Visualize**.
4. Cut out the intervals you care about as Clips, then compare logs and Clips.
5. Group logs that share an analysis, so they share definitions and views.

To try every step with prepared data, open the [sample workspace](../sample/README.md).

## 1. Workspace, analysis groups and logs

Open the folder that contains your logs, then select the SigMixa icon in the Activity Bar. The sidebar has three panes:

- **ANALYSIS GROUPS** shows the workspace as it is on disk: analysis groups, folders, logs and each log's Clips.
- **FRAME DEFINITIONS** holds the workspace's definitions, which every log uses.
- **PLUGINS** lists registered Plugins.

### Analysis groups

An analysis group bundles Frame definitions and view settings for one thing you analyse, such as brake behaviour. It applies them to every log it holds.

- **A group is a folder that contains a `.sigmixa` folder.** The workspace itself is the top level: its definitions apply to every log.
- **Create a group:** use **Add Analysis Group** (a new folder), or **Make Folder an Analysis Group** on an existing folder in the pane or in the Explorer.
- **Which logs a group holds:** a log belongs to the nearest group above it on disk.
- **Definitions build up level by level.** A group's own Frame definitions override the ones above it that have the same CAN ID, or the same PGN, destination and source address. Everything else comes from the levels above.
- **Open CAN Log** on a group or folder opens logs from anywhere, even outside the workspace. For a log that is not in that place yet, you choose how it gets there: **Add as a link**, **Move** or **Copy** (see below); then it opens there. **Open CAN Log** in the pane's title bar does the same for the workspace itself; a log already in the workspace just opens.
- **Use a log in more than one analysis.** A log added as a link stays where it is and also appears in the group, like a shortcut. Opened from the group, it uses that group's definitions and views; opened from its own place, it uses that place's. **Remove from This Group** takes it off the group's list without touching the file.
- **Every path inside `.sigmixa` is relative to its folder.** To share or back up a group, copy its folder.
- **Move, copy or link logs.** Drag logs onto a group or folder (from this pane, from the Explorer, or from Finder or File Explorer), or use **Move or Copy…**, then choose: **Add as a link** (the file stays and is also shown in the destination group), **Move** (the file goes to the destination folder, with its Clips, view settings and links) or **Copy** (the file is copied with its Clips, and the copy uses the destination group's settings). Nothing is overwritten. What cannot be done is reported and left as it is: a link cannot be moved (move the log where it is), a Clip cannot be moved (it follows its log, so move the log), and a log that is not found cannot be moved, copied or linked. Log files copied in Finder or File Explorer can also be pasted: select a group or folder and press ⌘V / Ctrl+V, or choose **Paste Logs**.
- **Right-click an item to manage it.** Logs can be opened, renamed, moved to the trash and have their path copied; Clips can be opened, renamed and deleted; groups and folders can be renamed, and **Remove Analysis Group** turns a group back into a plain folder, keeping its logs. F2 renames the selected item and Delete (⌘⌫ on macOS) deletes it. Renaming keeps Clips, view settings and references from other groups; moving a log to the trash also deletes its Clips and view settings, after a confirmation.

Each level stores its settings in its own `.sigmixa/project.json`. Workspaces from SigMixa 1.x load as the workspace level.

Logs are ASC or BLF files with Classic CAN or CAN FD records, CSV files of measured values, or ASAM MDF files: MF4 with CAN bus logging (e.g. [CANedge](https://www.csselectronics.com/products/can-bus-data-logger-4g-lte-canedge3-gnss) logs) and measured signals, and MDF 3 with measured signals. CANedge compressed logs (`.MFC`) open as MF4 logs: SigMixa expands each one to a temporary MF4 file while it is open and removes it when the log is closed. Encrypted CANedge logs (`.MFE`) cannot be opened. Measured signals are listed under **MF4 ·** (or **MDF ·**) and their channel group, next to the Signals decoded from CAN; members of structures and elements of arrays are listed under their structure or array. Parsing progress, cancellation and diagnostics appear in the log view.

## 2. Define Frames and Signals

Use **FRAME DEFINITIONS → +** to register a Frame, or use the database button to import a DBC file. CAN IDs use hexadecimal text:

- `123` is a standard 11-bit ID.
- IDs longer than three hexadecimal digits are extended automatically.
- Add `x` to a short ID that must be extended, such as `5A0x`.

The icon of each Frame in the list shows its kind: an outlined hexagon for Standard, a filled one with a plus for Extended, and three hexagons for PGN. The Frame editor uses the same icons and colors. Beside the name are the Frame's tags: tags of your own and its sending nodes. Right-click one or more selected Frames to add or remove tags in the menu, or edit them at the top of the Frame editor: ✕ removes a tag, and **＋** opens a box where Enter adds one. Search by name or ID above the list, and use **…** to filter by kind, network, sending node or tag. Tags are exported to DBC files as the Frame attribute `SigMixaTags`.

To define Frames for one analysis only, open **Group Frame Definitions** on a group. **+ Add Frame** on a CAN ID that a level above already defines starts from that definition.

The group's list shows how each Frame relates to the level above: new, or overriding. **↑ Promote** moves selected definitions one level up. If a CAN ID conflicts there, you choose for each one whether to override it or keep the definition above.

To override a Frame, enter its CAN ID, or its PGN, receiving node and source addresses, in a Frame of the group and confirm the question. The group's Frame starts as a copy of the one above; Signals it already has are kept, and its name becomes that of the Frame above. Its ID, source addresses, network and name are then those of the Frame above: they cannot be changed in the group, and follow when they change above. Its Signals and other settings are yours to change and do not follow. To stop overriding, delete the group's Frame. For another ID, select it on the group's page and use **Duplicate**.

The Frame editor saves valid definitions automatically. If it lists a problem, correct it to save the pending edits. The Signal tables can be filled in with the keyboard alone, as in a spreadsheet: ↑/↓ and Enter/Shift+Enter move within a column (Enter in the last row adds a row), Tab/Shift+Tab move along a row and on to the next one, Esc puts back the value a cell had, and ←/→ change the choice in a cell with choices. Hover, focus or select a Signal to highlight its bits, MSB and LSB in the layout. Double-click a column boundary to fit its contents. Cells copied in a spreadsheet can be pasted: they fill the table from the focused cell, across the columns as shown and down the rows, adding rows after the last one. A value a cell cannot take is left as it was and reported under the table. Ctrl+D (⌘D) copies the cell above.

For a directly decoded Signal, set Name, Unit, Byte, Bit, Length, signedness, byte order, Scale, Offset and optional Min/Max. Scale may be positive or negative. The value is RAW × Scale + Offset, rounded once at the end: a power-of-two Scale shifts RAW and keeps the shifted-out bits as the fraction (RAW 5 with Scale 0.5 is 2.5), and a decimal Scale uses exact rational arithmetic.

The card at the top holds what belongs to the Frame. **Sending node** offers the nodes of the common definitions, with their source address (SA) if they have one; tick one or more. On a CAN ID Frame, **New node…** adds one. On a PGN Frame, the sending node also decides which frames are decoded (see **J1939 PGN** below). **Comment** is as high as its text, up to ten lines.

A Signal's comment is in the **COMMENT** column. It shows one line; focus it to see and edit the whole text. The physical limits are in **MIN** and **MAX**, and the condition of a multiplexed Signal in **ACTIVE WHEN**.

The icon beside a Signal's name opens its value labels below the row; it is faded while there are none. Enter RAW integers and labels such as `0 = Off` and `1 = On`. Move between cells with the arrow keys or Tab. Enter on the last row adds a row. Paste two columns copied from a spreadsheet to enter several labels at once.

**Common Definitions**, at the top of **FRAME DEFINITIONS**, is one page with the cards **NETWORKS**, **NODES** and **VALUE TABLES**. Its tables work like the Signal table: edit cells directly, add a row at the bottom or with Enter in the last row, and paste spreadsheet rows starting at a cell. Valid changes save automatically. **NODES** has each node's name, comment and, on a J1939 network, its SA. In **VALUE TABLES**, click **VALUES** or press Enter or F2 on it to edit pairs such as `0:OFF, 1:ON`. Typing a comma at the end inserts the next unused RAW value. Use double quotes for a label containing a comma, quote or line break. Renaming a node or a value table updates its references. The counts in **FRAMES** and **SIGNALS** list where an item is used. Deleting an item in use asks first; a Signal that used a deleted value table keeps its labels as its own.

#### J1939 PGN

Choose **J1939 PGN** above the card to define a Frame by its PGN. It decodes the frames of that PGN with any priority, from its sending nodes:

- **Nodes with an SA**: the frames from the SAs those nodes have in **NODES**. With several nodes, any of them. Changing an SA in **NODES** takes effect at once.
- **A CAN ID with another SA than its node**: a DBC may contain such a Frame. Both SAs are ticked, such as `Engine (05), Engine (03)`, and the frames from both are decoded. Clear either one to leave its frames out. If another Frame of the same PGN and network has the node's SA, that SA stays with the other Frame and is not ticked here.
- **Enter SA…**: adds an SA from `00` to `FF` to this Frame, beside those already ticked. It does not change **NODES**. An SA you clear can be ticked again while the menu is open; later, enter it again.
- **Not specified**: the frames from any SA. In a DBC, this is a CAN ID whose SA is `FE`. A Frame that has only nodes without an SA decodes the frames from the SA in its CAN ID.

Frames of a PGN below `F000` also carry a destination address (DA), which **Receiving node** chooses:

- **Not specified**: the frames to any DA. In a DBC, this is a CAN ID whose DA is `00` or `FE`.
- **A node with an SA**, or **Enter DA…** from `00` to `FF`: only the frames to that DA. `FF` is only the frames sent to all nodes. When a node gets another SA in **NODES**, the DA follows.

You can also type both as the PGN: `1801` sets PGN `1800` and DA `01`, and the Frame is listed as `1800 DA 01`. DA `00` alone is exported to DBC files as the Frame attribute `SigMixaJ1939Destination`. From `F000`, the last two digits belong to the PGN and there is no receiving node.

A definition with exactly the received CAN ID comes first, then a PGN for its DA, then a PGN for any DA; among each of these, one from its sending nodes before one from any SA. Several Frames can share a PGN as long as their DAs or SAs differ.

#### Networks

A workspace has one or more networks, listed under **NETWORKS** in **Common Definitions**. Each has a name, its channels (**CH**), a protocol, a bus type, the encoding its DBC is written in and a comment. With one network, nothing needs to be set.

Add networks when one log holds several buses, or when a CAN ID means something else on each of them:

- **CH** takes channel numbers such as `1` or `1, 3`. Empty means all channels. A received Frame is looked up in the network that names its channel first, then in the networks for all channels.
- The same CAN ID or PGN can be defined once per network, as long as the two networks do not apply on the same channel. A change that would make two definitions apply at once is not saved, and the reason is shown in red. To swap the channels of two networks, change both rows: they are saved once the table is right.
- The protocols CAN and CANopen do not allow J1939 PGN Frames, and the bus type CAN does not allow CAN FD Frames. A choice that the network's Frames do not fit cannot be selected.
- A network that has Frames cannot be deleted, nor can the last one. The **FRAMES** count lists them.

With two or more networks, choose a Frame's network beside the **CAN ID** / **J1939 PGN** buttons of the Frame editor, or right-click the selected Frames in **FRAME DEFINITIONS**. The list shows each Frame's network as an outlined chip.

If the channels are connected differently in some logs, put those logs in an analysis group and enter the channels at the top of its **Group Frame Definitions**. An empty box uses the channels of the level above, shown in grey. Frames of a Plugin apply on every channel.

To use the same labels in several Signals, add a table under **VALUE TABLES** and choose it as the **Value table** in the Signal's value labels. Editing the table updates every Signal that uses it. **Do not use (own labels)** restores the Signal's previous labels. The numeric value remains available for calculations and CSV.

Enable Multiplexing on a Frame to show **ACTIVE WHEN**. One Signal is the `Multiplexer`; others are `Always`, a value such as `1`, or ranges such as `2-4`. Use the arrows above the layout to inspect each Multiplexer value.

A Frame may set an **expected period** and a **send mode**: periodic, on events, or periodic + events (as a DBC's `GenMsgSendType`). Left automatic, each log estimates the send mode and the base cycle from the frame's receive times. The trace shows how far each interval deviates from the expected period, or from the cycle found in the log (marked `≈`).

## 3. Add Derived Signals

Set the unit in the Derived Signal table’s **UNIT** column. Derived Signals are calculated from Signals of the same Frame:

- **Expression** combines Signals and earlier Derived Signals. Type `[` to choose a name.
- **Linear interpolation** maps one input through editable points and shows the resulting curve.
- **Filter** applies a Low-pass or Moving Average window and shows an example step response.

In the RAW Log's Decoded display, hover or focus a value to see how it was obtained:

- Direct Signals show their payload bits and the Scale/Offset conversion.
- Derived Signals show the expression and its input values, the interpolation points, or the filter settings and history used for that Frame.

Renaming a Signal or a Derived Signal also renames it in the Derived Signals of that Frame that use it: expressions, linear interpolation and filters. One undo restores the name and all of them. A name another Signal of the Frame already has is not followed.

Use **Signal flow** to see a Derived Signal's upstream dependencies and jump to a definition.

### E2E check

For a Frame protected by AUTOSAR End-to-End protection, open **E2E** below the byte layout and choose among P01, P02, P05, P11, P22, or **Counter only** for a plain alive counter. Choose the CRC Signal and the counter Signal; Signals named like a CRC or a counter, or at the profile's standard place, are chosen for you. Enter the Data ID in hexadecimal, or, for P02 and P22, the Data ID List of 16 values. P01 and P11 also take the Data ID mode. A setting the profile cannot use, such as an 8-bit CRC for P05, is listed under the editor.

Each log then checks every frame of the CAN ID, per channel, against the frame before it: the CRC, a counter that repeats, a counter that skips values, and a counter outside the profile's range. The first frame on a channel has no counter check. E2E settings are saved with the Frame definitions; DBC import and export do not carry them.

## 4. Inspect the RAW Log

The RAW Log handles large captures without slowing down. Narrow it with one search box: write a keyword, a regular expression between slashes (`/Door.*Lock/`), a condition (see **Conditions** below), or a keyword and a condition together.

- **Choose the content.** **RAW** displays the payload bytes. **Decoded** displays Signal values; a Frame with no definition shows its RAW bytes.
- **Filter with the form.** While the search box has focus, a form opens under it: direction, the kind of frame (decoded or not, E2E errors, bus events), channel, time and keyword, plus Signal conditions. What you choose is written into the box, for example `dir == Tx and ch == 1 and time >= 10 and [Speed] > 50 and "Door"`, and what you type fills the form. A condition the form cannot show, such as `time > 10` or one joined by `or` with a frame field, is edited in the box and applies as written.
- **Times.** The time fields are inclusive and show times as the table does. Type a time in any form: `10:00:00.123` is clock time on the measurement start's date, a number from 1e9 is Unix seconds, and any other number is seconds from the start. Changing how times are shown never changes what the box filters.
- **Bus events.** Error frames, overload frames and changes of the error state (Error Warning, Error Passive, Bus Off and back to Error Active) that an ASC, BLF or MF4 log records are shown among the frames at their time, errors in red. **Bus events** under the RAW Log lists them with the frame each error hit, the error (stuff, form, CRC…), the error counters (TEC, REC) and the frames just before and after on the same channel, as far as the log records them. Click one to see its row. Choose **Bus events** in the form to list them alone.
- **Find rows.** Press ⌘F / Ctrl+F, or click **Find** at the right end of the filter row, to open the find bar at the top right. It takes the same keywords and conditions as the search box, with the same form, but hides nothing: the current match is selected and scrolled into view, and every match is highlighted (the Signal's `Name = value`, the keyword, or the frame field's cell). **n / total** counts the matches, with `…` while a large log is still being searched. Move with ↑ / ↓, Enter / Shift+Enter or F3 / Shift+F3; the search wraps around at either end. Esc or × closes it. The search is not saved.
- **Select and copy rows.** Click or drag to select rows. Copy writes tab-separated values for spreadsheets. Right-click and choose **Open Row in Text Editor** to open the selected rows in a VS Code text editor.
- **Find E2E errors.** Choose **E2E errors** in the frame filter to show only frames that failed the E2E check. A failed frame has a red **E2E** mark beside its name; hover it to see what failed.
- **Check diagnostics.** Parser and decoding problems are counted and listed per kind, for example a Frame shorter than its definition.

## 5. Use the Table

The Table shows selected Signals at their original event timestamps.

- Select Signals by Frame or by unit system.
- **Show only the rows where a condition holds.** Write a condition in the box above the Table (see **Conditions** below); the count of all rows is shown beside it. The form under the box adds Signal rows and how long the condition must last. A Signal name alone, such as `[Brake Pressure]`, matches the rows where that Signal is received; it must be checked in the Signal list. CSV export writes the rows that match.
- **Find rows.** ⌘F / Ctrl+F opens the same find bar as in the RAW Log. In the Table it highlights the matching Signal or time cells.
- The Signal lists show the Signals the open log contains, plus any already chosen. When a log's view settings are **Shared in group**, the filter button beside the search box is lit while the list is narrowed; click it to also list and choose a Signal that only another log of the group has.
- Reorder columns by dragging their headers, and resize them.
- Copy rows or export CSV.
- Changed values are highlighted by how much they changed; state changes stand out on their own.
- Select a continuous range of rows and use **Create Clip from selection** to save it as a Clip.

## 6. Visualize: graphs, trajectories and the trace

**Visualize** holds any number of views, one below another: graphs, trajectories, frame timing, receive intervals, state timelines, and distribution and statistics. All views share one time position.

- **Add views.** Use **Add view** to add a view of any of these kinds. Each view has its own Signals and settings. A view shows its name and legend on one row; point at a view, or select it, to show its actions (settings, move up, duplicate, delete). Click the name to rename it. A graph none of whose Signals are in the log shrinks to one line.
- **Change a view's settings.** Click a view, or choose **Graph settings**, to open its settings beside the views: Signals, axes and display options.

### Graphs

- **Unit systems.** Compatible units are converted onto one axis. For example, km/h and m/s share one speed axis. When all Signals already use one unit, that unit is kept. A graph shows up to two unit systems on real-value axes; with more, choose normalized display, or let SigMixa split the extra unit systems into further graphs.
- **Gaps.** **Connect gaps** draws continuous lines between samples taken at different times or periods. It changes only the drawing, not the measured values. Turned off, a line is broken where reception broke off for the frame's send mode: where no frame came for 1.6 base cycles. A Signal of a frame sent on events is not broken. A Signal follows its frame, so a multiplexed Signal breaks only where the frame itself stopped, not between the frames of other multiplexer values. Measured Signals of MF4, MDF and CSV logs are judged from their own times.
- **Receive points.** Where values stand apart on the line (about 10 pixels from their neighbours), a dot marks each value where it was received. Where values are crowded together, only the line is drawn; zoom in to bring their dots out.
- **Values.** Hover to read values along the line. Click to pin a marker, which snaps to the original measured samples. A compact offset such as `@-3ms` marks a sample taken at a different time from the marker. Hover a legend entry to emphasize that Signal's line and values.
- **One time axis.** Every graph shows the same time span. Zoom with the buttons at the top right of Visualize, or zoom and scroll with the wheel on any graph: all graphs follow.
- **Time ranges.** Drag over a time range in any graph. The range belongs to the whole log, so its controls appear at the top right of Visualize: adjust its edges by CAN Timestamp, zoom to it, create a Clip from it, or clear it.
- **Vertical zoom.** Drag up or down over a graph to select a range of its values. The range is shown as a band with its top and bottom values on each Y axis; the button between them zooms that graph to the range. The other graphs and the time axis stay as they are. Once zoomed, the button returns the graph to its automatic range, and **Reset** returns every graph. A drag that moves more across than up or down selects time instead. The vertical zoom is not saved.
- **Bus events.** Each bus event of the log is a line across the graphs: red for errors, yellow for Error Warning. Point at a line to see what it is; click it to move the time position there.

### Trajectories

- **Series.** A trajectory is drawn by combining three (or two) values within a frame. One view can draw several series at once, for example four wheel positions, or a vehicle and an obstacle.
- **Camera.** **X**, **Y** and **Z** look along that axis from its + side, and **Reset view** returns to the default angle. They only move the camera, and fit the whole trajectory to the view; the fit follows when the view is resized or rotated until you zoom or pan. In 3D, drag to rotate and Shift+drag to pan; in 2D, drag to pan. Ctrl/Cmd+wheel zooms. The axes cover the data's own range, not always 0, and their values follow what is in view.
- **GNSS.** Set **Coordinates** to **GNSS** and choose latitude and longitude Signals of one frame; add an altitude Signal for 3D. The route is drawn in metres east and north, to scale, with a scale bar; **Z** looks at it from above, and in 3D the camera stays between level and straight above. Positions outside ±90° latitude or ±180° longitude are left out, and a ⚠ on the series' legend entry says how many. For CANedge logs decoded with the CAN9 DBC, its position, altitude and IMU validity flags decide which points are used.
- **Background map.** With GNSS, **Background map (OpenStreetMap)** in the drawing settings shows the route on a map: in 2D the map fills the plot, in 3D it lies on the ground under the lowest point of the route. It is off by default. The first time you turn it on, SigMixa asks before it downloads tiles, because the area you view is sent to OpenStreetMap; once you agree, it does not ask again. A view saved with the map on, such as one in a group someone shared with you, also asks before it downloads anything. Saved images and HTML reports carry the map's attribution.
- **Color, line and points.** Color a series by elapsed time, a Signal's value or state, point density or speed, and turn its line and data points on or off separately. Parts without a color value are gray. A route breaks where a multiplexed position Signal is not sent.
- **Coordinate system.** A 3D trajectory is right-handed by default. If your axes are left-handed, such as X forward, Y right and Z up, choose **Left-handed** in the drawing settings; every view is then shown mirrored, so the axes appear the way they are defined.
- **Inspection.** Show data points, inspect coordinates, or select two points to measure elapsed time, coordinate differences, straight distance, path length and average speed.

These views work like graphs: each has the same actions (save image, settings, move up, duplicate, delete), its Signals or CAN IDs are chosen in the graph settings from the same kind of list, and on the views with a time axis you drag to select a time range and click to clear it. The selected range is shown on every view.

### Frame timing and receive intervals

- **Frame timing.** One row per CAN ID shows when its frames were received, on the same time axis as the graphs. A Frame's name is written above its row. Each row shows the base cycle: the Frame's expected period, or, without one, the cycle found in the log (marked `≈`); a CAN ID sent on events is marked as an event. The hover box names the send mode, with "(estimated)" when it was read from the log. For a Frame sent periodic + events, the frames sent on events between the cycle frames have a dot. Zoomed out, a row shows how many frames each stretch of time has; zoom in to see single frames.
- **Gaps.** Where the time between two frames is more than 1.6 times the base cycle, the row marks the stretch without frames. The button beside the view's name counts these gaps; each click selects the next one as the time range, so its span shows on every graph and can be zoomed to with **Zoom to selected range**. The view keeps its zoom and moves only when the gap is not in it. Choose the CAN IDs to show in the graph settings.
- **E2E errors.** Frames that failed the E2E check have a red line on their row; hover it to see what failed. The **E2E errors** button beside the gap button counts them, and each click selects the next one as the time range.
- **Receive interval.** Choose CAN IDs in the graph settings to see the time between each one's frames as one point per frame; several CAN IDs are drawn one below another, each on its own scale. The period is a dashed line with a band of ±10 % around it; intervals too long for the plot are marked at its top with their value. The count, mean, minimum, maximum and standard deviation of the intervals in the time span shown are written beside the view's name, or, with several CAN IDs, above each one's plot.

### State timeline

- **States as bands.** One row per Signal shows each stretch of time the Signal keeps one value as a band, with the value label as the state's name (or the value, when it has no label). The state at the pointer, or at the time position, is written at the end of each row. Hover a band to see when it starts and ends and how long it lasts.
- **Signals.** A new view shows the log's Signals that have value labels; choose others in the graph settings. A Signal that changes too often to be read as states, such as a speed, is not drawn as bands.

### Distribution and statistics

- **For the time span shown.** One row per Signal shows how its values are spread, and their count, minimum, maximum, mean and standard deviation, over the time span the graphs show. Zoom or scroll a graph to count another span; the span is written beside the view's name. While a time range is selected, that range is counted instead, whatever the graphs show.
- **Reading a row.** The bars divide the Signal's whole value range in the log, so they keep their places when the time span changes. The line under the bars runs from the least to the greatest value in the span, and the dashed mark is the mean. The pointed mark is the Signal's value at the time position (or at the time under the pointer on a graph), so it moves along the bars while playing. Every sample counts alike. Hover a bar for its value range and its share of the samples.

### Condition search

Open **Condition search** at the top of Visualize to find intervals in the log.

- **Start and end.** Give a start condition and, optionally, an end condition, each with the same form under its box. Each result runs from the moment the start condition turns true to the first moment the end condition turns true after it, within a number of seconds if you set one. Without an end condition, a result lasts as long as the start condition holds.
- **Margin.** A margin is added before and after each result (1 second unless changed).
- **Results.** Results are listed with their start, end and duration, and marked on the time-series graphs as #1, #2, …. Click one to make it the selected time range.
- **Clips.** **Selected to Clip** makes a Clip of the selected result; **All to Clips** makes one Clip of each result, numbered, after asking once for their name.
- A search lists at most 10,000 results and says so when it stops there. Conditions are not saved.

### The trace

- **Values at the time position.** The trace below the views lists each CAN ID's latest values at the current time position: last time, age, receive count, intervals and the deviation from an expected period. A Frame that has stopped arriving is marked.
- **Playing and following.** Play, step or drag the time position; graphs and trajectories follow it.
- **Arranging rows.** Pin CAN IDs to keep them at the top. Switch rows between RAW and decoded. Right-click to choose columns. The **E2E** column counts the frames that failed the E2E check up to the time position, and shows `—` for a CAN ID without E2E settings.

### CSV logs

A CSV file of measured values opens as a log. Add it to an analysis group (or the workspace) with **Open CAN Log** or by dropping it there: unlike ASC and BLF files, CSV files in a folder are not listed by themselves. Its first row names the columns. The time column is the one named like a time (for example `Time`, `Timestamp` or `Time_ms`), otherwise the first column; its unit comes from its name (`_ms`, `[us]`, `(ns)`, otherwise seconds), and dates and times or Unix seconds are read as clock times. Every other column is a Signal, with the unit written in brackets after its name (`Speed [km/h]`). A column holding anything but numbers is reported as an error; an empty cell is a gap. The RAW log of a CSV log is empty; its Signals appear in Visualize, the Table and trajectories. To view a CSV log together with a CAN log, compare them on the comparison screen.

### Where view settings are saved

**View settings** chooses which settings a log shows: **This file** (its own) or **Shared in group**. Shared settings make every log of the group open with the same views, and a change made while they are shown applies to every log that shows them. A log keeps its own settings while it shows the group's: switching back to **This file** shows them as they were. A log that has no settings of its own yet starts from the view a new log opens with. Logs at the top of the workspace, outside any group's folder, form a group of their own.

Column widths are not saved: each time a log opens, every column of the RAW log, the Table and the Trace is fitted to its content.

### Export

Use **Export** to save the views as SVG or PNG, or as an HTML report. The report is a single file that works offline, with interactive graphs and tables. Choose **Standard** (data thinned evenly where there is a lot, and the report says what was thinned) or **All samples**. The report of a log also marks the log's Clips on its graphs, and includes the frame timing, receive interval, state timeline and distribution views after the graphs, on the same time axis. In the report these views have the same actions as its graphs (save image, settings, move up, duplicate, delete) and can be added with **Add view**. Their settings choose what they show from what the report holds: every CAN ID, the Signals with value labels, and, for a distribution view, the Signals of the report's graphs. A time range selected on a graph is what a distribution view counts. In a report, the statistics of a distribution view follow the time span in steps of 1/500 of the log (or Clip), and the view says which span they cover.

## 7. Conditions

The RAW Log, the Table and Visualize's condition search share one way of writing conditions.

### Naming Frames and Signals

Put the names of Frames and Signals in `[ ]`.

| Write | Meaning |
|---|---|
| `[Speed]` | Rows that carry a Signal named Speed, and rows of a Frame named Speed |
| `[EEC1]` | Rows of the Frame named EEC1 |
| `[EEC1].[Speed] > 50` | EEC1 rows where Speed is above 50 |
| `[EEC*]` | Every name that starts with EEC |
| `[EEC1(ch:1)]` | EEC1 received on channel 1 |

A Signal name that several Frames use is checked in all of them. To combine it with a Signal of another Frame, write which one is meant (see [Combining conditions](#combining-conditions)).

Options in `( )` after a Frame name narrow it further: `standard`, `extended`, `pgn`, `id:100`, `pgn:F004`, `sa:21`, `ch:1`, `dir:rx`, `tag:Engine`, `node:ECU1`. Separate several with commas; all of them must match. Write `*` for any name, for example `[*(pgn:F004)].[Speed] > 50`. `frame` or `signal` reads the name only as that. `id`, `pgn` and `sa` in `( )` are hexadecimal. `pgn:1801` is PGN `1800` to DA `01`; `pgn:1800` is to any DA.

Where a CAN ID is another Frame on each channel (see [Networks](#networks)), every channel is read by its own Frame.

### Comparing values

- **Comparisons.** `>` `>=` `<` `<=` `==` `!=`. Compare a Signal with a value label in quotes, for example `[Gear] == "D"`.
- **Changes.** `[Gear] changes` is true in the row that brings a value different from the one received just before.
- **Duration.** `[Speed] > 50 for 3s` is true where the condition has held for 3 seconds or more. `for` applies to the whole condition before it; use `( )` to apply it to a part.

### Fields of a row

| Write | Meaning |
|---|---|
| `id == 0x100` | CAN ID; decimal without `0x` |
| `ch == 1` | Channel |
| `dir == Rx` | Direction, `Rx` or `Tx` |
| `dlc == 8` | DLC |
| `data[0] & 0x80 != 0` | The top bit of the first data byte |
| `time >= 10 and time <= 20` | 10 to 20 seconds from the measurement start; a clock time such as `10:00:00` works too |
| `tag == "Engine"` | A tag of the Frame |
| `node == "ECU1"` | A transmitter node of the Frame |

`dlc` and `data[n]` work in the RAW Log and the Table.

### Combining conditions

| Write | Rows that stay |
|---|---|
| `[Speed] > 50 and [Gear] == "D"` | Rows of Speed or Gear where both hold at the same time |
| `[Speed] > 50 or [Gear] == "D"` | Speed rows above 50 and Gear rows with D |
| `not [EEC1]` | Every Frame but EEC1 |
| `[EEC1] and [Gear] == "D"` | EEC1 rows received while Gear is D |
| `frames and [Gear] == "D"` | Every Frame received while Gear is D |

**Signals of different Frames.** A row of the RAW Log or the Table is one received Frame (in a log of measured values, one record). A Signal that the row does not carry is read at its last received value, so it does not matter which Frame a Signal is in, nor in which order you write the conditions.

**Which rows are shown.** Where the condition holds, the rows that carry a Signal, or are of a Frame, that you named in `[ ]`. To choose others, add their name with `and`: `[EEC1]`, `[Speed]`, or `frames` for every Frame. A condition without values, such as `ch == 1`, shows every row that matches.

**The same Signal from several sources.** A name can stand for several sources: Frames that have a Signal of that name, a PGN sent from several source addresses, or a CAN ID received on several channels or in both directions.

- By itself, or with Signals that come in the same Frames, every source is searched, each by its own values: `[EEC1].[Speed] > 50 and [EEC1].[Torque] > 80`. So are the two sides of an `or` outside a `for`.
- With a Signal of another Frame, or with `frames` or `bus events`, write which source is meant: `[EEC1(sa:00)].[Speed] > 50 and [Gear] == 2`. Until you do, nothing is searched, and the message lists what you can write. Only the sources in the log count, so with one source the name is enough.
- Choose with the Frame name, `sa:00`, `node:ECU1`, `ch:1` or `dir:rx`. `ch == 1 and …` chooses the channel for the whole condition.

**Fields.** `id`, `ch`, `dir`, `tag` and `node` narrow both the rows and the values: `ch == 1 and [Gear] == "D"` looks only at the Gear of channel 1. `dlc`, `data[n]`, `time` and text narrow the rows only.

To see bus events such as error frames as well, write `(frames or bus events) and [Gear] == "D"` in the RAW Log.

### Finding intervals in Visualize

Condition search in Visualize finds stretches of time, not rows. `[Speed] > 50 and [Gear] == 2` finds where both hold at the same time. Names alone, such as `[EEC1]` or `frames`, choose rows and are not used there. For an interval that starts and ends on different conditions, give a start and an end condition. A name of several sources gives the intervals of each, and the start and the end count as combined: with Signals of different Frames, write which source is meant.

### Typing help

The box offers Signal names, then comparisons, and the values of `dir` and `ch`. Click a part of a condition to pick a different one. A condition that cannot be used turns the box red and says why. Put a Signal named like a SigMixa word, such as `tag`, `node` or `frames`, in brackets: `[tag] > 5`.

## 8. Clips and comparison

A Clip is a time range of a log: a name with a start and an end. It stores only a reference to the log and the range; the log itself is never copied or changed.

- **A Clip follows its log.** Wherever the log is shown, in its own folder and in every group it was added to, the same Clips are listed. Opened from a place, a Clip uses that place's Frame definitions and view settings, limited to its time range; it has no view settings of its own. Renaming or deleting a Clip applies everywhere.

- **When to use a Clip:** when one recording holds several trials, cut each out as a Clip. Keep separately recorded logs as files and put them in an analysis group.
- **Seeing Clips on the log:** when the log itself is open, each graph marks its Clips' time ranges with a faint band and, above the plot, a span marker with the Clip's name. Clips that overlap are shown on separate rows.
- **Creating Clips:** from a time range in a graph, or from selected Table rows. Clips appear under their log in **ANALYSIS GROUPS**. **Open Source Log** opens the log a Clip came from.
- **Changing a Clip's range:** on a graph of the log, drag the bar at either end of the Clip's span marker (Esc cancels the drag). For exact times, right-click the Clip in **ANALYSIS GROUPS** and choose **Change Range…**. An open Clip is reopened with its new range.

To compare, select two or more logs or Clips in **ANALYSIS GROUPS** and choose **Compare Selected Logs/Clips**. Logs and Clips can be mixed.

- **Shift in time.** Each target can be shifted either way, to line up an event. Drag its time shift, use the wheel (one CAN Timestamp per notch) or ◀/▶, and double-click to reset it to 0. The shift snaps to the target's own CAN Timestamps.
- **Line style.** Each target has its own line style in the graphs.
- **Signal lists.** Signals that only some targets have are listed separately.
- **One time axis.** As in Visualize, every graph of a comparison shows the same span of time. Zoom with **Zoom in**, **Zoom out** and **Reset** at the top, or with the wheel on any graph. Drag over a time range in any graph to select it on all of them; **Zoom to range** and **Clear** then appear at the top. A graph's own buttons appear on its top edge while the pointer is over it.
- **Saving.** Comparisons are not saved. Export them as SVG, PNG or an HTML report.

## 9. Import and export DBC

DBC import supports:

- Frame and Signal names, standard and extended CAN IDs
- Intel/Motorola byte order, signedness, Scale/Offset, Min/Max and units
- Multiplexing and direct `VAL_` value labels
- The cycle time (`GenMsgCycleTime`), as the Frame's expected period
- The send type (`GenMsgSendType`), as the Frame's send mode: cyclic types as periodic, spontaneous ones as on events, and those that are both as periodic + events

Files written in UTF-8, Shift_JIS or Windows-1252 are read. Nested multiplexing uses each Signal's direct selector. In **ACTIVE WHEN**, enter a value or range such as `1, 2-4`, a selector such as `[Mode] = 3`, or `Multiplexer [Mode] = 3` for a nested selector. A compound condition such as `[ValidPosition] == "ON" and [MUX] == 1` reads values from the same received frame. Export records compound conditions in the `SigMixaActiveWhen` attribute. CAN tools need support for this attribute to apply those conditions.

The first DBC goes into the workspace's own network when that has no Frames yet. After that, SigMixa asks whether to add a new network for the DBC or to import it into an existing one. If its CAN IDs are already defined, a new network can be given channels of its own, so that both definitions stay. A network that already exists keeps its settings. If a DBC names a protocol or bus type that its own Frames do not fit, the network becomes J1939 or CAN FD.

CAN IDs already defined on the same channels require confirmation before they are replaced. A replaced Frame keeps its own tags, and the DBC's tags are added up to 20; tags left out are listed in the **SigMixa DBC** output.

Attributes, receiving nodes, Signal groups, environment variables and independent Signals of an imported DBC are not shown. They are kept with the definitions, follow a renamed or deleted node or Signal, and are written back on export.

With two or more networks, exporting all Frames asks for a folder and writes one DBC per network, named after it and in its encoding. Each file has the nodes and value tables its Frames use, and those no Frame uses. Channels are not part of a DBC and are not written.

DBC export writes the same directly decoded Signal properties, the expected period, the send mode, and CAN FD information for CAN FD Frames. Derived Signals have no standard DBC representation, so SigMixa reports them and leaves them out. E2E settings are not written. Comments, attributes and named value tables are retained. Export writes the effective labels of a linked Signal as `VAL_`. The explicit workspace link is saved in the SigMixa project. Imported `VAL_` labels remain individual even when they match a named table.

## 10. Use Plugins safely

Plugins extend decoding with local CommonJS packages. Register a package from **PLUGINS → +**, then manage its enabled state, Frame bindings and settings. A Plugin may keep state across Frames, for example to pair requests with responses.

An analysis group can only use a Plugin that is registered and enabled with the same version and configuration; otherwise its logs open without that Plugin's decoding, and SigMixa says so.

Plugins execute locally in the VS Code Extension Host, so install only code you trust. See the [Plugin SDK](plugin-sdk.md).
