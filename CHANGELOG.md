# Change Log

## Unreleased

- A PGN Frame can be for one destination address. Below PGN F000, the Frame editor has a Receiving node menu beside Sending node: Not specified (any destination), a node with its address, or Enter DA…. Typing 1801 as the PGN sets PGN 1800 and destination 01, shown as "1800 DA 01".
- 1800 and 1800 DA 01 can both be defined. Frames to 01 use the one for 01, the others the one for any destination, so they are neither duplicates nor overrides of each other. DBC files keep the destination in the CAN ID; destination 00 alone, which a CAN ID cannot tell from any destination, is written as the Frame attribute SigMixaJ1939Destination.
- Overriding a Frame in an Analysis Group: entering the ID of a Frame above in the group's Frame editor (the same CAN ID on the same network, or the same PGN and source addresses) asks "Override the Frame “EEC1” above?" before anything is saved. Override starts from a copy of the Frame above, or keeps the Signals already defined and takes the name of the Frame above; Cancel puts the earlier ID back. For a PGN, Change SA keeps what was entered until another source address is chosen, which makes it a Frame of its own.
- In the Frame editor, an ID that another Frame already has is red only while that is so: not while another one is being typed, and not after the other Frame or the source address has changed, when what was entered is saved. While it overrides, its ID, sending addresses and name are fixed and its Signals are edited freely. When the ID, source addresses, network or name of the Frame above changes, the override follows, at every level below and also when that change is undone. Its Signals and other settings do not follow.
- A group's PGN Frame overrides by PGN and source address, whatever the priority. Where only some source addresses are the same, those use the group's Frame and the others the Frame above. The group's page shows it, such as "Overrides EEC1 (SA 00)".
- If the group already has another Frame with the new ID, the change above is not saved and the reason names the group. A group's Frame whose ID the Frame above gets later becomes an override with its name, and is as before once that change is undone. When the Frame above is deleted, the group's Frame stays as an independent one. Two Frames that apply in one group never share a Signal ID, so their values are never mixed.
- The group's Frame definitions page can duplicate a Frame, with the next free ID, and delete Frames. Deleting an override brings back the Frame above.

- FRAME DEFINITIONS shows each Frame as its ID and name ("F004  EEC1", "2A0  …"). The icon before it tells its kind by shape and color, from the Frame's own ID settings: Standard, Extended or PGN. Tags of your own and the sending nodes stand at the right edge, on the same line where they fit and else on a line below that Frame.
- The Frame editor starts with a CAN ID / J1939 PGN switch of its own. The other Frame settings are together in a card below it, slightly larger and in the color of the kind: Standard, Extended or PGN. The color, the icons and the word beside CAN ID follow the ID while you type it. Multiplexing is now at the right end.
- Search Frames by name or ID above the list. "…" opens filters by kind, sending node and tag: any of the chosen ones within a group, and all groups together. Closed, the chosen filters stay with a ✕ and the count, such as "2 of 6". Adding a Frame clears the search and the filters and shows it.
- Right-click Frames in the list to put tags on every selected Frame or take them off: the tags are in the menu itself, below its other items. The menu stays open while you do, many tags scroll inside it, and New Tag… at its end is typed in place. The Frame editor shows a Frame's own tags above its card: ✕ takes one off, and ＋ opens a box that offers the tags in use and adds one with Enter.
- Tags are saved in project.json and in DBC files as the Frame attribute SigMixaTags, separated by commas. A Frame has up to 20 tags of up to 40 characters. Changing tags does not analyze logs again. Replacing Frames by a DBC import keeps their tags and adds those of the DBC.
- The Frame definitions page of the workspace and of Analysis Groups has a TAGS column (below the name when narrow), and its CAN ID column is now ID with the icon of the kind, with the PGN for Frames matched by PGN.
- The selected item of right-click menus uses the theme's text color, so it can be read in light themes.
- In FRAME DEFINITIONS, F2 and Delete (⌘⌫ on macOS) act on the row in focus, together with the whole selection when it is part of it. They are keys of the list itself and are no longer in Keyboard Shortcuts.
- Signals of one name received with several CAN IDs of J1939 Frames are followed by their CAN ID, such as "Wheel-Based Vehicle Speed (18FEF100)", in graph legends and hover labels too, for one definition of any source as for a definition per source. A comparison tells them apart over all its logs. Other names stay as they are.
- In conditions, a Signal name that several frames have, such as `[Wheel-Based Vehicle Speed]`, now stands for all of them instead of being refused; so does a Frame name received with several CAN IDs. This applies to the RAW Log, the Table, their find bars, CSV export and Visualize's condition search. Signals that come in the same frame are always read from the same frame, so values of two sources are never mixed, and `not`, `changes` and `for` are decided per source. A row is listed by the values of its own frame. The suggestions and the form offer the name for all frames first, then each frame.
- Results of Visualize's condition search have a Frame column when the names stand for several frames. A start and its end are always of the same frames.
- New sample: `sample/j1939/`, a twin-engine truck whose engines send the same PGN, with one PGN left for you to register.

