import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { importDbc } from '../../src/core/dbc/dbc';
import { parseProjectJson } from '../../src/core/project/schema';
import { host, Uri } from './vscodeHost';
import { start } from './check';

test('select a workspace table or restore individual labels from the Frame editor', async () => {
  const harness = await start();
  try {
    const screen = (id: string) => harness.waitFor(() => harness.screens.find(item => item.panel?.viewType === id), id);
    const saved = () => JSON.parse(readFileSync(harness.file('.sigmixa/project.json'), 'utf8')).frames.find((frame: {id: string}) => frame.id === 'ff-2a0').signals.find((signal: {id: string}) => signal.id === 'sig-speed');
    await harness.execute('sigmixa.openCommonDefinitions');
    const common = (await screen('sigmixa.commonDefinitions')).page;
    const titleStyle = (element: Element) => {
      const style = getComputedStyle(element);
      return [style.fontSize, style.fontFamily, style.fontWeight, style.lineHeight, style.marginBlock];
    };
    const sharedTitle = await common.getByRole('heading', { level: 1, name: /Common Definitions/ }).evaluate(titleStyle);
    await harness.execute('sigmixa.openDefinitionsPage', '');
    const list = (await screen('sigmixa.groupDefinitions')).page;
    assert.deepEqual(await list.getByRole('heading', { level: 1 }).evaluate(titleStyle), sharedTitle);
    await common.getByRole('button', { name: 'Value tables', exact: true }).click();
    await common.getByRole('button', { name: '+ Add value table' }).click();
    const name = common.getByRole('textbox',{name:'Table name'}).last();
    await name.fill('Driving');
    await name.press('Enter');
    const driving = common.locator('.value-table-index tbody tr').filter({has:common.getByRole('button',{name:'Delete value table Driving'})});
    const input = driving.getByRole('textbox',{name:'Values',exact:true});
    await input.fill('0:Stopped');
    await input.press('End'); await input.press(',');
    assert.equal(await input.inputValue(),'0:Stopped, 1:');
    await input.pressSequentially('Moving');
    await input.press('Enter');
    await driving.getByRole('button',{name:'Edit values'}).click();
    await input.fill('0:Stopped, 0x0:Duplicate');
    await input.press('Enter');
    assert.equal(await input.getAttribute('aria-invalid'),'true');
    await input.press('Escape');
    const filter = common.getByRole('searchbox',{name:'Filter value tables'});
    await filter.fill('0x0');
    assert.equal(await driving.locator('mark').first().textContent(),'0');
    await filter.fill('Stopped');
    assert.equal(await common.locator('.value-table-index tbody tr:visible').count(),1);
    await harness.waitFor(() => JSON.parse(readFileSync(harness.file('.sigmixa/project.json'),'utf8')).database?.valueTables?.some((table: {name:string;values:Record<string,string>}) => table.name === 'Driving' && table.values['1'] === 'Moving'), 'autosaved labels');
    const deleteTable = driving.getByRole('button',{name:'Delete value table Driving'});
    for (const width of [1100,730,360]) {
      await common.setViewportSize({width,height:720});
      assert.equal(await driving.getByRole('button',{name:'Edit values'}).isVisible(),true);
      assert.equal(await common.evaluate(() => document.documentElement.scrollWidth > innerWidth),false);
    }
    await harness.execute('sigmixa.openFrame', 'ff-2a0');
    const frame = (await screen('sigmixa.frameDefinition')).page;
    assert.deepEqual(await frame.getByRole('heading', { level: 1 }).evaluate(titleStyle), sharedTitle);
    await common.setViewportSize(frame.viewportSize()!);
    const tableTitleSize = (title: Element) => [
      title.getBoundingClientRect().height, title.parentElement!.getBoundingClientRect().height,
      getComputedStyle(title).fontSize,
    ];
    const signalTitle = frame.getByRole('heading', {name:'SIGNALS', exact:true});
    const valueTitle = common.getByRole('heading', {name:'VALUE TABLES', exact:true});
    assert.deepEqual(await valueTitle.evaluate(tableTitleSize), await signalTitle.evaluate(tableTitleSize));
    const height = (element: Element) => element.getBoundingClientRect().height;
    assert.equal(await common.locator('.value-table-index thead').evaluate(height),
      await frame.locator('.signal-header').evaluate(height));

    const row = frame.locator('.signal-row[data-signal-id="sig-speed"]');
    const details = frame.locator('#signal-details');
    await row.locator('input').first().focus();
    const indicator = row.locator('.value-label-indicator');
    assert.equal(await indicator.isVisible(), false);
    assert.equal(await row.locator('input').first().evaluate(input => input === document.activeElement), true);
    await details.getByRole('heading', { name: 'Vehicle Speed' }).waitFor();
    assert.equal(await details.getByLabel('Minimum', { exact: true }).count(), 0);
    assert.equal(await details.getByLabel('Maximum', { exact: true }).count(), 0);
    const minCell = row.locator(`input[data-control-key='["sig-speed","minimum",0]']`);
    const maxCell = row.locator(`input[data-control-key='["sig-speed","maximum",0]']`);
    await minCell.fill('0'); await maxCell.fill('250'); await maxCell.press('Tab');
    await harness.waitFor(() => saved().minimum === 0 && saved().maximum === 250, 'limits saved from the Signal table');
    const divider = frame.getByRole('separator', { name: 'Resize properties' });
    const handle = (await divider.boundingBox())!;
    const original = (await details.boundingBox())!.width;
    await frame.mouse.move(handle.x + 2, handle.y + 4);
    await frame.mouse.down(); await frame.mouse.move(handle.x - 40, handle.y + 4); await frame.mouse.up();
    assert.ok((await details.boundingBox())!.width > original);
    await details.getByRole('button', { name: '+ Add value label' }).click();
    const raw = details.getByRole('textbox', { name: 'RAW 1', exact: true });
    await raw.press('ArrowRight');
    await details.getByRole('textbox', { name: 'Label 1', exact: true }).press('Enter');
    await raw.evaluate(input => {
      const data = new DataTransfer(); data.setData('text/plain', '0\tOff\n1\tOn');
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await harness.waitFor(() => saved().valueLabels?.['1'] === 'On', 'saved paste');
    assert.equal(await indicator.isVisible(), true);
    assert.equal(await indicator.evaluate(node => node.tabIndex), -1);
    await details.getByLabel('Source', { exact: true }).selectOption('Driving');
    await harness.waitFor(() => saved().labelSource?.table === 'Driving', 'saved reference');
    assert.equal(await details.getByRole('cell', { name: 'Stopped' }).count(), 1);
    await deleteTable.click();
    await common.getByText(/Driving is used by/).waitFor();
    assert.ok(await driving.isVisible());
    await details.getByLabel('Source', { exact: true }).selectOption('');
    await harness.waitFor(() => !saved().labelSource && saved().valueLabels?.['1'] === 'On', 'restored labels');
    host.answer = question => question.kind === 'warning' ? 'Delete' : undefined;
    await deleteTable.click();
    await driving.waitFor({state:'detached'});
    assert.ok(!JSON.parse(readFileSync(harness.file('.sigmixa/project.json'),'utf8')).database.valueTables.some((table: {name:string}) => table.name === 'Driving'));
    const second = frame.locator('.signal-row[data-signal-id="sig-batt"]');
    await second.locator('input').first().focus();
    await details.getByRole('heading', { name: 'Battery Voltage' }).waitFor();
    await details.getByRole('button', { name: 'Close properties' }).click();
    assert.equal(await details.isVisible(), false);
    assert.equal(await divider.count(), 0);
    assert.equal(await second.locator('input').first().evaluate(input => input === document.activeElement), true);
    await second.locator('input').nth(1).focus();
    await details.getByRole('heading', { name: 'Battery Voltage' }).waitFor();
    await details.getByLabel('Comment', { exact: true }).fill('Measured at the battery');
    await details.getByLabel('Comment', { exact: true }).press('Escape');
    await details.getByLabel('Sending nodes', { exact: true }).waitFor();
  } finally { await harness.close(); }
});

test('edit shared definitions and a Frame Signal group, save and export the workspace DBC', async () => {
  const harness = await start();
  try {
    const shared = harness.file('common.dbc'), frames = harness.file('groups.dbc'), output = harness.file('edited.dbc');
    writeFileSync(shared, 'BU_: Bench\nBA_DEF_ BU_ "Priority" INT 0 7;\n');
    writeFileSync(frames, 'BO_ 1863 BenchFrame: 8 Bench\n SG_ Temp : 0|8@1+ (1,0) [0|255] "" Bench\nSIG_GROUP_ 1863 Sensor 1 : Temp;\n');
    let source = shared;
    host.answer = question => question.kind === 'openDialog' ? [Uri.file(source)] : question.kind === 'saveDialog' ? Uri.file(output) : undefined;
    await harness.execute('sigmixa.importDbc');
    await harness.execute('sigmixa.openCommonDefinitions');
    const screen = (viewType: string) => harness.waitFor(() => harness.screens.find(item => item.panel?.viewType === viewType), viewType);
    const common = (await screen('sigmixa.commonDefinitions')).page;
    await common.getByRole('button', { name: 'Attribute definitions', exact: true }).click();
    await common.getByRole('button', { name: '+ Add Attribute definitions' }).click();
    await common.getByLabel('Applies to', { exact: true }).last().selectOption('BU_');
    await common.getByLabel('Attribute name', { exact: true }).last().fill('Mode');
    await common.getByLabel('Type', { exact: true }).last().selectOption('ENUM');
    const choices = common.locator('.enum-options:visible');
    await choices.getByRole('button', { name: '+ Add choice' }).click();
    const firstChoice = choices.getByLabel('Label 0', { exact: true });
    await firstChoice.evaluate(input => {
      const data = new DataTransfer(); data.setData('text/plain', '0\tOff\n1\t診断');
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData:data, bubbles:true, cancelable:true }));
    });
    assert.equal(await choices.getByLabel('Label 1', {exact:true}).inputValue(), '診断');
    assert.equal(await firstChoice.evaluate(el => getComputedStyle(el).resize), 'none');
    const edited = common.locator('.common-records tr[aria-selected=true]');
    await edited.getByRole('combobox', { name: 'Default value' }).selectOption('Off');
    assert.ok(await edited.getByRole('checkbox', {name:'Default value'}).isChecked());
    for (const select of await edited.getByRole('combobox').all()) {
      assert.ok(await select.evaluate(node => {
        const el = node as HTMLSelectElement, probe = el.cloneNode(false) as HTMLSelectElement;
        probe.add(new Option(el.selectedOptions[0]?.text ?? ''));
        probe.style.cssText = 'position:absolute;width:max-content;visibility:hidden';
        el.after(probe); const fits = el.clientWidth >= probe.clientWidth; probe.remove(); return fits;
      }));
    }
    await common.getByRole('button', { name: 'Nodes', exact: true }).click();
    await common.getByRole('searchbox').fill('Bench');
    await common.getByRole('searchbox').press('Enter');
    await common.locator('.common-records tr[aria-selected=true]').getByLabel('Comment', { exact: true }).fill('温度計');
    await common.getByLabel('Set attribute', { exact: true }).selectOption('Mode');
    await common.getByLabel('Mode', { exact: true }).selectOption('診断');
    await common.getByLabel('Set attribute', { exact: true }).selectOption('Priority');
    await common.getByLabel('Priority', { exact: true }).fill('5');
    await common.getByLabel('Priority', { exact: true }).press('Tab');
    await common.getByRole('button', { name: 'Network', exact: true }).click();
    await common.getByLabel('Version', { exact: true }).fill('team-2.7');
    await common.getByLabel('ProtocolType',{exact:true}).fill('J1939');
    await common.getByLabel('Comment', { exact: true }).fill('Bench CAN');
    const project = () => JSON.parse(readFileSync(harness.file('.sigmixa/project.json'), 'utf8'));
    await harness.waitFor(() => project().database?.comment === 'Bench CAN' && project().database?.attributes?.ProtocolType === 'J1939', 'saved network');

    source = frames; await harness.execute('sigmixa.importDbc');
    const id = 'dbc-s-747';
    const saved = () => project().frames.find((item: {id: string}) => item.id === id);
    await harness.execute('sigmixa.openFrame', id);
    const frame = (await screen('sigmixa.frameDefinition')).page;
    const details = frame.locator('#signal-details');
    await details.getByLabel('Group name', { exact: true }).fill('Readings');
    await details.getByLabel('Repetitions', { exact: true }).fill('2');
    await details.getByRole('button', { name: 'Save group' }).click();
    await harness.waitFor(() => saved()?.signalGroups?.[0]?.name === 'Readings', 'saved group');
    await harness.execute('sigmixa.exportAllDbc');
    const again = () => importDbc(readFileSync(output, 'utf8'));
    const exported = again(), bench = exported.frames.find(item => item.name === 'BenchFrame')!;
    assert.deepEqual(exported.database.attributeDefinitions?.find(item => item.name === 'Mode'), {
      name: 'Mode', objectType: 'BU_', valueType: 'ENUM', values: ['Off', '診断'], default: 'Off',
    });
    assert.equal(exported.database.version, 'team-2.7');
    assert.equal(exported.database.comment, 'Bench CAN');
    assert.equal(exported.database.attributes?.ProtocolType, 'J1939');
    assert.deepEqual(exported.database.nodes?.find(item => item.name === 'Bench'), { name: 'Bench', comment: '温度計', attributes: { Priority: 5, Mode: '診断' } });
    assert.deepEqual(bench.signalGroups, [{ name: 'Readings', repetitions: 2, signalIds: [bench.signals[0].id] }]);
    await frame.getByRole('button', { name: 'Delete Temp', exact: true }).click();
    await harness.waitFor(() => saved()?.signalGroups?.[0]?.signalIds.length === 0, 'updated membership after deleting the Signal');
    await harness.execute('sigmixa.exportAllDbc');
    assert.deepEqual(again().frames.find(item => item.name === 'BenchFrame')?.signalGroups, [{ name: 'Readings', repetitions: 2, signalIds: [] }]);
  } finally { host.answer = undefined; await harness.close(); }
});

test('edit node relation attributes from their owners and reopen and export the workspace', async () => {
  const harness = await start();
  try {
    const source = harness.file('node-relations.dbc'), output = harness.file('node-relations-edited.dbc');
    writeFileSync(source, [
      'BU_: RelationECU RelationBench', 'BO_ 1862 RelationFrame: 1 RelationECU',
      ' SG_ Speed : 0|8@1+ (1,0) [0|255] "" RelationECU',
      'BO_ 3221225472 VECTOR__INDEPENDENT_SIG_MSG: 0 Vector__XXX',
      ' SG_ Spare : 0|8@1+ (1,0) [0|255] "" RelationECU',
      'EV_ RelationMode : 0 [0|2] "" 0 1 DUMMY_NODE_VECTOR0 RelationECU;',
      'BA_DEF_REL_ BU_BO_REL_ "Timeout" INT 0 1000;', 'BA_DEF_REL_ BU_BO_REL_ "Delay" INT 0 1000;',
      'BA_DEF_REL_ BU_SG_REL_ "Timeout" INT 0 1000;',
      'BA_DEF_REL_ BU_EV_REL_ "EnvAccess" ENUM "Read","Write";',
      'BA_DEF_DEF_REL_ "Timeout" 100;', 'BA_DEF_DEF_REL_ "EnvAccess" "Read";',
      'BA_REL_ "Timeout" BU_BO_REL_ RelationECU 1862 250;', 'BA_REL_ "Timeout" BU_BO_REL_ RelationBench 1862 200;',
      'BA_REL_ "Timeout" BU_SG_REL_ RelationECU SG_ 1862 Speed 500;',
      'BA_REL_ "Timeout" BU_SG_REL_ RelationECU SG_ 3221225472 Spare 50;',
      'BA_REL_ "EnvAccess" BU_EV_REL_ RelationECU RelationMode 1;',
    ].join('\n'));
    host.answer = question => question.kind === 'openDialog' ? [Uri.file(source)] : question.kind === 'saveDialog' ? Uri.file(output) : undefined;
    await harness.execute('sigmixa.importDbc');
    const openFrame = async () => {
      const next = harness.screens.length;
      await harness.execute('sigmixa.openFrame', 'dbc-s-746');
      return harness.waitFor(() => harness.screens[next], 'open Frame editor');
    };
    const project = () => parseProjectJson(readFileSync(harness.file('.sigmixa/project.json'), 'utf8'));
    const owner = () => project().frames.find(frame => frame.name === 'RelationFrame');
    const first = await openFrame();
    const frame = first.page, details = frame.locator('#signal-details');
    const picker = details.getByLabel('Node relation attributes', { exact: true });
    const timeout = details.getByLabel('Timeout', { exact: true });
    const setAttribute = details.getByLabel('Set attribute', { exact: true });
    await setAttribute.focus();
    await setAttribute.selectOption('Delay');
    const delay = details.getByLabel('Delay', { exact: true });
    assert.equal(await delay.evaluate(control => control === document.activeElement), true);
    await timeout.fill('0');
    await timeout.press('Tab');
    assert.equal(await details.getByRole('button', { name: 'Remove Timeout', exact: true }).evaluate(control => control === document.activeElement), true);
    await picker.selectOption('RelationBench');
    await details.getByRole('button', { name: 'Remove Timeout', exact: true }).click();
    await harness.waitFor(() => owner()?.nodeAttributes?.RelationECU?.Timeout === 0 && !owner()?.nodeAttributes?.RelationBench, 'saved and cleared Frame assignments');
    const cell = frame.locator('.signal-row input').first();
    await cell.focus();
    assert.equal(await cell.evaluate(control => control === document.activeElement), true);
    await timeout.fill('501'); await timeout.press('Tab');
    await harness.waitFor(() => owner()?.signals[0].nodeAttributes?.RelationECU?.Timeout === 501, 'saved Signal assignment');
    first.panel!.dispose();
    const reopened = (await openFrame()).page.locator('#signal-details');
    assert.equal(await reopened.getByLabel('Timeout', { exact: true }).inputValue(), '0');

    await harness.execute('sigmixa.openCommonDefinitions');
    const common = (await harness.waitFor(() => harness.screens.find(item => item.panel?.viewType === 'sigmixa.commonDefinitions'), 'open Common Definitions')).page;
    await common.getByRole('button', { name: 'Environment variables', exact: true }).click();
    await common.getByLabel('EnvAccess', { exact: true }).selectOption('Read');
    await harness.waitFor(() => project().database?.environmentVariables?.[0].nodeAttributes?.RelationECU?.EnvAccess === 'Read', 'saved environment assignment');
    await common.getByRole('button', { name: 'Independent Signals', exact: true }).click();
    await common.getByLabel('Node relation attributes', { exact: true }).selectOption('RelationBench');
    await common.getByLabel('Set attribute', { exact: true }).selectOption('Timeout');
    assert.equal(await common.getByLabel('Timeout', { exact: true }).inputValue(), '100');
    await harness.waitFor(() => project().database?.independentSignals?.[0].nodeAttributes?.RelationBench?.Timeout === 100, 'saved independent Signal assignment');

    await harness.execute('sigmixa.exportAllDbc');
    const again = importDbc(readFileSync(output, 'utf8'));
    const exported = again.frames.find(item => item.name === 'RelationFrame');
    assert.deepEqual(exported?.nodeAttributes, { RelationECU: { Timeout: 0, Delay: 0 } });
    assert.deepEqual(exported?.signals[0].nodeAttributes, { RelationECU: { Timeout: 501 } });
    assert.deepEqual(again.database.independentSignals?.[0].nodeAttributes, {
      RelationECU: { Timeout: 50 }, RelationBench: { Timeout: 100 },
    });
    assert.deepEqual(again.database.environmentVariables?.[0].nodeAttributes, { RelationECU: { EnvAccess: 'Read' } });
  } finally { host.answer = undefined; await harness.close(); }
});