- Common Definitions is one page of three cards. NETWORK: protocol (ProtocolType: CAN, J1939, CANopen), bus type (BusType: CAN, CAN FD), the encoding DBC files are exported in (UTF-8, Shift_JIS, Windows-1252; it starts as the encoding the DBC was read in) and the comment. NODES: name, comment, and SA (source address, kept in the NmStationAddress node attribute) when the protocol is J1939; rename a node in its name cell and delete it with its trash button. VALUE TABLES: name, values on one line ("0:OFF, 1:ON" while edited) and the number of Signals using it; the row's arrow opens its RAW and LABEL rows.
- Common Definitions no longer shows attribute tables and definitions, the DBC version, environment variables or the category list; they are kept and exported unchanged. Independent Signals open from a value table's Signals.
- DBC export writes in the encoding chosen in Common Definitions. A character the encoding cannot hold stops the export and names the character.
- Attribute sections in Frame and Signal properties have an "+ Add attribute" button. It opens a row in place: type a name (the scope's unset attributes are suggested), then the value, with the default as a placeholder. A name not defined yet also asks for its type, and choices as "0:No, 1:Yes" for ENUM, and defines it. Enter or leaving the row adds it; Esc cancels; a name already set or not allowed is outlined with the reason.
- In Frame and Signal properties, an attribute's name opens its definition below it: type, MIN/MAX, default and choices. Leaving it saves the definition once it is complete; a field to correct, or a value already set elsewhere that would no longer fit, is shown with the reason. Esc closes it.
- Attribute CHOICES are shown on one line and edited as "0:Cyclic, 1:NotUsed", like value tables. An empty DEFAULT means no default. HEX attribute values are shown as 0x10. Environment variable access types are shown as Unrestricted / Read / Write / Read and write (the stored DBC value is unchanged).
- Removed the FRAME FORMATS summary, the node VARIABLES column, the environment variable RANGE column and initial-value slider, and the bit layout of independent Signals. Definition tables use the full width, and names and comments use the UI font.

- Align Common Definitions lists and selected details. Keep definition actions beside the selected name, size ENUM columns for the index and label, and place the value-table filter next to its table title.
- Keep rename and delete visible when selecting non-ENUM attributes and show the selected scope beside the attribute name.

- Keep keyboard focus when updating the frame bit preview and return it to the selected action when a definition rename or deletion is cancelled.

- Rename nodes and DBC attribute definitions from Common Definitions and update their references across workspace and group definitions. Deleting a definition shows how many references or assignments will be cleared.

- Signal tables and Common Definitions share keyboard navigation and spreadsheet limits. Confirming Japanese text does not move to another cell. Enter at the last matching value table adds a row even when later rows are hidden.

- Assign, edit or clear node relation attributes in the properties of Frames, Signals, independent Signals and environment variables. Assignments are saved with workspace definitions and included in full DBC exports.

- NAME columns in definition tables keep at least 160 pixels of editing space. Focusing VALUES keeps the column width stable. Navigate the inline editor with Enter, Tab and arrow keys, and copy complete cells or a Shift-click range for spreadsheets.

- Frame and Common Definitions tables use the same title height and text alignment, including when the title contains a search field.

- Definition tables share column-header menus, hover highlighting, and width controls. Click a row or focus its cell to select it. Add value tables at the bottom or paste table names and their value lists together.

- Value tables fit NAME to the longest table name and give the remaining width to VALUES. Scrollbars have their own space beside the row actions.

- Find value tables by name, RAW integer or label. Edit NAME and VALUES directly in one row per table. Typing a trailing comma inserts the next unused RAW integer and a colon. Paste two spreadsheet columns or open a referencing Signal from SIGNALS. Renaming a table updates its workspace references.
- Add or delete named value tables with their RAW and LABEL rows in Common Definitions. A table in use shows which Signals reference it when deletion is requested. Attribute headings stay visible on scroll, and fitted dropdown columns include native arrow widths.
- Definition tables keep text cells one row high and reserve space for dropdown arrows. Select an ENUM attribute to edit its indexed labels in the shared table.
- Common Definitions automatically saves valid edits and spreadsheet pastes. The Network attribute table shows types, defaults and editable overrides, with an entry point for defining a network attribute.

- Edit Common Definitions in their table cells, add definitions in the last row and paste multiple rows in one save. Definition tables share column fitting, keyboard navigation and compact uppercase column headers.

- Common Definitions, the Frame list and the Frame editor share page title styling. Common Definitions keeps category navigation beside the editor and supports search across categories. Inspect Frame formats, the Frames each node sends and the Signals it receives, attribute scopes, RAW label translations, and initial values within their configured ranges.
- Edit environment variables and independent Signals in Common Definitions, including labels and attributes. Independent Signals use the Frame editor’s Signal table, keyboard editing and properties pane. Copy a Signal into a Frame or include it in a full DBC export. Export counts include only actual CAN Frames.

- Create and edit DBC attribute definitions and their defaults in Common Definitions. New definitions are available when assigning attributes to matching objects and are included in DBC exports.

- Keep inherited J1939 Frame formats on DBC export and honor explicit Frame formats when the database default is CAN FD.

- Edit the network version, protocol, comments, node definitions and their assigned attributes in Common Definitions. Import and export shared definitions even in a workspace without CAN Frames.
- Linear interpolation points now share cell navigation, Enter-to-add and spreadsheet paste with value labels. Pasting into a lookup table updates its points in one edit.
- Create, edit or delete DBC Signal groups in Frame properties. Membership follows Signal renames and deletions, and empty groups survive DBC export.
- Clearing a Frame’s expected period or switching its send mode to automatic now survives DBC export when the imported database specifies a default.

- Fixed blank extension views during development when a new webview bundle was added while the F5 build task was already running. The task now reloads changes to its bundle configuration.

- Focusing a Signal cell opens its properties without moving keyboard focus. An icon marks Signals with value labels. Frame and Signal properties expose their comments, senders or receivers and DBC attributes. Edit Signal limits in the MIN and MAX table columns. Signal properties show the current multiplexing condition. Edit the condition in the ACTIVE WHEN column. Derived Signal units are edited in the UNIT column.
- Workspace value tables, individual Signal labels and linear interpolation points share editable table headers, cells, row actions and inline validation feedback with the same control styles in the editor and its properties pane.
- Edit individual Signal value labels in the Frame editor’s resizable settings pane. The Frame editor and Visualize use the same in-editor pane controls. The two-column grid supports keyboard navigation, adding a row with Enter and pasting a block from a spreadsheet.
- Open **Common Definitions** from the Frame Definitions tree to edit named workspace value tables. Each Signal can refer to a shared table and keeps its previous individual labels when linked. DBC export writes the effective Signal labels as `VAL_`.

- DBC import now keeps everything a DBC holds, and DBC export writes it back: the sending and receiving nodes of Frames and Signals, comments (`CM_`) of the network, nodes, Frames, Signals and environment variables, attributes of every kind with their definitions and defaults (`BA_DEF_`, `BA_DEF_DEF_`, `BA_`, and the node relation forms `BA_DEF_REL_` / `BA_REL_`), value tables (`VAL_TABLE_`), Signal groups (`SIG_GROUP_`), further senders (`BO_TX_BU_`), environment variables (`EV_`, `ENVVAR_DATA_`), Signals that no Frame sends (`VECTOR__INDEPENDENT_SIG_MSG`, which was reported as an invalid CAN ID before), the version, new symbols and bit timing. Statements SigMixa does not read, such as `SGTYPE_` or `CAT_DEF_`, are kept as written and exported again. Importing a DBC and exporting it gives a DBC with the same content.
- Names that a DBC cannot hold, such as Japanese names, are exported as ASCII names (the characters a DBC identifier cannot hold are dropped; `Frame_<ID>`, `Signal_<n>`, `Node_<n>` or `EnvVar_<n>` when none are left), and the original name is kept in the attribute `SigMixaOriginalName`. Importing such a DBC gives the original names back. Before, these names were exported with `_` for every such character.
- Long names written with `SystemSignalLongSymbol`, `SystemMessageLongSymbol`, `SystemNodeLongSymbol` or `SystemEnvVarLongSymbol` are imported in full. On export a name longer than 32 characters is shortened, with its full name in that attribute, as CANdb++ does.
- `VFrameFormat` is read: a CAN FD Frame of 8 bytes or less is now known as CAN FD, and `ExtendedCAN` marks a Frame extended even without the extended-ID flag.
- Decode and edit nested multiplexing with each Signal's direct selector. Compound ACTIVE WHEN conditions use values from the same received frame and round-trip through SigMixa's DBC attribute.
- Match J1939 Frames by PGN when no exact CAN ID definition applies. Raw Log, Trace and worker-thread decoding use the same rules.
- A J1939 Frame can match its PGN from one source address only, or from any source. A definition for the source is preferred; one PGN may have one definition for any source and one per source address. Priority is ignored.
- When one J1939 definition matches several CAN IDs in a log (EEC1 from two engines), each CAN ID gets Signals of its own: the Signal ID is followed by `@<CAN ID>`, so saved views keep them. Where one Frame name has several CAN IDs, the RAW Log and Trace show it as `EEC1 (0CF00421)`, and Signal lists, graphs and exports as `EngineSpeed (0CF00421)`. A frame with the definition's own CAN ID keeps its Signal IDs.
- Conditions can name a Signal by its Frame's CAN ID, as `[0CF00421].[EngineSpeed]`. A name several CAN IDs share is reported as ambiguous, and completion offers those Signals by CAN ID.
- DBC import reads a J1939 Frame's source from the `SigMixaJ1939Source` attribute (-1: any source); without it, Frames of one PGN from different sources each match their own source, and a single Frame matches any source. A DBC whose `ProtocolType` is J1939 makes its extended Frames J1939 unless their Frame format says otherwise. DBC export writes a Frame's source into its CAN ID, `SigMixaJ1939Source` for Frames of one source, and `ProtocolType` J1939 where none is given.
- The Frame editor's header starts with a choice: CAN ID, or J1939 PGN with **PGN** and **Source** (Any, a node with its source address, or an address typed in place). Choosing a node also makes it the sending node; a new J1939 Frame has priority 6 and any source (FE). The "Match by J1939 PGN" checkbox is gone from Properties. J1939 Frames are titled "PGN F004 EEC1" with their source.
- **＋** registers "New Frame" at once on the first free standard CAN ID from 100, with its CAN ID selected for typing; no questions are asked first. In a group, typing the ID of a Frame defined above into the still-empty new Frame starts it from that definition.
- When a Frame uses extended multiplexing, DBC export now writes `SG_MUL_VAL_` for each of its multiplexed Signals, so tools such as cantools find every Signal's multiplexer.
- Anything in a DBC that cannot be attached to what it refers to (such as a comment for an unknown Frame) is kept and listed in the diagnostics instead of being skipped.
- Importing a second DBC merges its nodes, attribute definitions, value tables and environment variables with those already imported, following the same **Replace** / **Skip duplicates** choice as for Frames.
- Exporting one Frame writes only the nodes, attribute definitions and value tables it uses.
- Changing a comment, attribute or node of a Frame does not decode the logs again.
- Large DBC files import faster: value labels were looked up in time growing with the square of the file size.
- Projects without DBC data are saved exactly as before.
- Fixed DBC export writing the previous definition when it was started right after editing a Frame or the Common Definitions. The file now always has the edit.

## 2.7.0 - 2026-12-13

- Open CANedge compressed logs (`.MFC`) like MF4 logs: in the editor, from **Open CAN Log**, and in analysis groups. SigMixa expands the log to a temporary MF4 file while it is open and removes the file when the log is closed. Encrypted CANedge logs (`.MFE`) are not supported; choosing one shows a message saying so.
- Draw GNSS routes as trajectories, in Visualize and on the comparison screen. Set **Coordinates** to **GNSS** and choose latitude and longitude Signals of one frame for a 2D route; add an altitude Signal for 3D. The route is drawn to scale in metres east and north, with a scale bar, and **Z** looks at it from above. In 3D the camera stays between level and straight above. Positions outside ±90° latitude or ±180° longitude are left out, and a ⚠ on the series' legend entry says how many. CANedge logs decoded with the CAN9 DBC use its position, altitude and IMU validity flags.
- Show an OpenStreetMap background under a GNSS route with **Background map (OpenStreetMap)** in the drawing settings. It is off by default. The first time you turn it on, SigMixa asks before it downloads map tiles, because the area you view is sent to OpenStreetMap. In 2D the map fills the plot; in 3D it lies on the ground under the route. Saved images and HTML reports carry the map's attribution.
- Trajectory axes now cover the data's own range instead of always reaching 0, so a route far from the origin, such as 56.00 to 56.01, gets a scale of its own. 2D trajectories can be zoomed and panned like 3D ones, and the axis values follow what is in view.
- Color a trajectory by elapsed time, a Signal's value or state, point density or speed, and turn its line and its data points on or off separately. Parts without a color value, or where a multiplexed color Signal is not sent, are drawn in gray, also in HTML reports. A route breaks where a multiplexed position Signal is not sent.
- Fixed power-of-two Scale values dropping the fraction: RAW 5 with Scale 0.5 now gives 2.5, not 2. The value is RAW × Scale + Offset, rounded once at the end.

## 2.6.0 - 2026-12-01

- Added **condition search**. Write a condition such as `[Engine].[Speed] > 3000 and [Gear] == "D"` to find the moments it holds. Name a Signal as `[Frame].[Signal]` (or `[Signal]` when only one Frame has that name), compare with `>` `>=` `<` `<=` `==` `!=`, test for a change with `changes`, combine with `and`, `or` and `not`, and add `for 3s` to require that it lasts. Frame fields such as `id`, `ch`, `dir`, `dlc`, `data[n]` and `time` can be used too. While you type, the box offers Signal names, comparisons and values, and a condition that cannot be used is marked with the reason. A form under the box builds the same condition without typing.
- The RAW log has one search box for a condition, a keyword or both. Its direction, frame, channel and time filters moved into the form under the box.
- The Table has a condition box above it and shows only the rows where the condition holds.
- Visualize has a **Condition search** panel. It lists each interval from a start condition to an optional end condition, marks the results on the graphs, and turns one or all of them into Clips.
- Added a **find bar** to the RAW log and the Table. Open it with ⌘F / Ctrl+F or **Find**. It takes the same keywords and conditions as the filter, but moves between matches instead of hiding the other rows: every match is highlighted, **n / total** counts them, and ↑ / ↓, Enter / Shift+Enter or F3 / Shift+F3 go to the next or previous one.
- Added an **E2E check** for Frames protected by AUTOSAR End-to-End protection (profiles P01, P02, P05, P11, P22 and plain alive counters). Choose the profile and the CRC and counter Signals in the Frame editor. Every frame is then checked for a wrong CRC and for a counter that repeats, skips or leaves its range. Failed frames are marked in red in the RAW log and in **Frame timing** (also in HTML reports), the RAW log can show only them, and the trace counts them. The settings are saved with the Frame definitions.
- Added **bus events**. Error frames, overload frames and changes of the error state (Error Warning, Error Passive, Bus Off and back to Error Active) in ASC, BLF and MF4 logs are listed under the RAW log, shown among the frames, and marked with a line across the graphs in Visualize. ASC error frames written with Vector's details show the CAN ID, direction, error type and bit position. Before, these rows were listed as frames that could not be imported.
- Graphs in Visualize and on the comparison screen can be zoomed vertically: drag up or down over a graph to select a range of its values, then zoom to it. **Reset** returns every graph to its automatic range. ([#3](https://github.com/tronics25/sigmixa/issues/3))
- Graphs mark each received value with a dot where values stand apart, so you can see when a Signal was received. Where values are crowded, only the line is drawn; zoom in to bring the dots out. A value with no neighbour, such as a frame received only once, is always drawn as a dot. ([#2](https://github.com/tronics25/sigmixa/issues/2))
- Added two samples: `e2e-check/` (protected Frames with deliberate faults) and `bus-errors/` (a bus that goes into Bus Off and recovers). The sample guide shows how to try condition search on the city drive.
- Fixed standard lines of Vector ASC files (such as `Begin Triggerblock`, `Start of measurement` and `End TriggerBlock`) being listed as unsupported rows. Other rows CANoe and CANalyzer write about the measurement (`Statistic:`, `SV:`, `TriggerEvent:`, `J1939TP`, `TxRq`) are no longer listed either, and a remote frame written without its DLC is now read. A line that only resembles a standard line, or a `date` line that cannot be read, is still listed, so nothing is skipped silently.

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