test('rename shared identities and edit J1939 and ACTIVE WHEN from the Frame editor', async () => {
  const harness = await start();
  try {
    const source = harness.file('frame-identities.dbc'), output = harness.file('frame-identities-edited.dbc');
    writeFileSync(source, [
      'BU_: RenameECU',
      'BO_ 2565866496 PositionFrame: 4 RenameECU',
      ' SG_ PositionValid : 0|8@1+ (1,0) [0|255] "" RenameECU',
      ' SG_ Longitude : 8|8@1+ (1,0) [0|255] "" RenameECU',
      'VAL_ 2565866496 PositionValid 0 "OFF" 1 "ON";',
      'BA_DEF_ BO_ "FrameLimit" INT 0 1000;',
      'BA_ "FrameLimit" BO_ 2565866496 7;',
    ].join('\n'));
    host.answer = question => {
      if (question.kind === 'openDialog') return [Uri.file(source)];
      if (question.kind === 'saveDialog') return Uri.file(output);
      if (question.kind === 'inputBox') return question.title === 'Rename node' ? 'NewECU' : 'FrameThreshold';
      return question.kind === 'warning' ? 'Delete' : undefined;
    };
    await harness.execute('sigmixa.importDbc');
    const project = () => parseProjectJson(readFileSync(harness.file('.sigmixa/project.json'), 'utf8'));
    const saved = () => project().frames.find(frame => frame.name === 'PositionFrame')!;
    await harness.execute('sigmixa.openFrame', saved().id);
    const frame = (await harness.waitFor(() => harness.screens.find(item => item.panel?.viewType === 'sigmixa.frameDefinition'), 'open Frame')).page;
    await frame.getByLabel('Match by J1939 PGN', { exact: false }).check();
    await frame.getByRole('checkbox', { name: /Multiplexing/ }).check();
    const longitude = frame.locator('.signal-row').nth(1).getByLabel('Active when', { exact: true });
    await longitude.fill('[PositionValid] == "ON"'); await longitude.press('Tab');
    await harness.waitFor(() => saved().j1939 && saved().signals[1].activeWhen === '[PositionValid] == "ON"', 'saved Frame options');
    await frame.locator('summary[aria-label="Byte layout"]').click();
    const preview = frame.getByLabel('Preview data (hex)', { exact: true });
    await preview.fill('00 09 00 00');
    await preview.press('Tab');
    await frame.waitForFunction(() => document.activeElement?.matches('.bit-layout button:not(:disabled)'));
    assert.equal(await frame.getByRole('button', { name: 'BYTE 1 · BIT 0', exact: true }).isDisabled(), true);
    await preview.fill('01 09 00 00');
    await preview.press('Tab');
    await frame.waitForFunction(() => document.activeElement?.matches('.bit-layout button:not(:disabled)'));
    assert.equal(await frame.getByRole('button', { name: 'BYTE 1 · BIT 0 · Longitude', exact: true }).isEnabled(), true);
    await harness.execute('sigmixa.openCommonDefinitions');
    const common = (await harness.waitFor(() => harness.screens.find(item => item.panel?.viewType === 'sigmixa.commonDefinitions'), 'open Common Definitions')).page;
    await common.getByRole('button', { name: 'Nodes', exact: true }).click();
    await common.getByRole('searchbox').fill('RenameECU');
    await common.getByRole('searchbox').press('Enter');
    await common.getByRole('button', { name: 'Rename…', exact: true }).click();
    await harness.waitFor(() => saved().transmitter === 'NewECU' && saved().signals[1].receivers?.[0] === 'NewECU', 'replaced node references');
    host.answer = () => undefined;
    const removeNode = common.getByRole('button', { name: 'Delete NewECU', exact: true });
    await removeNode.click();
    await removeNode.waitFor();
    await common.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Delete NewECU');
    assert.equal(saved().transmitter, 'NewECU');
    host.answer = question => question.kind === 'inputBox' ? 'FrameThreshold'
      : question.kind === 'saveDialog' ? Uri.file(output) : question.kind === 'warning' ? 'Delete' : undefined;
    await common.getByRole('button', { name: 'Attribute definitions', exact: true }).click();
    await common.getByRole('searchbox').fill('FrameLimit');
    await common.getByRole('searchbox').press('Enter');
    await common.getByRole('button', { name: 'Rename…', exact: true }).click();
    await harness.waitFor(() => saved().attributes?.FrameThreshold === 7, 'renamed attribute assignment');
    await common.getByRole('button', { name: 'Delete FrameThreshold', exact: true }).click();
    await harness.waitFor(() => !saved().attributes?.FrameThreshold, 'deleted scoped assignment');
    await harness.execute('sigmixa.exportAllDbc');
    const again = importDbc(readFileSync(output, 'utf8'));
    const exported = again.frames.find(item => item.name === 'PositionFrame')!;
    assert.equal(exported.transmitter, 'NewECU');
    assert.equal(exported.j1939, true);
    assert.equal(exported.signals[1].activeWhen, '[PositionValid] == "ON"');
  } finally { host.answer = undefined; await harness.close(); }
});

test('paste and append points inside the linear interpolation table', async () => {
  const harness = await start();
  try {
    await harness.execute('sigmixa.openFrame', 'ff-2a0');
    const screen = await harness.waitFor(() => harness.screens.find(item => item.panel?.viewType === 'sigmixa.frameDefinition'), 'Frame editor');
    const details = screen.page.locator('details[data-derived-id="sig-speed-grade"]');
    await details.locator('summary').click();
    const rows = details.locator('.lookup-table tbody tr');
    const count = await rows.count();
    await rows.last().locator('input').nth(0).press('ArrowRight');
    assert.equal(await rows.last().locator('input').nth(1).evaluate(input => input === document.activeElement), true);
    await rows.last().locator('input').nth(1).press('Enter');
    await harness.waitFor(() => saved().operation.points.length === count + 1, 'added interpolation point');
    function saved() {
      return JSON.parse(readFileSync(harness.file('.sigmixa/project.json'), 'utf8')).frames.find((f: {id: string}) => f.id === 'ff-2a0').derivedSignals.find((s: {id: string}) => s.id === 'sig-speed-grade');
    }
    await rows.last().locator('input').first().evaluate(input => {
      const data = new DataTransfer(); data.setData('text/plain', '310\t6\r\n320\t7\r\n');
      input.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    });
    await harness.waitFor(() => saved().operation.points.at(-1)?.input === 320, 'saved interpolation points');
    assert.equal(saved().name, 'Speed Zone');
    assert.equal(saved().operation.input, 'Voltage Corrected Speed');
    assert.deepEqual(saved().operation.points.slice(-2), [{ input: 310, output: 6 }, { input: 320, output: 7 }]);
  } finally { await harness.close(); }
});

test('properties show the condition and ACTIVE WHEN and derived units are edited in the table', async () => {
  const harness = await start();
  try {
    await harness.execute('sigmixa.openFrame', 'ff-320');
    const mux = (await harness.waitFor(() => harness.screens.find(item => item.panel?.viewType === 'sigmixa.frameDefinition'), 'MUX Frame')).page;
    const pane = mux.locator('#signal-details');
    const condition = pane.locator('details').filter({ has: mux.getByText('Multiplexing', { exact: true }) });
    for (const [id, summary] of [['sig-mux-mode', 'Multiplexer'], ['sig-drive-state', 'Always active'], ['sig-requested-torque', 'Active when MUX = 0']]) {
      const row = mux.locator(`.signal-row[data-signal-id="${id}"]`);
      await row.locator('input').first().focus();
      await condition.getByText(summary, { exact: true }).waitFor();
      assert.equal(await pane.getByLabel('Active when', { exact: true }).count(), 0);
      assert.equal(await pane.getByLabel('Role', { exact: true }).count(), 0);
      assert.equal(await condition.locator('button,input,select').count(), 0);
      assert.equal(await row.locator('input').first().evaluate(input => input === document.activeElement), true);
    }
    const project = () => JSON.parse(readFileSync(harness.file('.sigmixa/project.json'), 'utf8'));
    const torque = mux.locator('input[data-control-key=\'["sig-requested-torque","activation",0]\']');
    await torque.fill('4-5'); await torque.press('Tab');
    await pane.getByText('Active when MUX = 4-5', { exact: true }).waitFor();
    await harness.waitFor(() => project().frames.find((f: { id: string }) => f.id === 'ff-320')
      ?.signals.find((s: { id: string }) => s.id === 'sig-requested-torque')?.multiplexing.ranges[0].to === 5, 'saved activation');

    await harness.execute('sigmixa.openFrame', 'ff-2a0');
    const derived = (await harness.waitFor(() => harness.screens.find(item => item.panel?.viewType === 'sigmixa.frameDefinition' && item.page !== mux), 'Frame with derived Signals')).page;
    const unit = derived.locator('input[data-control-key=\'["sig-speed-grade","derivedUnit",0]\']');
    await unit.focus();
    const details = derived.locator('#signal-details');
    await details.getByRole('heading', { name: 'Speed Zone' }).waitFor();
    assert.equal(await details.getByLabel('Unit', { exact: true }).count(), 0);
    await unit.fill('zone'); await unit.press('Tab');
    await harness.waitFor(() => project().frames.find((f: { id: string }) => f.id === 'ff-2a0')
      ?.derivedSignals.find((s: { id: string }) => s.id === 'sig-speed-grade')?.unit === 'zone', 'saved derived unit');
  } finally { await harness.close(); }
});

test('edit standalone DBC objects, reopen Common Definitions and copy a Signal to a Frame', async () => {
  const harness = await start();
  try {
    const source = harness.file('standalone.dbc'), output = harness.file('exported.dbc');
    writeFileSync(source, [
      'BU_: Bench', 'EV_ Switch: 0 [0|1] "" 0 1 DUMMY_NODE_VECTOR1 Bench;', 'VAL_ Switch 1 "On";',
      'BO_ 1863 BenchFrame: 8 Bench', ' SG_ First : 0|8@1+ (1,0) [0|255] "" Bench',
      'BO_ 3221225472 VECTOR__INDEPENDENT_SIG_MSG: 0 Vector__XXX', ' SG_ Spare : 8|8@1+ (1,0) [0|255] "" Bench',
    ].join('\n'));
    host.answer = q => q.kind === 'openDialog' ? [Uri.file(source)] : q.kind === 'saveDialog' ? Uri.file(output)
      : q.kind === 'quickPick' ? q.items?.find(item => (item as {frameId?: string}).frameId === 'dbc-s-747') : undefined;
    await harness.execute('sigmixa.importDbc');
    const open = async () => {
      const next = harness.screens.length;
      await harness.execute('sigmixa.openCommonDefinitions');
      return harness.waitFor(() => harness.screens[next], 'open Common Definitions');
    };
    let screen = await open(), common = screen.page;
    const entry = (category: string) => common.getByRole('button', { name: category, exact: true }).click();
    await entry('Nodes');
    await common.getByRole('searchbox').fill('Bench');
    await common.getByRole('searchbox').press('Enter');
    await common.getByRole('heading', { name: 'TX FRAMES' }).waitFor();
    await common.getByRole('cell', { name: 'First', exact: true }).waitFor();
    await common.getByText(/Accessible variables.*Switch/).waitFor();
    await entry('Environment variables');
    await common.getByLabel('Initial value', { exact: true }).fill('1');
    assert.equal(await common.locator('.variable-preview strong').innerText(), 'On (1)');
    await entry('Independent Signals');
    const row = () => common.locator('.signal-row').first();
    const unit = () => row().locator('input[data-control-key*=unit]').first();
    const details = common.locator('#signal-details');
    await details.getByRole('heading', { name: 'Spare' }).waitFor();
    assert.equal(await details.locator('.bit-tiles .owned').count(), 8);
    assert.equal(await common.getByLabel('CAN ID', { exact: true }).count(), 0);
    await common.setViewportSize({ width: 320, height: 740 });
    await unit().fill('rpm');
    await unit().press('Tab');
    const project = () => JSON.parse(readFileSync(harness.file('.sigmixa/project.json'), 'utf8'));
    await harness.waitFor(() => project().database.independentSignals[0].unit === 'rpm', 'saved from the Signal table');
    screen.panel!.dispose();
    screen = await open(); common = screen.page;
    await entry('Environment variables');
    assert.equal(await common.getByLabel('Initial value', { exact: true }).inputValue(), '1');
    await entry('Independent Signals');
    assert.equal(await unit().inputValue(), 'rpm');
    await row().locator('input').first().focus();
    await common.getByRole('button', { name: 'Copy to Frame…' }).click();
    const copy = () => project().frames.find((frame: { name: string }) => frame.name === 'BenchFrame')?.signals.find((s: { name: string }) => s.name === 'Spare');
    await harness.waitFor(() => copy()?.unit === 'rpm', 'copied Signal saved from the target Frame');
    assert.notEqual(copy().id, project().database.independentSignals[0].id);
    await harness.execute('sigmixa.exportAllDbc');
    const again = importDbc(readFileSync(output, 'utf8'));
    assert.equal(again.database.environmentVariables?.[0].initialValue, 1);
    assert.equal(again.database.independentSignals?.[0].unit, 'rpm');
    assert.equal(again.frames.find(f => f.name === 'BenchFrame')?.signals.find(s => s.name === 'Spare')?.unit, 'rpm');
  } finally { host.answer = undefined; await harness.close(); }
});

test('find a definition across categories and return to the same result', async () => {
  const harness = await start();
  try {
    const source = harness.file('many.dbc');
    const names = Array.from({ length: 100 }, (_, i) => 'Node' + String(i + 1).padStart(3, '0'));
    writeFileSync(source, ['BU_: ' + names.join(' '), 'BA_DEF_ BO_ "Priority" INT 0 7;', 'BA_DEF_ SG_ "Priority" INT 0 3;'].join('\n'));
    host.answer = q => q.kind === 'openDialog' ? [Uri.file(source)] : undefined;
    await harness.execute('sigmixa.importDbc');
    await harness.execute('sigmixa.openCommonDefinitions');
    const page = (await harness.waitFor(() => harness.screens.find(screen => screen.panel?.viewType === 'sigmixa.commonDefinitions'), 'common list')).page;
    await page.setViewportSize({ width: 320, height: 720 });
    const filter = page.getByRole('searchbox', { name: 'Filter definitions' });
    const navigation = page.getByRole('navigation', { name: 'Categories' });
    const nodes = navigation.getByRole('button', { name: 'Nodes', exact: true });
    await nodes.click();
    const last = page.getByLabel('Node name', {exact:true}).last();
    await last.scrollIntoViewIfNeeded();
    const left = (await navigation.boundingBox())!, right = (await last.boundingBox())!;
    assert.ok(left.x + left.width <= right.x);
    const finalCategory = (await navigation.getByRole('button', { name: 'Independent Signals' }).boundingBox())!;
    assert.ok(finalCategory.y + finalCategory.height <= 720);
    await filter.fill('Node100');
    await filter.press('Enter');
    await page.locator('.common-records tr[aria-selected=true]').getByLabel('Comment', { exact: true }).fill('draft');
    assert.ok(await nodes.isEnabled());
    await harness.waitFor(() => JSON.parse(readFileSync(harness.file('.sigmixa/project.json'),'utf8')).database.nodes.some((n: {name:string;comment?:string}) => n.name === 'Node100' && n.comment === 'draft'),'autosaved node');
    assert.equal(await filter.inputValue(), 'Node100');
    await filter.fill('Priority');
    await page.getByRole('button', { name: 'Priority · Signal' }).click();
    assert.equal(await page.locator('.common-records tr[aria-selected=true]').getByLabel('Maximum', { exact: true }).inputValue(), '3');
  } finally { host.answer = undefined; await harness.close(); }
});

test('paste multiple Common Definitions in table cells, append at the bottom and reopen the saved rows', async () => {
  const harness = await start();
  try {
    await harness.execute('sigmixa.openCommonDefinitions');
    let screen = (await harness.waitFor(() => harness.screens.find(s => s.panel?.viewType === 'sigmixa.commonDefinitions'), 'Common Definitions'))!;
    const table = () => screen.page.locator('.common-records table');
    const env = () => screen.page.getByRole('button', {name:'Environment variables', exact:true}).click();
    await env();
    await table().locator('tfoot button').click();
    const cell = table().getByLabel('Name',{exact:true}).last();
    await cell.evaluate(input => {
      const data = new DataTransfer();
      data.setData('text/plain','BenchTemperatureWithLongName\t1\t21.5\tdegC\t-10\t70\r\nBenchMode\t0\t2\tcount\t0\t7\r\n');
      input.dispatchEvent(new ClipboardEvent('paste',{clipboardData:data,bubbles:true,cancelable:true}));
    });
    const names = table().getByLabel('Name',{exact:true});
    assert.equal(await names.last().inputValue(),'BenchMode');
    await names.last().press('Enter');
    assert.equal(await names.last().inputValue(),'');
    const longest = names.last();
    await longest.fill('BenchPressure' + 'Long'.repeat(10));
    const width = () => table().locator('col').first().evaluate(col => parseFloat((col as HTMLElement).style.width));
    await screen.page.waitForFunction(() => parseFloat(document.querySelector<HTMLTableColElement>('.common-records col')!.style.width) > 300);
    const expanded = await width();
    await longest.fill('BenchPressure');
    assert.equal(await width(), expanded);
    await names.last().press('ArrowRight');
    assert.ok(await table().getByLabel('Type',{exact:true}).last().evaluate(el => el === document.activeElement));
    await table().getByRole('separator',{name:'NAME column width'}).press('Enter');
    const project = () => JSON.parse(readFileSync(harness.file('.sigmixa/project.json'),'utf8'));
    await harness.waitFor(() => project().database?.environmentVariables.some((v: {name:string}) => v.name === 'BenchPressure'),'saved pasted rows');
    const index = harness.screens.length; screen.panel!.dispose();
    await harness.execute('sigmixa.openCommonDefinitions');
    screen = await harness.waitFor(() => harness.screens[index],'reopened Common Definitions');
    await env();
    const last = await table().locator('tbody tr').all();
    assert.equal(await last.at(-3)!.getByLabel('Initial value',{exact:true}).inputValue(),'21.5');
    assert.equal(await last.at(-2)!.getByLabel('Unit',{exact:true}).inputValue(),'count');
    assert.equal(await last.at(-1)!.getByLabel('Name',{exact:true}).inputValue(),'BenchPressure');
  } finally { await harness.close(); }
});

test('Network shows inherited and explicit attributes, autosaves corrections and keeps the category rail fixed', async () => {
  const harness = await start();
  try {
    const input = harness.file('network.dbc');
    writeFileSync(input, 'BA_DEF_ "BenchLoad" INT 0 10;\nBA_DEF_DEF_ "BenchLoad" 3;\nBO_ 3221225472 VECTOR__INDEPENDENT_SIG_MSG: 0 Vector__XXX\n SG_ Test : 0|8@1+ (1,0) [0|255] "" Vector__XXX\n');
    host.answer = q => q.kind === 'openDialog' ? [Uri.file(input)] : undefined;
    await harness.execute('sigmixa.importDbc');
    await harness.execute('sigmixa.openCommonDefinitions');
    const page = (await harness.waitFor(() => harness.screens.find(s => s.panel?.viewType === 'sigmixa.commonDefinitions'), 'common page')).page;
    const category = (name: string) => page.getByRole('button',{name,exact:true}).click();
    const stored = () => JSON.parse(readFileSync(harness.file('.sigmixa/project.json'),'utf8')).database;
    await category('Network');
    const control = page.getByLabel('BenchLoad',{exact:true});
    await control.locator('xpath=ancestor::tr').getByRole('cell',{name:'3',exact:true}).waitFor();
    await control.fill('8');
    await harness.waitFor(() => stored().attributes?.BenchLoad === 8,'automatically saved override');
    assert.ok(await control.evaluate(el => el === document.activeElement));
    await control.fill('11');
    await page.getByRole('button',{name:'Discard unsaved edits'}).waitFor();
    assert.equal(stored().attributes.BenchLoad,8);
    await control.fill('7');
    await category('Nodes');
    await category('Network');
    assert.equal(await control.inputValue(),'7');
    await page.getByRole('button',{name:'Clear override: BenchLoad'}).click();
    await harness.waitFor(() => stored().attributes?.BenchLoad === undefined,'removed override');
    const bounds = () => page.evaluate(() => ['.common-shell>header','.common-search','.common-layout nav','.common-main>header'].map(s => {
      const {x,y,width,height} = document.querySelector(s)!.getBoundingClientRect();
      return [x,y,width,height];
    }));
    await filter.fill('Driving');
    for (const width of [1100,730,360]) {
      await page.setViewportSize({width,height:720});
      const expected = await bounds();
      await category('Independent Signals');
      await page.locator('.signal-row input').first().focus();
      assert.deepEqual(await bounds(), expected);
      await page.locator('.signal-row input').last().focus();
      assert.deepEqual(await bounds(),expected);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth || scrollX !== 0 || scrollY !== 0),false);
      await category('Network');
      assert.deepEqual(await bounds(),expected);
    }
  } finally { host.answer = undefined; await harness.close(); }
});

test('value tables fit the longest name, fill VALUES and keep row actions clear of the scrollbar', async () => {
  const harness = await start();
  try {
    const longest = 'OperatingModeOfTheTransmissionControlUnitExtended';
    const names = Array.from({length:63}, (_, i) => i === 31 ? longest : 'State' + i);
    const source = harness.file('scrolling-tables.dbc');
    writeFileSync(source, names.map(name => 'VAL_TABLE_ ' + name + ' 0 "Off" 1 "On";').join('\n'));
    host.answer = q => q.kind === 'openDialog' ? [Uri.file(source)] : undefined;
    await harness.execute('sigmixa.importDbc');
    await harness.execute('sigmixa.openCommonDefinitions');
    const page = (await harness.waitFor(() => harness.screens.find(s => s.panel?.viewType === 'sigmixa.commonDefinitions'),'common definitions')).page;
    await page.getByRole('button',{name:'Value tables',exact:true}).click();
    const table = page.locator('.value-table-index');
    assert.equal(await table.locator('tfoot button').isVisible(),true);
    const first = table.locator('tbody tr').first(), second = table.locator('tbody tr').nth(1);
    const sizes = () => table.evaluate(el => ({
      columns: Array.from(el.querySelectorAll('th'), th => th.getBoundingClientRect().width),
      height: el.querySelector('tbody tr')!.getBoundingClientRect().height,
    }));
    const resting = await sizes();
    const nameHandle = table.getByRole('separator', {name:'NAME column width'});
    for (let i = 0; i < 20; i++) await nameHandle.press('Shift+ArrowLeft');
    assert.equal((await sizes()).columns[0],160);
    await nameHandle.press('Enter');
    const editor = table.getByRole('textbox',{name:'Values',exact:true});
    const selectedName = () => table.locator('tr[aria-selected=true] input').inputValue();
    await first.locator('input').press('Tab');
    await editor.press('Enter');
    assert.equal(await selectedName(),await second.locator('input').inputValue());
    await editor.press('Shift+Enter');
    assert.equal(await selectedName(),await first.locator('input').inputValue());
    await editor.press('Escape');
    const copyText = () => page.evaluate(() => {
      const data = new DataTransfer();
      document.activeElement!.dispatchEvent(new ClipboardEvent('copy',{clipboardData:data,bubbles:true,cancelable:true}));
      return data.getData('text/plain');
    });
    const values = (row: typeof first) => row.locator('.value-preview').evaluate(button => (button as HTMLButtonElement).value);
    assert.equal(await copyText(),await values(first));
    await first.locator('input').click();
    await second.locator('.value-preview').click({modifiers:['Shift']});
    assert.equal(await copyText(),[
      [await first.locator('input').inputValue(),await values(first)].join('\t'),
      [await second.locator('input').inputValue(),await values(second)].join('\t'),
    ].join('\n'));

    await first.locator('input').focus();
    assert.deepEqual(await sizes(),resting);
    await first.getByRole('button',{name:'Edit values'}).click();
    assert.deepEqual(await sizes(),resting);
    await first.getByRole('textbox',{name:'Values',exact:true}).press('Escape');
    assert.deepEqual(await sizes(),resting);
    await second.locator('td').nth(1).hover();
    assert.equal(await table.locator('th.signal-emphasized').textContent(),'VALUES');
    assert.equal(await first.getAttribute('aria-selected'),'true');
    await second.locator('td').nth(2).click();
    assert.equal(await second.getAttribute('aria-selected'),'true');
    assert.equal(await first.getAttribute('aria-selected'),null);
    await table.getByRole('columnheader',{name:/NAME/}).click({button:'right'});
    await page.getByRole('menuitem',{name:'Fit column width'}).click();
    assert.equal(await second.getAttribute('aria-selected'),'true');
    const widths = () => table.evaluate(el => Array.from(el.querySelectorAll('th'), th => th.getBoundingClientRect().width));
    await page.waitForFunction(name => {
      const input = Array.from(document.querySelectorAll<HTMLInputElement>('.value-table-index input')).find(e => e.value === name);
      return input && input.clientWidth > 0 && input.scrollWidth <= input.clientWidth;
    },longest);
    assert.ok(await table.locator('tbody tr').count() >= names.length);
    const before = await widths();
    const area = page.locator('.value-tables');
    const areaBefore = (await area.boundingBox())!.width;
    const viewport = page.viewportSize()!;
    await page.setViewportSize({...viewport,width:viewport.width+140});
    const after = await widths();
    const extra = (await area.boundingBox())!.width - areaBefore;
    assert.ok(extra > 0);
    assert.ok(Math.abs(after[0]-before[0]) < 1);
    assert.ok(Math.abs(after[1]-before[1]-extra) < 2);
    for (const pos of [0,31,62]) {
      const row = table.locator('tbody tr').nth(pos);
      await row.scrollIntoViewIfNeeded(); await row.hover();
      await page.waitForFunction(() => {
        const area = document.querySelector('.value-tables')!.getBoundingClientRect();
        return Array.from(document.querySelectorAll('.sm-scrollbar.vertical.visible:not([hidden])')).some(el => Math.abs(el.getBoundingClientRect().left-area.right) <= 2);
      });
      const reachable = await row.locator('td.actions button').evaluate(button => {
        const r = button.getBoundingClientRect();
        return [r.left+r.width/2,r.right-1].every(x=>button.contains(document.elementFromPoint(x,r.top+r.height/2)));
      });
      assert.ok(reachable);
    }
    const search = page.getByRole('searchbox', { name: 'Filter value tables', exact: true });
    await search.fill(longest);
    const matching = table.locator('tbody tr:not([hidden])');
    assert.equal(await matching.count(), 1);
    await matching.locator('input').press('Tab');
    await editor.press('Enter');
    await page.waitForFunction(() => {
      const rows = Array.from(document.querySelectorAll('.value-table-index tbody tr'));
      return rows.at(-1)?.contains(document.activeElement) && document.activeElement instanceof HTMLTextAreaElement;
    });
    assert.equal(await search.inputValue(), '');
    assert.equal(await table.locator('tbody tr').count(), names.length + 1);
  } finally { host.answer = undefined; await harness.close(); }
});
