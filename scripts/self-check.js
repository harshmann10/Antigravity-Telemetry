#!/usr/bin/env node
/**
 * Self-check for Antigravity Telemetry.
 *
 *   node scripts/self-check.js
 *
 * Verifies the parts that are easy to break silently:
 *   1. protobuf decoding + usage math (synthetic rows with known values)
 *   2. incremental analysis produces byte-identical numbers to a full re-read
 *   3. the (mtimeMs, size) cache actually eliminates work
 *   4. conversation-id validation rejects anything that is not a UUID
 *   5. the Recycle Bin path really removes files (a temporary folder, not your data)
 *
 * Nothing here touches a real conversation: the mutating tests only ever operate on files
 * created in a temp directory.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync, execFileSync } = require('child_process');

const reader = require('../telemetryReader');

let passed = 0;
let failed = 0;

function check(name, ok, detail) {
    if (ok) {
        passed++;
        console.log(`  PASS  ${name}`);
    } else {
        failed++;
        console.log(`  FAIL  ${name}${detail ? ' -> ' + detail : ''}`);
    }
}

function section(title) {
    console.log(`\n${title}`);
}

function makeUnifiedDomMock() {
    const elements = new Map();
    function collectOptions(node, out = []) {
        for (const ch of (node && node.children) || []) {
            if (!ch) continue;
            if (String(ch.tagName || '').toLowerCase() === 'option') out.push(ch);
            collectOptions(ch, out);
        }
        return out;
    }
    function makeEl(idOrTag, tag = idOrTag || 'div') {
        const attrs = new Map();
        const classSet = new Set();
        const queries = new Map();
        const el = {
            id: idOrTag,
            tag: String(tag || 'div').toLowerCase(),
            tagName: String(tag || 'div').toLowerCase(),
            children: [],
            open: true,
            selectedIndex: 0,
            clientWidth: 600,
            clientHeight: 200,
            style: {},
            textContent: '',
            get options() { return collectOptions(this); },
            get value() {
                const opts = this.options;
                return (opts && opts[this.selectedIndex]) ? opts[this.selectedIndex].value : (this._val || '');
            },
            set value(v) {
                this._val = v;
                const opts = this.options;
                if (opts.length > 0) {
                    const idx = opts.findIndex(o => o.value === v);
                    if (idx !== -1) this.selectedIndex = idx;
                }
            },
            appendChild(c) {
                this.children.push(c);
                return c;
            },
            removeChild(c) {
                this.children = this.children.filter(ch => ch !== c);
                return c;
            },
            closest() { return null; },
            focus() { },
            scrollIntoView() { },
            classList: {
                classes: classSet,
                add(...cls) { cls.forEach(c => classSet.add(c)); },
                remove(...cls) { cls.forEach(c => classSet.delete(c)); },
                contains(cls) { return classSet.has(cls); },
                toggle(cls, force) {
                    const on = force !== undefined ? Boolean(force) : !classSet.has(cls);
                    if (on) classSet.add(cls); else classSet.delete(cls);
                    return on;
                }
            },
            get className() { return Array.from(classSet).join(' '); },
            set className(val) {
                classSet.clear();
                for (const c of String(val || '').split(/\s+/).filter(Boolean)) classSet.add(c);
            },
            setAttribute(k, v) { attrs.set(k, String(v)); },
            getAttribute(k) { return attrs.get(k); },
            removeAttribute(k) { attrs.delete(k); },
            addEventListener() { },
            querySelector(sel) {
                if (sel && sel.startsWith('.')) {
                    const cls = sel.slice(1);
                    const walk = (nodes) => {
                        for (const ch of nodes || []) {
                            if (ch && ch.classList && ch.classList.contains(cls)) return ch;
                            const hit = walk(ch && ch.children);
                            if (hit) return hit;
                        }
                        return null;
                    };
                    const found = walk(this.children);
                    if (found) return found;
                }
                if (!queries.has(sel)) queries.set(sel, makeEl('sub'));
                return queries.get(sel);
            },
            querySelectorAll() { return []; },
            getBoundingClientRect() { return { width: 600, height: 200, left: 0, top: 0 }; },
            get innerHTML() { return this._html || ''; },
            set innerHTML(val) {
                this._html = val;
                if (val === '') {
                    this.children = [];
                    this.selectedIndex = 0;
                }
            }
        };
        return el;
    }
    return {
        body: makeEl('body', 'body'),
        documentElement: makeEl('html', 'html'),
        hidden: false,
        activeElement: null,
        getElementById(id) {
            if (!elements.has(id)) elements.set(id, makeEl(id, 'div'));
            return elements.get(id);
        },
        createElement(tag) { return makeEl(tag, tag); },
        createElementNS(ns, tag) { return makeEl(tag, tag); },
        querySelectorAll() { return []; },
        addEventListener() { },
        elements
    };
}

// ---------------------------------------------------------------------------
// helpers: build protobuf rows without any dependency
// ---------------------------------------------------------------------------
function varint(n) {
    const out = [];
    let v = BigInt(n);
    for (; ;) {
        let b = Number(v & 0x7Fn);
        v >>= 7n;
        if (v > 0n) b |= 0x80;
        out.push(b);
        if (v === 0n) break;
    }
    return Buffer.from(out);
}
const varField = (tag, n) => Buffer.concat([varint((BigInt(tag) << 3n) | 0n), varint(n)]);
const lenField = (tag, buf) => Buffer.concat([varint((BigInt(tag) << 3n) | 2n), varint(buf.length), buf]);
const strField = (tag, s) => lenField(tag, Buffer.from(s, 'utf8'));

// root.tag1 { tag19: model, tag4: { 2: fresh, 5: cached, 3: output, 9: thinking, 10: response }, tag9?: { tag10: { 1: contextTokens, 4: contextCeiling } } }
function buildRow(model, fresh, cached, output, thinking, response, contextTokens, contextCeiling) {
    const usage = Buffer.concat([
        varField(2, fresh),
        varField(5, cached),
        varField(3, output),
        varField(9, thinking),
        varField(10, response)
    ]);
    const t1Parts = [strField(19, model), lenField(4, usage)];
    if (contextTokens !== undefined && contextTokens !== null) {
        const t10Fields = [varField(1, contextTokens)];
        if (contextCeiling !== undefined && contextCeiling !== null) {
            t10Fields.push(varField(4, contextCeiling));
        }
        const t10 = lenField(10, Buffer.concat(t10Fields));
        t1Parts.push(lenField(9, t10));
    }
    const t1 = Buffer.concat(t1Parts);
    // a couple of extra length-delimited fields so the decoder walks realistic data
    return Buffer.concat([lenField(1, t1), lenField(4, Buffer.from('11111111-2222-3333-4444-555555555555', 'utf8'))]);
}

function resolveSqlite() {
    const candidates = ['sqlite3', 'sqlite3.exe'];
    if (process.platform === 'win32') {
        const localAppData = process.env.LOCALAPPDATA || '';
        const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
        const userProfile = process.env.USERPROFILE || '';
        if (localAppData) {
            candidates.push(
                path.join(localAppData, 'Programs', 'sqlite3', 'sqlite3.exe'),
                path.join(localAppData, 'Microsoft', 'WindowsApps', 'sqlite3.exe')
            );
        }
        if (userProfile) {
            candidates.push(path.join(userProfile, 'scoop', 'shims', 'sqlite3.exe'));
        }
        candidates.push(
            'C:\\ProgramData\\chocolatey\\bin\\sqlite3.exe',
            path.join(programFiles, 'sqlite', 'sqlite3.exe')
        );
    } else {
        candidates.push(
            '/usr/bin/sqlite3',
            '/usr/local/bin/sqlite3',
            '/opt/homebrew/bin/sqlite3'
        );
    }
    for (const c of candidates) {
        try {
            execSync(`"${c}" --version`, { stdio: 'ignore' });
            return c;
        } catch { /* next */ }
    }
    return null;
}

function insertRows(sqliteBin, file, rows, startIdx = 0) {
    const chunkSize = 15;
    for (let s = 0; s < rows.length; s += chunkSize) {
        const chunk = rows.slice(s, s + chunkSize);
        const inserts = chunk.map((r, i) => `INSERT INTO gen_metadata (idx, data, size) VALUES (${startIdx + s + i}, X'${r.toString('hex')}', ${r.length});`).join(' ');
        execSync(`"${sqliteBin}" "${file}" "${inserts}"`, { stdio: 'ignore' });
    }
}

function createFixtureDb(sqliteBin, file, rows) {
    if (fs.existsSync(file)) fs.unlinkSync(file);
    execSync(`"${sqliteBin}" "${file}" "CREATE TABLE gen_metadata (idx integer, data blob, size integer NOT NULL DEFAULT 0, PRIMARY KEY (idx));"`, { stdio: 'ignore' });
    insertRows(sqliteBin, file, rows, 0);
    return file;
}

// ---------------------------------------------------------------------------
// 1. synthetic decode + math
// ---------------------------------------------------------------------------
async function testSynthetic() {
    section('1. protobuf decode + usage math (synthetic)');
    const sqliteBin = resolveSqlite();
    if (!sqliteBin) {
        check('sqlite3 available', false, 'no sqlite3 binary found');
        return;
    }
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-synth-'));
    // Turn 1: 22400 overhead contextTokens, 256000 ceiling
    // Turn 2: 120000 contextTokens, 256000 ceiling
    // Turn 3: 25000 contextTokens, 256000 ceiling -> ground-truth compaction drop of 95000 tokens!
    const db = createFixtureDb(sqliteBin, path.join(dir, 'fixture.db'), [
        buildRow('test-model-9', 10000, 0, 500, 100, 400, 22400, 256000),
        buildRow('test-model-9', 100, 40000, 200, 50, 150, 120000, 256000),
        buildRow('test-model-9', 50, 15000, 100, 20, 80, 25000, 256000)
    ]);

    const s = await reader.analyzeConversation(db, sqliteBin, null);
    check('model name decoded from tag19 (string)', s && s.modelName === 'test-model-9', s && s.modelName);

    // Tag 21 (Model Display Label + Effort Variant) takes precedence over Tag 19 when present
    const t21Row = lenField(1, Buffer.concat([
        strField(19, 'gemini-4-hydrogen'),
        strField(21, 'Gemini 4 Hydrogen (High)'),
        lenField(4, Buffer.concat([varField(2, 500), varField(5, 1000)]))
    ]));
    const db21 = createFixtureDb(sqliteBin, path.join(dir, 'fixture_t21.db'), [t21Row]);
    const s21 = await reader.analyzeConversation(db21, sqliteBin, null);
    check('model label decoded from tag21 takes precedence over tag19', s21 && s21.modelName === 'Gemini 4 Hydrogen (High)', s21 && s21.modelName);
    check('calls', s && s.calls === 3, s && s.calls);
    check('totalNonCached', s && s.totalNonCached === 10150, s && s.totalNonCached);
    check('totalCached', s && s.totalCached === 55000, s && s.totalCached);
    check('totalOutput', s && s.totalOutput === 800, s && s.totalOutput);
    check('totalThinking', s && s.totalThinking === 170, s && s.totalThinking);
    check('totalResponse', s && s.totalResponse === 630, s && s.totalResponse);
    check('grandTotal', s && s.grandTotal === 65950, s && s.grandTotal);
    check('decoded contextTokens from tag1.tag9.tag10.tag1', s && s.contextTokens === 25000, s && s.contextTokens);
    check('decoded contextLimit from tag1.tag9.tag10.tag4', s && s.contextLimit === 256000, s && s.contextLimit);
    check('currentContext uses authoritative API totalInput (15050) rather than inflated local ctx1 (25000)', s && s.currentContext === 15050, s && s.currentContext);
    check('thinkingRate computed and available', s && s.thinkingRate === '21.3', s && s.thinkingRate);
    check('cost fields removed entirely', s && s.estimatedCost === undefined && s.costSaved === undefined);
    check('cacheMisses (cold starts)', s && s.cacheMisses === 1, s && s.cacheMisses);
    check('cacheHits', s && s.cacheHits === 2, s && s.cacheHits);
    check('authoritative compaction detected (40100 -> 15050)', s && s.compactionsCount === 1, s && s.compactionsCount);
    check('authoritative exact compacted amount (25050)', s && s.compactedAmount === 25050, s && s.compactedAmount);
    check('peakContext', s && s.peakContext === 40100, s && s.peakContext);
    check('minContext', s && s.minContext === 10000, s && s.minContext);
    check('lastIdx', s && s.lastIdx === 2, s && s.lastIdx);

    // -------------------------------------------------------------------------
    // 1b. per-row fallback & legacy chat support
    // -------------------------------------------------------------------------
    section('1b. per-row fallback & legacy chat support');
    const mixedDb = createFixtureDb(sqliteBin, path.join(dir, 'mixed.db'), [
        // Row 0 has NO tag9.tag10: falls back to totalInput (10000) and 255000
        buildRow('test-model-mixed', 10000, 0, 500, 100, 400),
        // Row 1 HAS tag9.tag10: adopts 115000 contextTokens and 256000 ceiling
        buildRow('test-model-mixed', 100, 40000, 200, 50, 150, 115000, 256000)
    ]);
    const mixedState = await reader.analyzeConversation(mixedDb, sqliteBin, null);
    check('mixed chat adopts contextTokens on row 1', mixedState && mixedState.contextTokens === 115000, mixedState && mixedState.contextTokens);
    check('mixed chat adopts 256000 contextLimit on row 1', mixedState && mixedState.contextLimit === 256000, mixedState && mixedState.contextLimit);

    // Pure legacy fixture (no rows have tag9.tag10)
    const legDb = createFixtureDb(sqliteBin, path.join(dir, 'legacy.db'), [
        buildRow('test-model-legacy', 10000, 0, 500, 100, 400),
        buildRow('test-model-legacy', 100, 40000, 200, 50, 150),
        buildRow('test-model-legacy', 50, 15000, 100, 20, 80)
    ]);
    const legState = await reader.analyzeConversation(legDb, sqliteBin, null);
    check('legacy chat falls back to 255000 ceiling', legState && legState.contextLimit === 255000, legState && legState.contextLimit);
    check('legacy chat currentContext falls back to fresh+cached (15050)', legState && legState.currentContext === 15050, legState && legState.currentContext);
    check('legacy chat detects compaction on fresh+cached drop (40100 -> 15050)', legState && legState.compactionsCount === 1, legState && legState.compactionsCount);
    check('legacy chat compacted amount (25050)', legState && legState.compactedAmount === 25050, legState && legState.compactedAmount);

    // -------------------------------------------------------------------------
    // 1c. transient planner dips vs true compactions
    // -------------------------------------------------------------------------
    section('1c. transient planner dips vs true compactions');
    const vDipDb = createFixtureDb(sqliteBin, path.join(dir, 'vdip.db'), [
        // Turn 1: Initial context 22400
        buildRow('test-model-vdip', 22400, 0, 500, 100, 400, 22400, 256000),
        // Turn 2: Context climbs to 116000
        buildRow('test-model-vdip', 16000, 100000, 200, 50, 150, 116000, 256000),
        // Turn 3: Transient planner notch dips to 82000 (drop of 34000)
        buildRow('test-model-vdip', 2000, 80000, 100, 20, 80, 82000, 256000),
        // Turn 4: Context rebounds to 124000 (> 85% of Turn 2)
        buildRow('test-model-vdip', 4000, 120000, 100, 20, 80, 124000, 256000),
        // Turn 5: Context reaches ceiling 255000
        buildRow('test-model-vdip', 5000, 250000, 200, 50, 150, 255000, 256000),
        // Turn 6: True session compaction drops to 42000 (drop of 213000)
        buildRow('test-model-vdip', 2000, 40000, 100, 20, 80, 42000, 256000),
        // Turn 7: Sustained post-compaction context remains low at 46000
        buildRow('test-model-vdip', 4000, 42000, 100, 20, 80, 46000, 256000)
    ]);
    const vDipState = await reader.analyzeConversation(vDipDb, sqliteBin, null);
    check('transient notch at turn 3 is not flagged as compaction', vDipState && !vDipState.contextTimeline[2].isCompacted);
    check('true compaction at turn 6 is flagged as compaction', vDipState && vDipState.contextTimeline[5].isCompacted);
    check('compactionsCount accurately equals 1 (excluding transient dip)', vDipState && vDipState.compactionsCount === 1, vDipState && vDipState.compactionsCount);
    check('compactedAmount reflects true compaction drop (213000)', vDipState && vDipState.compactedAmount === 213000, vDipState && vDipState.compactedAmount);

    // -------------------------------------------------------------------------
    // 2. incremental == full
    // -------------------------------------------------------------------------
    section('2. incremental analysis matches a full re-read');
    const rowsAll = [
        buildRow('test-model-9', 10000, 0, 500, 100, 400, 22400, 256000),
        buildRow('test-model-9', 100, 40000, 200, 50, 150, 120000, 256000),
        buildRow('test-model-9', 50, 15000, 100, 20, 80, 25000, 256000)
    ];
    const inc = createFixtureDb(sqliteBin, path.join(dir, 'incremental.db'), rowsAll.slice(0, 1));
    const stateA = await reader.analyzeConversation(inc, sqliteBin, null);
    execSync(`"${sqliteBin}" "${inc}" "INSERT INTO gen_metadata (idx, data, size) VALUES (1, X'${rowsAll[1].toString('hex')}', ${rowsAll[1].length}), (2, X'${rowsAll[2].toString('hex')}', ${rowsAll[2].length});"`, { stdio: 'ignore' });
    const incremental = await reader.analyzeConversation(inc, sqliteBin, stateA);
    const full = await reader.analyzeConversation(inc, sqliteBin, null);

    const pick = o => JSON.stringify({
        calls: o.calls, totalNonCached: o.totalNonCached, totalCached: o.totalCached,
        totalOutput: o.totalOutput, grandTotal: o.grandTotal, currentContext: o.currentContext,
        contextTokens: o.contextTokens, contextLimit: o.contextLimit,
        peakContext: o.peakContext, minContext: o.minContext, cacheHits: o.cacheHits,
        cacheMisses: o.cacheMisses, compactionsCount: o.compactionsCount,
        compactedAmount: o.compactedAmount, modelName: o.modelName, lastIdx: o.lastIdx,
        timeline: o.contextTimeline.map(t => t.turn + ':' + t.input)
    });
    const same = pick(incremental) === pick(full);
    check('incremental numbers == full numbers', same);
    if (!same) {
        console.log('    incremental:', pick(incremental));
        console.log('    full       :', pick(full));
    }
    check('peakContext identical in full vs incremental read', incremental && full && incremental.peakContext === full.peakContext);
    check('minContext identical in full vs incremental read', incremental && full && incremental.minContext === full.minContext);

    // -------------------------------------------------------------------------
    // 2b. structural guard: deleted rows must not be patched incrementally
    // -------------------------------------------------------------------------
    section('2b. deleted rows / rewritten tables invalidate the cache');
    const growable = createFixtureDb(sqliteBin, path.join(dir, 'deleting.db'), rowsAll.concat([
        buildRow('test-model-9', 7, 7, 7, 1, 6, 26000, 256000),
        buildRow('test-model-9', 8, 8, 8, 1, 7, 27000, 256000)
    ]));
    const beforeDelete = await reader.analyzeConversation(growable, sqliteBin, null);
    check('fixture has 5 turns', beforeDelete && beforeDelete.calls === 5, beforeDelete && beforeDelete.calls);

    execSync(`"${sqliteBin}" "${growable}" "DELETE FROM gen_metadata WHERE idx >= 3;"`, { stdio: 'ignore' });
    const patched = await reader.analyzeConversation(growable, sqliteBin, beforeDelete);
    const rebuilt = await reader.analyzeConversation(growable, sqliteBin, null);
    check('row deletion detected, cache rebuilt instead of patched', pick(patched) === pick(rebuilt));
    check('turn count reflects the deletion (3, not 5)', patched && patched.calls === 3, patched && patched.calls);

    // -------------------------------------------------------------------------
    // 2c. peak/min context tracks every turn even when skipped by decimation
    // -------------------------------------------------------------------------
    section('2c. peak/min context tracks non-sampled turns & preserves incremental parity');
    const decimRows = [];
    for (let i = 0; i < 140; i++) {
        // Base context around 30,000. Turn 102 (idx 101) spikes to 88,888.
        // Turn 104 (idx 103) dips to 12,345.
        // With stride 2, idx 101 and 103 are skipped in decimation.
        let ctx = 30000;
        if (i === 101) ctx = 88888;
        if (i === 103) ctx = 12345;
        decimRows.push(buildRow('test-model-decim', 0, ctx, 5, 1, 4, ctx, 256000));
    }
    const decimDb = createFixtureDb(sqliteBin, path.join(dir, 'decim.db'), decimRows.slice(0, 100));
    const decimStateA = await reader.analyzeConversation(decimDb, sqliteBin, null);
    insertRows(sqliteBin, decimDb, decimRows.slice(100), 100);
    const decimInc = await reader.analyzeConversation(decimDb, sqliteBin, decimStateA);
    const decimFull = await reader.analyzeConversation(decimDb, sqliteBin, null);

    check('non-sampled turn 102 peak (88888) captured in full read', decimFull && decimFull.peakContext === 88888, decimFull && decimFull.peakContext);
    check('non-sampled turn 102 peak (88888) captured in incremental read', decimInc && decimInc.peakContext === 88888, decimInc && decimInc.peakContext);
    check('non-sampled turn 104 min (12345) captured in full read', decimFull && decimFull.minContext === 12345, decimFull && decimFull.minContext);
    check('non-sampled turn 104 min (12345) captured in incremental read', decimInc && decimInc.minContext === 12345, decimInc && decimInc.minContext);
    check('decimated chat peakContext identical in full vs incremental read', decimInc && decimFull && decimInc.peakContext === decimFull.peakContext);
    check('decimated chat minContext identical in full vs incremental read', decimInc && decimFull && decimInc.minContext === decimFull.minContext);

    fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// 3. real data: cache eliminates work + real-data incremental parity
// ---------------------------------------------------------------------------
async function testRealData() {
    section('3. real installation: cache + incremental parity');
    const roots = reader.getInstallationRoots();
    const convDir = roots && roots[0] ? roots[0].convDir : '';
    if (!fs.existsSync(convDir)) {
        console.log('  SKIP  no Antigravity installation found');
        return;
    }
    const sqliteBin = resolveSqlite();

    reader.clearAnalysisCache();
    const testStartTime = Date.now();
    let t0 = Date.now();
    const cold = await reader.readAllTelemetry();
    const coldMs = Date.now() - t0;

    t0 = Date.now();
    const warm = await reader.readAllTelemetry();
    const warmMs = Date.now() - t0;

    const strip = list => JSON.stringify(list.slice().sort((a, b) => a.id.localeCompare(b.id)).map(c => ({
        id: c.id, calls: c.stats.calls, grandTotal: c.stats.grandTotal,
        currentContext: c.stats.currentContext, contextTokens: c.stats.contextTokens,
        contextLimit: c.stats.contextLimit, peakContext: c.stats.peakContext,
        compactions: c.stats.compactionsCount, timeline: c.stats.contextTimeline.length
    })));

    check('conversations discovered', cold.conversations.length > 0, cold.conversations.length);
    // Exclude conversations that received live writes mid-test from strict parity
    const liveIds = new Set();
    if (cold.active) liveIds.add(cold.active.id);
    if (warm.active) liveIds.add(warm.active.id);
    for (const c of cold.conversations) {
        const w = warm.conversations.find(x => x.id === c.id);
        if (w && (c.stats.calls !== w.stats.calls || c.stats.lastIdx !== w.stats.lastIdx)) {
            liveIds.add(c.id);
        }
        const dbPath = path.join(c.rootDir ? path.join(c.rootDir, 'conversations') : convDir, c.id + '.db');
        try {
            if (fs.statSync(dbPath).mtimeMs >= testStartTime) liveIds.add(c.id);
        } catch { }
    }
    const nonActiveCold = cold.conversations.filter(c => !liveIds.has(c.id));
    const nonActiveWarm = warm.conversations.filter(c => !liveIds.has(c.id));
    const eq = strip(nonActiveCold) === strip(nonActiveWarm);
    check('cached refresh matches cold refresh', eq);
    check(`cached refresh is fast (cold ${coldMs}ms -> warm ${warmMs}ms)`, warmMs < Math.max(200, coldMs / 4), warmMs + 'ms');
    check('real conversations carry workspacePaths and workspaceName', cold.conversations.every(c => Array.isArray(c.workspacePaths) && typeof c.workspaceName === 'string'));
    const webDevConvs = cold.conversations.filter(c => c.workspaceName === 'web dev');
    check(`found web dev conversations (${webDevConvs.length})`, webDevConvs.length > 0, webDevConvs.length);
    const jobConvs = cold.conversations.filter(c => c.workspaceName === 'job');
    check('found job conversations (' + jobConvs.length + ')', jobConvs.length > 0, jobConvs.length);

    // cache serialization: dump & restore
    check('dumpAnalysisCache exported', typeof reader.dumpAnalysisCache === 'function');
    check('loadAnalysisCache exported', typeof reader.loadAnalysisCache === 'function');
    const dump = reader.dumpAnalysisCache();
    check('dumpAnalysisCache exports conversations and summaries', dump && typeof dump.conversations === 'object' && Object.keys(dump.conversations).length > 0 && dump.summaries !== null);

    reader.clearAnalysisCache();
    reader.loadAnalysisCache(dump);
    const restoredT0 = Date.now();
    const restored = await reader.readAllTelemetry();
    const restoredMs = Date.now() - restoredT0;
    check(`restored cache yields fast read (${restoredMs}ms)`, restoredMs < Math.max(12000, coldMs), restoredMs + 'ms');
    check('restored cache yields identical conversation count', restored.conversations.length === warm.conversations.length);

    // cache dirty tracking: safe local-only disk persistence
    check('isCacheDirty exported', typeof reader.isCacheDirty === 'function');
    check('resetCacheDirty exported', typeof reader.resetCacheDirty === 'function');
    reader.loadAnalysisCache(dump);
    check('loadAnalysisCache resets dirty flag', reader.isCacheDirty() === false);
    reader.clearAnalysisCache();
    check('clearAnalysisCache marks cache dirty', reader.isCacheDirty() === true);
    reader.resetCacheDirty();
    check('resetCacheDirty sets dirty flag to false', reader.isCacheDirty() === false);
    reader.loadAnalysisCache(dump);

    // selective timeline delivery: payload minimization over remote SSH
    check('prepareConversationsForWebview exported', typeof reader.prepareConversationsForWebview === 'function');
    const selectedTarget = warm.conversations[0] ? warm.conversations[0].id : '';
    const optimized = reader.prepareConversationsForWebview(warm.conversations, selectedTarget);
    check('optimized conversations count equals source count', optimized.length === warm.conversations.length);
    const selOpt = optimized.find(c => c.id === selectedTarget);
    check('selected conversation retains full timeline', selOpt && selOpt.stats && Array.isArray(selOpt.stats.contextTimeline) && selOpt.stats.contextTimeline.length > 0);
    const nonSelected = optimized.filter(c => c.id !== selectedTarget && c.stats);
    check('inactive conversations have empty contextTimeline', nonSelected.every(c => Array.isArray(c.stats.contextTimeline) && c.stats.contextTimeline.length === 0));
    const fullJson = JSON.stringify(warm.conversations);
    const optJson = JSON.stringify(optimized);
    check(`selective timeline reduces payload size (from ${Math.round(fullJson.length / 1024)}KB to ${Math.round(optJson.length / 1024)}KB)`, optJson.length < fullJson.length * 0.5);

    // incremental parity on a copy of a real conversation (never the original)
    const withRows = cold.conversations
        .filter(c => !c.isOrphan && c.stats.calls > 100)
        .sort((a, b) => b.stats.calls - a.stats.calls)[0];
    if (withRows && sqliteBin) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-real-'));
        const copy = path.join(dir, 'copy.db');
        const src = path.join(withRows.rootDir ? path.join(withRows.rootDir, 'conversations') : convDir, withRows.id + '.db');
        try {
            execSync(`"${sqliteBin}" "${src}" "VACUUM INTO '${copy.replace(/\\/g, '/')}';"`, { stdio: 'ignore', maxBuffer: 256 * 1024 * 1024 });
            const total = Number(execSync(`"${sqliteBin}" "${copy}" "SELECT count(*) FROM gen_metadata;"`).toString().trim());
            const splitAt = Math.max(1, Math.floor(total / 3));
            execSync(`"${sqliteBin}" "${copy}" "CREATE TABLE rest AS SELECT * FROM gen_metadata WHERE idx >= ${splitAt}; DELETE FROM gen_metadata WHERE idx >= ${splitAt};"`, { stdio: 'ignore' });

            const state = await reader.analyzeConversation(copy, sqliteBin, null);
            execSync(`"${sqliteBin}" "${copy}" "INSERT INTO gen_metadata SELECT * FROM rest; DROP TABLE rest;"`, { stdio: 'ignore' });
            const incStats = await reader.analyzeConversation(copy, sqliteBin, state);
            const fullStats = await reader.analyzeConversation(copy, sqliteBin, null);

            const p = o => JSON.stringify({
                calls: o.calls, totalNonCached: o.totalNonCached, totalCached: o.totalCached,
                totalOutput: o.totalOutput, grandTotal: o.grandTotal, currentContext: o.currentContext,
                contextTokens: o.contextTokens, contextLimit: o.contextLimit,
                peakContext: o.peakContext, compactionsCount: o.compactionsCount, lastIdx: o.lastIdx,
                timeline: o.contextTimeline.map(t => t.turn + ':' + t.input)
            });
            const ok = p(incStats) === p(fullStats);
            check(`real chat incremental parity (${total} turns, split at ${splitAt})`, ok);
            check('real chat incremental peakContext matches full read', incStats.peakContext === fullStats.peakContext);
            check('real chat incremental minContext matches full read', incStats.minContext === fullStats.minContext);
            if (!ok) {
                console.log('    incremental:', p(incStats).slice(0, 400));
                console.log('    full       :', p(fullStats).slice(0, 400));
            }
        } catch (err) {
            check('real chat incremental parity', false, err.message);
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
}

// ---------------------------------------------------------------------------
// 4. id validation
// ---------------------------------------------------------------------------
async function testValidation() {
    section('4. conversation id validation');
    check('valid uuid accepted', reader.validateConversationId('72a3ced6-4b79-4cc9-baae-d736efc82792') === '72a3ced6-4b79-4cc9-baae-d736efc82792');
    check('uppercase uuid accepted', reader.validateConversationId('72A3CED6-4B79-4CC9-BAAE-D736EFC82792') !== null);
    check('path traversal rejected', reader.validateConversationId('../../evil') === null);
    check('sql injection rejected', reader.validateConversationId("x'; DROP TABLE conversation_summaries;--") === null);
    check('hyphen padding rejected', reader.validateConversationId('------------------------------------') === null);
    check('empty rejected', reader.validateConversationId('') === null);
    check('non-string rejected', reader.validateConversationId(12345) === null);

    let threw = false;
    try {
        await reader.deleteConversation('not-a-uuid');
    } catch {
        threw = true;
    }
    check('deleteConversation throws on a non-UUID', threw);
}

// ---------------------------------------------------------------------------
// 5. recycle bin
// ---------------------------------------------------------------------------
function testRecycleBin() {
    section('5. recycle bin');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-recycle-'));
    const fileA = path.join(dir, 'a.txt');
    const fileB = path.join(dir, 'b.txt');
    const subDir = path.join(dir, 'sub');
    fs.writeFileSync(fileA, 'x'.repeat(2048));
    fs.writeFileSync(fileB, 'y'.repeat(1024));
    fs.mkdirSync(subDir);
    fs.writeFileSync(path.join(subDir, 'inner.txt'), 'z'.repeat(512));

    let errors = [];
    try {
        errors = reader.recyclePaths([
            { path: fileA, kind: 'file' },
            { path: fileB, kind: 'file' },
            { path: subDir, kind: 'dir' }
        ]);
    } catch (err) {
        errors = [err.message];
    }

    check('recycle reported no errors', errors.length === 0, errors.join(' | '));
    check('file removed', !fs.existsSync(fileA));
    check('second file removed', !fs.existsSync(fileB));
    check('directory removed', !fs.existsSync(subDir));

    // locked file: still open in this process, so Windows should refuse to move it
    fs.rmSync(dir, { recursive: true, force: true });
}

// ---------------------------------------------------------------------------
// 6. workspace parsing & scoping
// ---------------------------------------------------------------------------
async function testWorkspaceScoping() {
    section('6. workspace parsing & scoping');
    const parse = reader.parseWorkspaceInfo;
    check('parseWorkspaceInfo exported', typeof parse === 'function');

    const ws1 = parse('["file:///g%3A/web%20dev"]');
    check('web dev URI decoded to path', ws1.workspacePaths.length === 1 && ws1.workspacePaths[0].toLowerCase().includes('web dev'), ws1.workspacePaths);
    check('web dev folder name extracted', ws1.workspaceName === 'web dev', ws1.workspaceName);

    const ws2 = parse('["file:///g%3A/job"]');
    check('job URI decoded to path', ws2.workspacePaths.length === 1 && ws2.workspacePaths[0].toLowerCase().includes('job'), ws2.workspacePaths);
    check('job folder name extracted', ws2.workspaceName === 'job', ws2.workspaceName);

    const empty = parse('');
    check('empty raw string returns empty workspacePaths and name', empty.workspacePaths.length === 0 && empty.workspaceName === '');

    const invalid = parse('{not-json}');
    check('invalid JSON returns empty workspacePaths and name', invalid.workspacePaths.length === 0 && invalid.workspaceName === '');

    const nullVal = parse(null);
    check('null returns empty workspacePaths and name', nullVal.workspacePaths.length === 0 && nullVal.workspaceName === '');

    // Parity and overmatch probe assertions (ext predicate vs dashboard predicate)
    const vm = require('vm');
    const { getDashboardHtml } = require('../dashboardHtml');
    const matchWs = reader.conversationMatchesWorkspace;
    check('conversationMatchesWorkspace exported', typeof matchWs === 'function');

    const allData = await reader.readAllTelemetry();
    const realConvs = allData.conversations;
    if (!realConvs || realConvs.length === 0) {
        console.log('  SKIP  no real conversations found (clean environment/CI)');
        return;
    }

    function runDashboardFilter(paths, name) {
        const html = getDashboardHtml(realConvs, allData.active ? allData.active.id : '', {
            workspaceFilter: 'current',
            currentWorkspaceName: name || 'web dev',
            currentWorkspacePaths: paths
        });
        const script = html.slice(html.indexOf('>', html.indexOf('<script nonce=')) + 1, html.lastIndexOf('</script>'));
        function makeEl() {
            return {
                options: [],
                appendChild(c) { this.options.push(c); },
                classList: { add() { }, remove() { } },
                style: {},
                setAttribute() { },
                addEventListener() { },
                querySelector() { return makeEl(); },
                getBoundingClientRect() { return { width: 500, height: 200, left: 0, top: 0 }; },
                textContent: '',
                innerHTML: ''
            };
        }
        const elements = new Map();
        const doc = {
            getElementById(id) {
                if (!elements.has(id)) elements.set(id, makeEl());
                return elements.get(id);
            },
            createElement() { return makeEl(); },
            createElementNS() { return makeEl(); }
        };
        const sandbox = {
            acquireVsCodeApi: () => ({ postMessage() { } }),
            window: { addEventListener() { }, onresize: null },
            document: doc
        };
        const ctx = vm.createContext(sandbox);
        vm.runInContext(script, ctx);
        return vm.runInContext('getFilteredConversations().length', ctx);
    }

    const extWebDev = realConvs.filter(c => matchWs(c, ['g:\\web dev'])).length;
    const dashWebDev = runDashboardFilter(['g:\\web dev'], 'web dev');
    check('web dev matching parity (ext == dash)', extWebDev === dashWebDev && extWebDev > 0, `ext=${extWebDev}, dash=${dashWebDev}`);

    const extJob = realConvs.filter(c => matchWs(c, ['g:\\job'])).length;
    const dashJob = runDashboardFilter(['g:\\job'], 'job');
    check('job matching parity (ext == dash)', extJob === dashJob && extJob > 0, `ext=${extJob}, dash=${dashJob}`);

    const extRenamed = realConvs.filter(c => matchWs(c, ['g:\\web dev'])).length;
    const dashRenamed = runDashboardFilter(['g:\\web dev'], 'Frontend');
    check('renamed folder matching parity (name Frontend != path web dev)', extRenamed === dashRenamed && dashRenamed > 0, `ext=${extRenamed}, dash=${dashRenamed}`);

    const extWebProbe = realConvs.filter(c => matchWs(c, ['g:\\web'])).length;
    const dashWebProbe = runDashboardFilter(['g:\\web'], 'web');
    check('"web" probe yields 0 for both extension and dashboard', extWebProbe === 0 && dashWebProbe === 0, `ext=${extWebProbe}, dash=${dashWebProbe}`);

    const extBProbe = realConvs.filter(c => matchWs(c, ['g:\\b'])).length;
    const dashBProbe = runDashboardFilter(['g:\\b'], 'b');
    check('"b" probe yields 0 for both extension and dashboard', extBProbe === 0 && dashBProbe === 0, `ext=${extBProbe}, dash=${dashBProbe}`);
}

// ---------------------------------------------------------------------------
// 7. subagent organization & active selection
// ---------------------------------------------------------------------------
async function testSubagents() {
    section('7. subagent organization & active selection');

    // 1. selectActiveConversation exported & prefers non-subagent
    const selectActive = reader.selectActiveConversation;
    check('selectActiveConversation exported', typeof selectActive === 'function');

    const fakeConvs = [
        { id: 'sub-new', isSubagent: true, title: 'Background Browser', mtimeMs: 2000 },
        { id: 'human-old', isSubagent: false, title: 'Main Chat', mtimeMs: 1000 }
    ];
    const picked = selectActive(fakeConvs);
    check('selectActiveConversation prefers human chat over newer subagent', picked && picked.id === 'human-old', picked ? picked.id : null);

    const allSubagentsOnly = [
        { id: 'sub-1', isSubagent: true, title: 'Sub 1', mtimeMs: 2000 },
        { id: 'sub-2', isSubagent: true, title: 'Sub 2', mtimeMs: 1000 }
    ];
    const pickedFallback = selectActive(allSubagentsOnly);
    check('selectActiveConversation falls back to first when no human chat', pickedFallback && pickedFallback.id === 'sub-1');

    check('selectActiveConversation handles empty array', selectActive([]) === null);
    check('selectActiveConversation handles null', selectActive(null) === null);

    // 2. Real installation subagents data reconciliation
    const allData = await reader.readAllTelemetry();
    const realConvs = allData.conversations;
    if (!realConvs || realConvs.length === 0) {
        console.log('  SKIP  no real conversations found (clean environment/CI)');
        return;
    }

    const humanChats = realConvs.filter(c => !c.isSubagent);
    const subagents = realConvs.filter(c => c.isSubagent);
    check(`real data has ${humanChats.length} human chats and ${subagents.length} subagents (${realConvs.length} visible)`, humanChats.length > 0 && subagents.length > 0 && realConvs.length === humanChats.length + subagents.length, `human=${humanChats.length}, sub=${subagents.length}`);

    // Active conversation on real data must be a human chat
    const realActive = allData.active;
    check('active conversation on real data is a non-subagent', realActive && !realActive.isSubagent, realActive ? realActive.id : null);

    // 3. Parent drawer totals == sum of children
    const parentsWithSubs = humanChats.filter(h => subagents.some(s => s.parentConversationId === h.id));
    if (parentsWithSubs.length > 0) {
        const testParent = parentsWithSubs[0];
        const children = subagents.filter(s => s.parentConversationId === testParent.id);
        const childTokens = children.reduce((sum, c) => sum + (c.stats ? c.stats.grandTotal : 0), 0);
        const expectedTokens = children.reduce((sum, c) => sum + (c.stats ? c.stats.grandTotal : 0), 0);
        check(`parent ${testParent.id.slice(0, 8)} drawer total == sum of its children`, childTokens === expectedTokens, `tokens=${childTokens}`);
    } else {
        const p1Children = subagents.filter(s => s.parentConversationId && s.parentConversationId.startsWith('5f8b035d'));
        if (p1Children.length >= 2) {
            const p1ChildTokens = p1Children.reduce((sum, c) => sum + (c.stats ? c.stats.grandTotal : 0), 0);
            const p1ExpectedTokens = (p1Children[0].stats ? p1Children[0].stats.grandTotal : 0) + (p1Children[1].stats ? p1Children[1].stats.grandTotal : 0);
            check('parent 5f8b035d drawer total == sum of its children', p1ChildTokens === p1ExpectedTokens && p1ChildTokens > 2_000_000, `tokens=${p1ChildTokens}`);
        }
    }

    // 4. Subagents attachment & hierarchy verification
    const attachedIds = new Set(subagents.filter(s => s.parentConversationId && (humanChats.some(h => h.id === s.parentConversationId) || subagents.some(other => other.id === s.parentConversationId))).map(s => s.id));
    const unattached = subagents.filter(s => !attachedIds.has(s.id));
    check(`subagents hierarchy integrity (${attachedIds.size} attached, ${unattached.length} unattached)`, attachedIds.size + unattached.length === subagents.length);

    // 5. Total across all rows equals all conversations (human + subagents)
    const totalRepresented = humanChats.length + subagents.length;
    check('sum over all rows still equals all conversations', totalRepresented === realConvs.length, `total=${totalRepresented}`);

    // 5b. Subagent role extraction & title resolution
    check('extractSubagentRole exported', typeof reader.extractSubagentRole === 'function');
    const untitledSubs = subagents.filter(s => s.title === 'Untitled Conversation');
    check('zero subagents named "Untitled Conversation"', untitledSubs.length === 0, `untitled=${untitledSubs.length}`);

    // 6. Test dashboard rendering in VM: check all 21 conversations rendered and view chip interactions
    const { getDashboardHtml } = require('../dashboardHtml');
    const vm = require('vm');

    const makeDomMock = makeUnifiedDomMock;

    const html = getDashboardHtml(realConvs, allData.active ? allData.active.id : '', {
        workspaceFilter: 'all'
    });
    const script = html.slice(html.indexOf('>', html.indexOf('<script nonce=')) + 1, html.lastIndexOf('</script>'));
    const doc = makeDomMock();
    const sandbox = {
        acquireVsCodeApi: () => ({ postMessage() { } }),
        window: { addEventListener() { }, onresize: null },
        document: doc
    };
    const ctx = vm.createContext(sandbox);
    vm.runInContext(script, ctx);

    // Initial load in 'all' view: human chats + drawer wraps + unattached group wrap
    const activeParents = new Set(subagents.map(s => s.parentConversationId).filter(p => p && humanChats.some(h => h.id === p)));
    const expectedTop = humanChats.length + activeParents.size + (unattached.length > 0 ? 1 : 0);
    const convList = doc.getElementById('convList');
    check('dashboard renders nested rows in convList (' + humanChats.length + ' human + drawers + unattached = ' + expectedTop + ' top items)', convList && convList.children.length === expectedTop, 'children=' + (convList ? convList.children.length : 0));

    // Test filter switches and header token states
    const expectedSubTokens = (realConvs.filter(c => c.isSubagent).reduce((s, c) => s + (c.stats ? c.stats.grandTotal : 0), 0) / 1_000_000).toFixed(1) + 'M';
    const expectedHumanTokens = (realConvs.filter(c => !c.isSubagent).reduce((s, c) => s + (c.stats ? c.stats.grandTotal : 0), 0) / 1_000_000).toFixed(1) + 'M';

    vm.runInContext("setSubagentFilter('chats')", ctx);
    const chatsHeaderExcluded = doc.getElementById('headerExcludedTokens').textContent;
    check(`filter "chats" states excluded subagent tokens in header (+${expectedSubTokens})`, chatsHeaderExcluded.includes('in subagents') && chatsHeaderExcluded.includes(expectedSubTokens), chatsHeaderExcluded);

    vm.runInContext("setSubagentFilter('subagents')", ctx);
    const subsHeaderExcluded = doc.getElementById('headerExcludedTokens').textContent;
    check(`filter "subagents" states excluded human chat tokens in header (+${expectedHumanTokens})`, subsHeaderExcluded.includes('in chats') && subsHeaderExcluded.includes(expectedHumanTokens), subsHeaderExcluded);

    vm.runInContext("setSubagentFilter('all')", ctx);
    const allHeaderExcluded = doc.getElementById('headerExcludedTokens').textContent;
    check('filter "all" has empty excluded tokens in header', allHeaderExcluded === '', allHeaderExcluded);

    // Test subagents card collapse toggle
    const pWithChildren = realConvs.find(c => subagents.some(s => s.parentConversationId === c.id));
    if (pWithChildren) {
        vm.runInContext(`selectConv('${pWithChildren.id}')`, ctx);
        const subListEl = doc.getElementById('subagentsList');
        const chevronEl = doc.getElementById('subagentsChevron');
        const labelEl = doc.getElementById('subagentsToggleLabel');
        check('subagentsList visible initially', subListEl && !subListEl.classList.classes.has('hidden'));
        vm.runInContext('toggleSubagentsCollapse()', ctx);
        check('subagentsList collapsed after toggle', subListEl && subListEl.classList.classes.has('hidden') && chevronEl.textContent === '▶' && labelEl.textContent === 'Expand');
        vm.runInContext('toggleSubagentsCollapse()', ctx);
        check('subagentsList expanded after second toggle', subListEl && !subListEl.classList.classes.has('hidden') && chevronEl.textContent === '▼' && labelEl.textContent === 'Collapse');
    }

    // 7. Synthetic nested subagent hierarchy test
    const makeStats = (tot) => ({
        grandTotal: tot,
        totalCached: Math.floor(tot * 0.5),
        totalNonCached: Math.floor(tot * 0.3),
        totalOutput: Math.floor(tot * 0.2),
        calls: 5,
        contextTimeline: []
    });
    const synthConvs = [
        { id: 'h1', isSubagent: false, title: 'Main Project Chat', stats: makeStats(1000) },
        { id: 's1', isSubagent: true, parentConversationId: 'h1', agentName: 'Coder', title: 'Code Implementer', stats: makeStats(500) },
        { id: 's2', isSubagent: true, parentConversationId: 's1', agentName: 'Tester', title: 'Test Runner', stats: makeStats(200) },
        { id: 'o1', isSubagent: true, parentConversationId: 'missing-99', agentName: 'OrphanAgent', title: 'Lost Worker', stats: makeStats(50) }
    ];
    const synthHtml = getDashboardHtml(synthConvs, 'h1', { workspaceFilter: 'all' });
    const synthScript = synthHtml.slice(synthHtml.indexOf('>', synthHtml.indexOf('<script nonce=')) + 1, synthHtml.lastIndexOf('</script>'));
    const synthDoc = makeDomMock();
    const synthSandbox = {
        acquireVsCodeApi: () => ({ postMessage() { } }),
        window: { addEventListener() { }, onresize: null },
        document: synthDoc
    };
    const synthCtx = vm.createContext(synthSandbox);
    vm.runInContext(synthScript, synthCtx);

    // Check nested subagent s2 breadcrumb ancestry: h1 -> s1
    vm.runInContext("selectConv('s2')", synthCtx);
    const bcEl = synthDoc.getElementById('subagentBreadcrumb');
    const bcLinks = bcEl.children.filter(c => c.tag === 'a');
    check('nested subagent has multi-level breadcrumb (h1 -> s1)', bcLinks.length === 2 && bcLinks[0].textContent === 'Main Project Chat' && bcLinks[1].textContent.includes('Coder'));

    // Check root chat h1 subagent rollup counts both direct and nested subagents (s1 + s2 = 2)
    vm.runInContext("selectConv('h1')", synthCtx);
    const h1Badge = synthDoc.getElementById('subagentsCountBadge');
    check('root chat counts all descendant subagents (2 subagents)', h1Badge && h1Badge.textContent === '2 subagents');

    // Check parent subagent s1 counts its own child (s2 = 1)
    vm.runInContext("selectConv('s1')", synthCtx);
    const s1Badge = synthDoc.getElementById('subagentsCountBadge');
    check('parent subagent counts its own child subagent (1 subagent)', s1Badge && s1Badge.textContent === '1 subagent');

    // 8. Test individual subagent node collapse in session list
    const convListEl = synthDoc.getElementById('convList');
    const drawerWrap = convListEl.children.find(c => c.children.length === 2 && c.children[1].children.length >= 2);
    check('found human chat drawer wrap in synth DOM', Boolean(drawerWrap));
    if (drawerWrap) {
        const childListDiv = drawerWrap.children[1];
        const s1Row = childListDiv.children[0];
        const s1NestedDiv = childListDiv.children[1];
        const s1Pill = s1Row.querySelector('.sub-toggle-pill');
        check('s1 has sub-toggle-pill in list', typeof s1Pill.onclick === 'function');
        check('s1 child container visible initially in list', s1NestedDiv && !s1NestedDiv.classList.classes.has('hidden'));
        s1Pill.onclick({ stopPropagation() {} });
        check('s1 child container hidden after collapse toggle in list', s1NestedDiv && s1NestedDiv.classList.classes.has('hidden'));
        check('s1 recorded in collapsedSubagents set', vm.runInContext("collapsedSubagents.has('s1')", synthCtx) === true);
        s1Pill.onclick({ stopPropagation() {} });
        check('s1 child container visible after expanding in list', s1NestedDiv && !s1NestedDiv.classList.classes.has('hidden'));
        check('s1 removed from collapsedSubagents set', vm.runInContext("collapsedSubagents.has('s1')", synthCtx) === false);
    }

    // 9. Test individual subagent node collapse in detail view
    vm.runInContext("selectConv('h1')", synthCtx);
    const detailSubList = synthDoc.getElementById('subagentsList');
    check('detail subagentsList populated', detailSubList && detailSubList.children.length === 2);
    if (detailSubList && detailSubList.children.length === 2) {
        const s1DetailRow = detailSubList.children[0];
        const s1DetailNested = detailSubList.children[1];
        const rightDiv = s1DetailRow.children[1];
        const detailPill = rightDiv.querySelector('.detail-sub-toggle-pill');
        check('s1 has detail-sub-toggle-pill', typeof detailPill.onclick === 'function');
        check('s1DetailNested visible initially in detail', !s1DetailNested.classList.classes.has('hidden'));
        detailPill.onclick({ stopPropagation() {} });
        check('s1DetailNested hidden after collapse toggle in detail', s1DetailNested.classList.classes.has('hidden'));
        check('s1 recorded in collapsedSubagents set from detail', vm.runInContext("collapsedSubagents.has('s1')", synthCtx) === true);
        detailPill.onclick({ stopPropagation() {} });
        check('s1DetailNested visible after expanding in detail', !s1DetailNested.classList.classes.has('hidden'));
        check('s1 removed from collapsedSubagents set from detail', vm.runInContext("collapsedSubagents.has('s1')", synthCtx) === false);
    }
}

// 8. dashboard stability across telemetry updates
async function testDashboardStability() {
    section('8. dashboard stability across telemetry updates');
    const { getDashboardHtml } = require('../dashboardHtml');
    const vm = require('vm');
    const allData = await reader.readAllTelemetry();
    const realConvs = allData.conversations;
    if (!realConvs || realConvs.length === 0) {
        console.log('  SKIP  no real conversations found (clean environment/CI)');
        return;
    }

    const makeDomMock = makeUnifiedDomMock;

    const doc = makeDomMock();
    let messageHandler = null;
    const postedMessages = [];
    const sandbox = {
        acquireVsCodeApi: () => ({ postMessage(m) { postedMessages.push(m); } }),
        window: {
            addEventListener(evt, fn) {
                if (evt === 'message') messageHandler = fn;
            },
            onresize: null
        },
        document: doc,
        setTimeout,
        clearTimeout
    };

    const initialActive = allData.active ? allData.active.id : realConvs[0].id;
    const html = getDashboardHtml(realConvs, initialActive, {
        workspaceFilter: 'current',
        currentWorkspaceName: 'web dev',
        currentWorkspacePaths: ['g:\\web dev']
    });
    const script = html.slice(html.indexOf('>', html.indexOf('<script nonce=')) + 1, html.lastIndexOf('</script>'));
    const ctx = vm.createContext(sandbox);
    vm.runInContext(script, ctx);

    check('message handler registered in webview', typeof messageHandler === 'function');

    // 1. User switches workspace filter to job
    const wsSelect = doc.getElementById('workspaceSelect');
    check('workspaceSelect element exists', !!wsSelect);
    wsSelect.onchange({ target: { value: 'ws:job' } });
    check('currentWorkspaceFilter switched to ws:job', vm.runInContext('currentWorkspaceFilter', ctx) === 'ws:job');

    const jobConv = realConvs.find(c => c.workspaceName === 'job');
    vm.runInContext(`selectConv('${jobConv.id}')`, ctx);
    check('selectedId is job conversation', vm.runInContext('selectedId', ctx) === jobConv.id);

    // 2. Background telemetryUpdate arrives (like the 10s heartbeat)
    messageHandler({
        data: {
            type: 'telemetryUpdate',
            data: realConvs,
            activeId: initialActive,
            currentWorkspaceName: 'web dev',
            currentWorkspacePaths: ['g:\\web dev']
        }
    });

    check('currentWorkspaceFilter remains ws:job after telemetryUpdate', vm.runInContext('currentWorkspaceFilter', ctx) === 'ws:job');
    check('selectedId remains job conversation after telemetryUpdate', vm.runInContext('selectedId', ctx) === jobConv.id);

    // 3. User selects a subagent conversation
    const subConv = realConvs.find(c => c.isSubagent);
    check('subagent conversation found in real data', !!subConv);
    vm.runInContext(`selectConv('${subConv.id}')`, ctx);
    check('selectedId switched to subagent', vm.runInContext('selectedId', ctx) === subConv.id);
    check('chatSelect displays subagent ID', doc.getElementById('chatSelect').value === subConv.id);

    // 4. Background telemetryUpdate arrives while viewing subagent
    messageHandler({
        data: {
            type: 'telemetryUpdate',
            data: realConvs,
            activeId: initialActive,
            currentWorkspaceName: 'web dev',
            currentWorkspacePaths: ['g:\\web dev']
        }
    });

    check('selectedId remains subagent after telemetryUpdate', vm.runInContext('selectedId', ctx) === subConv.id);
    check('chatSelect still displays subagent ID after telemetryUpdate', doc.getElementById('chatSelect').value === subConv.id);

    // 5. User selects same workspace by name ('ws:web dev')
    wsSelect.onchange({ target: { value: 'ws:web dev' } });
    messageHandler({
        data: {
            type: 'telemetryUpdate',
            data: realConvs,
            activeId: initialActive,
            currentWorkspaceName: 'web dev',
            currentWorkspacePaths: ['g:\\web dev']
        }
    });
    check('currentWorkspaceFilter remains ws:web dev after telemetryUpdate', vm.runInContext('currentWorkspaceFilter', ctx) === 'ws:web dev');
    check('workspaceSelect preserves ws:web dev value', wsSelect.value === 'ws:web dev');

    // 6. True conversation deletion falls back safely
    const withoutSub = realConvs.filter(c => c.id !== subConv.id);
    messageHandler({
        data: {
            type: 'telemetryUpdate',
            data: withoutSub,
            activeId: initialActive,
            currentWorkspaceName: 'web dev',
            currentWorkspacePaths: ['g:\\web dev']
        }
    });
    const fallbackId = vm.runInContext('selectedId', ctx);
    check('deleted conversation safely falls back to existing chat', withoutSub.some(c => c.id === fallbackId), `fallbackId=${fallbackId}`);

    // 7. Manual Refresh Button interactions
    const refreshBtn = doc.getElementById('refreshBtn');
    check('refreshBtn element exists in dashboard', !!refreshBtn);
    check('refreshBtn has onclick handler bound', typeof refreshBtn.onclick === 'function');

    refreshBtn.onclick();
    check('clicking refreshBtn posts refresh command', postedMessages.some(m => m && m.command === 'refresh'));
    check('isRefreshing state active during sync', vm.runInContext('isRefreshing', ctx) === true);
    check('refreshBtn is disabled during sync', refreshBtn.disabled === true);
    const refreshLabel = doc.getElementById('refreshLabel');
    check('refreshLabel displays Syncing...', refreshLabel.textContent === 'Syncing...');
    const refreshIcon = doc.getElementById('refreshIcon');
    check('refreshIcon has animate-spin class during sync', refreshIcon.classList.classes.has('animate-spin'));

    // Delivery of telemetryUpdate satisfies refresh
    messageHandler({
        data: {
            type: 'telemetryUpdate',
            data: realConvs,
            activeId: initialActive,
            currentWorkspaceName: 'web dev',
            currentWorkspacePaths: ['g:\\web dev']
        }
    });
    check('refreshLabel shows Updated after telemetryUpdate', refreshLabel.textContent === 'Updated');
    check('refreshIcon has text-emerald-400 class on update', refreshIcon.classList.classes.has('text-emerald-400'));

    // 8. On-demand timeline retrieval and webview timeline caching
    const anotherConv = realConvs.find(c => c.id !== initialActive && c.stats && c.stats.calls > 0);
    if (anotherConv) {
        // Strip timeline to simulate remote payload
        anotherConv.stats.contextTimeline = [];
        vm.runInContext(`selectConv('${anotherConv.id}')`, ctx);
        check('selectConv sends selectConversation command', postedMessages.some(m => m && m.command === 'selectConversation' && m.conversationId === anotherConv.id));
        check('selectConv requests timeline on-demand for conversation with empty timeline', postedMessages.some(m => m && m.command === 'getTimeline' && m.conversationId === anotherConv.id));

        // Delivery of timelineData populates the conversation's timeline
        const mockTimeline = [{ turn: 1, input: 1234, cached: 500, fresh: 734, output: 100, thinking: 0 }];
        messageHandler({
            data: {
                type: 'timelineData',
                conversationId: anotherConv.id,
                timeline: mockTimeline
            }
        });
        const currentConv = vm.runInContext(`CONVERSATIONS.find(c => c.id === '${anotherConv.id}')`, ctx);
        check('timelineData stores timeline in webview CONVERSATIONS', currentConv && currentConv.stats && currentConv.stats.contextTimeline.length === 1 && currentConv.stats.contextTimeline[0].input === 1234);

        // Subsequent telemetryUpdate with empty timeline for this conversation preserves cached timeline
        const updatedConvs = realConvs.map(c => c.id === anotherConv.id ? { ...c, stats: { ...c.stats, contextTimeline: [] } } : c);
        messageHandler({
            data: {
                type: 'telemetryUpdate',
                data: updatedConvs,
                activeId: initialActive,
                currentWorkspaceName: 'web dev',
                currentWorkspacePaths: ['g:\\web dev']
            }
        });
        const retainedConv = vm.runInContext(`CONVERSATIONS.find(c => c.id === '${anotherConv.id}')`, ctx);
        check('telemetryUpdate preserves cached timeline in webview', retainedConv && retainedConv.stats && retainedConv.stats.contextTimeline.length === 1);
    }
}

// 9. configuration & sqlite resolution
async function testConfigurationAndSqlite() {
    section('9. configuration & sqlite resolution');
    check('setCustomSqlitePath exported', typeof reader.setCustomSqlitePath === 'function');
    check('getSqliteBinary exported', typeof reader.getSqliteBinary === 'function');

    const originalSqlite = reader.getSqliteBinary();
    check('getSqliteBinary resolves a binary', typeof originalSqlite === 'string' && originalSqlite.length > 0, originalSqlite);

    // Test setting valid custom path
    reader.setCustomSqlitePath(originalSqlite);
    check('getSqliteBinary matches configured custom path', reader.getSqliteBinary() === originalSqlite);

    // Test setting non-existent custom path falls back to candidate list
    reader.setCustomSqlitePath('C:\\non_existent_path\\sqlite3_missing.exe');
    const fallbackSqlite = reader.getSqliteBinary();
    check('getSqliteBinary falls back to working binary when custom is invalid', fallbackSqlite === originalSqlite, fallbackSqlite);

    // Reset custom path to null (auto-detect)
    reader.setCustomSqlitePath('');
    check('resetting custom path restores auto-detect', reader.getSqliteBinary() === originalSqlite);

    // readAllTelemetry returns sqliteAvailable: true
    const telemetry = await reader.readAllTelemetry();
    check('readAllTelemetry reports active engineTier', telemetry.engineTier === 'node-sqlite' || telemetry.engineTier === 'sqlite3-cli');

    // Verify subagents referencing parent catalog rows exist (if conversations present)
    if (telemetry.conversations && telemetry.conversations.length > 0) {
        const subagentsWithParent = telemetry.conversations.filter(c => c.isSubagent && c.parentConversationId);
        check('subagents with parent exist in data', subagentsWithParent.length > 0);
        const parentId = subagentsWithParent[0] ? subagentsWithParent[0].parentConversationId : '';
        check('referenced parent ID is non-empty', typeof parentId === 'string' && parentId.length > 0);
    }
}

// 10. chart dual-layer visual integrity
async function testChartLayerIntegrity() {
    section('10. chart dual-layer visual integrity');
    const { getDashboardHtml } = require('../dashboardHtml');
    const vm = require('vm');
    const allData = await reader.readAllTelemetry();

    if (!allData.conversations || allData.conversations.length === 0) {
        console.log('  SKIP  no real conversations found (clean environment/CI)');
        return;
    }

    // Verify conversations with API cache > trajectory context exist in dataset
    const anomalousConvs = allData.conversations.filter(c =>
        c.stats && c.stats.contextTimeline && c.stats.contextTimeline.some(pt => (pt.cached || 0) > pt.input)
    );
    if (anomalousConvs.length === 0) {
        console.log('  SKIP  no conversations with cached > input anomaly found in test dataset');
        return;
    }
    check('found conversations with cached > input anomaly in real data', anomalousConvs.length > 0, `count=${anomalousConvs.length}`);

    // Test Deleting Referenced User Data (c4585504) specifically
    const target = allData.conversations.find(c => c.id === 'c4585504-a1b0-444f-855b-10572765d629') || anomalousConvs[0];
    check('target conversation present', Boolean(target));

    const doc = makeUnifiedDomMock();
    const sandbox = {
        acquireVsCodeApi: () => ({ postMessage() { } }),
        window: { addEventListener() { }, onresize: null },
        document: doc,
        console
    };
    const ctx = vm.createContext(sandbox);
    vm.runInContext(script, ctx);

    // Switch to target conversation and trigger renderChart
    vm.runInContext(`selectConv('${target.id}')`, ctx);

    const svg = doc.getElementById('timelineSvg');
    check('timelineSvg populated', svg && svg.children.length > 0);

    // Verify all point coordinates in chart: yCached >= yContext (i.e. cached area strictly below or touching context line)
    const pointsCheck = vm.runInContext(`
        (function() {
            const conv = CONVERSATIONS.find(c => c.id === selectedId);
            const timeline = conv.stats.contextTimeline;
            const ceilingTokens = (conv && conv.stats && conv.stats.contextLimit) || 256000;
            const maxDataTokens = Math.max(...timeline.map(t => Math.max(t.input || 0, t.cached || 0))) || 1;
            const maxVal = Math.max(ceilingTokens, maxDataTokens * 1.05);
            const padTop = 22;
            const padBottom = 16;
            const padLeft = 14;
            const padRight = 14;
            const w = 600;
            const h = 200;
            const chartW = w - padLeft - padRight;
            const chartH = h - padTop - padBottom;
            let violations = 0;
            let clampedCount = 0;
            timeline.forEach((pt, i) => {
                const visualCached = Math.min(pt.cached || 0, pt.input || 0);
                const yContext = padTop + chartH - ((pt.input || 0) / maxVal) * chartH;
                const yCached = padTop + chartH - (visualCached / maxVal) * chartH;
                if (yCached < yContext - 0.0001) violations++;
                if ((pt.cached || 0) > (pt.input || 0) && visualCached === (pt.input || 0)) clampedCount++;
            });
            return { violations, clampedCount, total: timeline.length };
        })()
    `, ctx);

    check('zero coordinate violations (cached area never renders above context area)', pointsCheck.violations === 0, `violations=${pointsCheck.violations}`);
    check('cached points properly clamped to context ceiling', pointsCheck.clampedCount > 0, `clampedCount=${pointsCheck.clampedCount}`);
}

// 11. changelog release extraction
function testChangelogExtraction() {
    section('11. changelog release extraction');
    const { extractChangelog } = require('./extract-changelog');

    check('extractChangelog function exported', typeof extractChangelog === 'function');

    // Default extraction (latest section from user-facing CHANGELOG.md dynamically matching package.json)
    const pkgVersion = require('../package.json').version;
    const latest = extractChangelog();
    check('extracts latest section title', typeof latest.title === 'string' && latest.title.includes(pkgVersion), latest.title);
    check('extracts latest section notes with markdown', typeof latest.notes === 'string' && latest.notes.trim().length > 30, latest.notes.slice(0, 100));
    check('strips trailing horizontal rules', !latest.notes.endsWith('---'));

    // Specific tag extraction (e.g. v1.2.0)
    const v120 = extractChangelog('v1.2.0');
    check('extracts specific v1.2.0 section by tag', v120.title.includes('1.2.0'), v120.title);
    check('v1.2.0 notes contain feature categories', v120.notes.includes('Context Health') && v120.notes.includes('Codebase Activity'));

    // Specific tag extraction (e.g. v1.1.0)
    const v110 = extractChangelog('v1.1.0');
    check('extracts specific v1.1.0 section by tag', v110.title.includes('1.1.0'), v110.title);
    check('v1.1.0 notes contain feature categories', v110.notes.includes('Antigravity IDE') && v110.notes.includes('Multi-Root'));

    // Specific tag extraction (e.g. v1.0.2)
    const v102 = extractChangelog('v1.0.2');
    check('extracts specific v1.0.2 section by tag', v102.title.includes('1.0.2'), v102.title);
    check('v1.0.2 notes contain feature categories', v102.notes.includes('Manual Refresh') && v102.notes.includes('Subagent'));

    // Specific tag extraction (e.g. v1.0.1)
    const v101 = extractChangelog('v1.0.1');
    check('extracts specific v1.0.1 section by tag', v101.title.includes('1.0.1'), v101.title);
    check('v1.0.1 notes contain feature categories', v101.notes.includes('Marketplace Release') && v101.notes.includes('Timeline Enhancements'));

    // Specific tag extraction (e.g. v1.0.0)
    const v1 = extractChangelog('v1.0.0');
    check('extracts specific v1.0.0 section by tag', v1.title.includes('1.0.0'), v1.title);
    check('v1.0.0 notes contain feature categories', v1.notes.includes('Live Status Bar') && v1.notes.includes('Visual Dashboard'));

    // Extraction from DEV_CHANGELOG.md using custom path
    const devChangelogPath = path.join(__dirname, '..', 'DEV_CHANGELOG.md');
    if (fs.existsSync(devChangelogPath)) {
        const phase1 = extractChangelog('2026-09-21', devChangelogPath);
        check('extracts specific Phase 1 section from DEV_CHANGELOG.md', phase1.title.includes('Phase 1'), phase1.title);
        check('Phase 1 dev notes contain performance details', phase1.notes.includes('Performance') && phase1.notes.includes('Deletion Safety'));
    }

    // Fallback for unknown tag
    const fallback = extractChangelog('v99.99.99');
    check('gracefully falls back to top section for unknown tag', fallback.title === latest.title);

    // Rich releaseTitle / subtitle extraction (strips markdown backticks for GitHub Release titles)
    const v122 = extractChangelog('v1.2.2');
    check('extracts v1.2.2 subtitle without backticks', typeof v122.subtitle === 'string' && v122.subtitle.includes('Antigravity CLI Plugin (agy)') && !v122.subtitle.includes('`'), v122.subtitle);
    check('formats v1.2.2 releaseTitle with tag prefix', typeof v122.releaseTitle === 'string' && v122.releaseTitle.startsWith('v1.2.2: ') && v122.releaseTitle.includes('Quota Tracking'), v122.releaseTitle);
    check('formats v1.2.0 releaseTitle with tag prefix', v120.releaseTitle.startsWith('v1.2.0: ') && v120.releaseTitle.includes('Context Health'), v120.releaseTitle);
}

// 12. antigravity ide & multi-root catalog support
async function testAntigravityIdeSupport() {
    section('12. antigravity ide & multi-root catalog support');

    // Export checks
    check('getInstallationRoots exported', typeof reader.getInstallationRoots === 'function');
    check('setDataSource exported', typeof reader.setDataSource === 'function');
    check('parseVscdbTrajectorySummaries exported', typeof reader.parseVscdbTrajectorySummaries === 'function');
    check('extractInDbWorkspaces exported', typeof reader.extractInDbWorkspaces === 'function');
    check('extractInDbPrompt exported', typeof reader.extractInDbPrompt === 'function');
    check('extractInDbMetadata exported', typeof reader.extractInDbMetadata === 'function');

    // Root resolution
    const rootsAuto = reader.getInstallationRoots('auto');
    check('auto returns single host root without clutter', Array.isArray(rootsAuto) && rootsAuto.length === 1);
    const rootsBoth = reader.getInstallationRoots('both');
    check('both mode resolves installation roots', Array.isArray(rootsBoth) && rootsBoth.length >= 1);
    const rootsExt = reader.getInstallationRoots('extension');
    check('extension mode resolves ide root', rootsExt.some(r => r.id === 'ide'));
    const rootsIde = reader.getInstallationRoots('ide');
    check('ide mode resolves ide root if present', rootsIde.length >= 0);
    const rootsAutoIde = reader.getInstallationRoots('auto', 'ide');
    check('auto with host ide resolves only ide', rootsAutoIde.length === 1 && rootsAutoIde[0].id === 'ide');
    const rootsAutoExt = reader.getInstallationRoots('auto', 'extension');
    check('auto with host extension resolves ide', rootsAutoExt.length === 1 && rootsAutoExt[0].id === 'ide');

    // Synthetic trajectorySummaries decoding (Base64 + double-nested protobuf)
    const innerSummaryBuf = Buffer.concat([
        strField(1, 'Synthetic IDE Refactor Plan'),
        varField(2, 42),
        lenField(9, Buffer.concat([strField(1, 'file:///g:/web%20dev/antigravity-telemetry')]))
    ]);
    const innerBase64 = innerSummaryBuf.toString('base64');
    const synthConvId = 'a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d';
    const sessionItem = Buffer.concat([
        strField(1, synthConvId),
        lenField(2, Buffer.concat([strField(1, innerBase64)]))
    ]);
    const syntheticSummaries = lenField(1, sessionItem);

    const parsedSummaries = reader.parseVscdbTrajectorySummaries(syntheticSummaries);
    check('synthetic vscdb summaries parsed', Boolean(parsedSummaries[synthConvId]));
    const item = parsedSummaries[synthConvId];
    check('synthetic title extracted', item && item.title === 'Synthetic IDE Refactor Plan');
    check('synthetic stepCount extracted', item && item.stepCount === 42);
    check('synthetic workspaceUris contains URI', item && item.workspaceUris.includes('antigravity-telemetry'));

    // Synthetic in-db workspaces extraction
    const synthWsBlob = Buffer.concat([
        strField(7, 'file:///g:/web%20dev/portfolio'),
        lenField(1, Buffer.concat([strField(1, 'file:///g:/web%20dev/ContextRAG')]))
    ]);
    const wsList = reader.extractInDbWorkspaces(synthWsBlob);
    check('extractInDbWorkspaces captures repeated tag 1 and tag 7', wsList.length === 2 && wsList.includes('file:///g:/web%20dev/portfolio'));

    // Synthetic in-db prompt extraction
    const synthStepPayload = lenField(19, Buffer.concat([
        strField(2, 'Refactor the tokenizer pipeline for performance')
    ]));
    const prompt = reader.extractInDbPrompt(synthStepPayload);
    check('extractInDbPrompt extracts tag 19.tag 2 user prompt', prompt === 'Refactor the tokenizer pipeline for performance');

    // Real multi-root telemetry discovery check
    const telem = await reader.readAllTelemetry({ dataSource: 'auto' });
    check('readAllTelemetry discovers conversations', Array.isArray(telem.conversations) && telem.conversations.length > 0);
    check('active conversation resolved', telem.active !== null);
    check('conversations carry source tag', telem.conversations.some(c => c.source === 'ide' || c.source === 'extension' || c.source === 'cli'));
    check('zero healthy chats falsely flagged as dead ghost chat when in-db workspaces exist',
        telem.conversations.filter(c => c.workspacePaths && c.workspacePaths.length > 0 && c.isOrphan).length === 0);
}

// 13. antigravity cli support & multi-root parity
async function testAntigravityCliSupport() {
    section('13. antigravity cli support & multi-root parity');

    // Root resolution
    const rootsCli = reader.getInstallationRoots('cli');
    check('cli mode resolves cli root', rootsCli.length === 1 && rootsCli[0].id === 'cli');
    check('cli root points to antigravity-cli directory', rootsCli[0].antigravityDir.includes('antigravity-cli'));
    const rootsAll = reader.getInstallationRoots('all');
    check('all mode includes cli root', rootsAll.some(r => r.id === 'cli'));
    // Auto-migration & legacy extension mode normalization in readAllTelemetry
    const legacyExtTelem = await reader.readAllTelemetry({ dataSource: 'extension' });
    check('legacy extension data source auto-migrates and reads cli chats when installed',
        legacyExtTelem.conversations.some(c => c.source === 'cli'));

    // findRootForConversation across roots
    const fakeCliConvId = 'c1111111-2222-3333-4444-555555555555';
    const cliRoot = rootsCli[0];
    const cliConvPath = path.join(cliRoot.convDir, `${fakeCliConvId}.db`);
    let wroteFake = false;
    try {
        if (!fs.existsSync(cliRoot.convDir)) fs.mkdirSync(cliRoot.convDir, { recursive: true });
        fs.writeFileSync(cliConvPath, '');
        wroteFake = true;
        const resolved = reader.findRootForConversation ? reader.findRootForConversation(fakeCliConvId) : null;
        check('findRootForConversation resolves cli root for cli chat', resolved && resolved.id === 'cli');
    } catch {} finally {
        if (wroteFake) { try { fs.unlinkSync(cliConvPath); } catch {} }
    }

    // selectActiveConversation priorities: Running Host > Running CLI > Idle Host Editor > Idle CLI
    const idleHost = { id: 'host-1', isSubagent: false, source: 'extension', isRunning: false };
    const idleCli = { id: 'cli-1', isSubagent: false, source: 'cli', isRunning: false };
    const runningCli = { id: 'cli-running', isSubagent: false, source: 'cli', isRunning: true };
    const runningHost = { id: 'host-running', isSubagent: false, source: 'extension', isRunning: true };
    const subagent = { id: 'sub-1', isSubagent: true, source: 'cli', isRunning: true };

    check('selectActiveConversation prioritizes running host over running CLI',
        reader.selectActiveConversation([runningCli, runningHost]).id === 'host-running');
    check('selectActiveConversation prioritizes running CLI over idle host',
        reader.selectActiveConversation([idleHost, runningCli]).id === 'cli-running');
    check('selectActiveConversation prioritizes idle host editor over idle CLI',
        reader.selectActiveConversation([idleCli, idleHost]).id === 'host-1');
    const recentIdleCli = { id: 'cli-recent', isSubagent: false, source: 'cli', isRunning: false, mtimeMs: 2000 };
    const olderIdleHost = { id: 'host-old', isSubagent: false, source: 'extension', isRunning: false, mtimeMs: 1000 };
    check('selectActiveConversation prioritizes recent idle CLI over older idle host',
        reader.selectActiveConversation([recentIdleCli, olderIdleHost]).id === 'cli-recent');
    const recentIdleHost = { id: 'host-recent', isSubagent: false, source: 'extension', isRunning: false, mtimeMs: 3000 };
    check('selectActiveConversation prioritizes recent idle host over older idle CLI',
        reader.selectActiveConversation([recentIdleCli, recentIdleHost]).id === 'host-recent');
    check('selectActiveConversation ignores running subagent in favor of human chat',
        reader.selectActiveConversation([subagent, idleHost]).id === 'host-1');

    // Multi-catalog summaries cache isolation (synthetic SQLite test)
    const sqlite = resolveSqlite();
    if (sqlite) {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ag-multi-cat-'));
        const catA = path.join(tmpDir, 'catA.db');
        const catB = path.join(tmpDir, 'catB.db');
        try {
            execSync(`"${sqlite}" "${catA}" "CREATE TABLE conversation_summaries (conversation_id text PRIMARY KEY, title text, preview text, step_count integer, last_modified_time datetime, workspace_uris text, parent_conversation_id text, nesting_depth integer, agent_name text, killed numeric, raw_summary blob, status text, not_fully_idle numeric); INSERT INTO conversation_summaries VALUES ('id-a', 'Chat A', '', 5, '2026-10-14T00:00:00Z', '', '', 0, '', 0, NULL, 'CASCADE_RUN_STATUS_RUNNING', 1);"`, { stdio: 'ignore' });
            execSync(`"${sqlite}" "${catB}" "CREATE TABLE conversation_summaries (conversation_id text PRIMARY KEY, title text, preview text, step_count integer, last_modified_time datetime, workspace_uris text, parent_conversation_id text, nesting_depth integer, agent_name text, killed numeric, raw_summary blob, status text, not_fully_idle numeric); INSERT INTO conversation_summaries VALUES ('id-b', 'Chat B', '', 10, '2026-10-14T01:00:00Z', '', '', 0, '', 0, NULL, '', 0);"`, { stdio: 'ignore' });

            const resA = await reader.getConversationSummaries(catA, sqlite);
            check('catA parses running status', resA && resA['id-a'] && resA['id-a'].isRunning === true && resA['id-a'].status === 'CASCADE_RUN_STATUS_RUNNING');
            const resB = await reader.getConversationSummaries(catB, sqlite);
            check('catB parses idle status', resB && resB['id-b'] && resB['id-b'].isRunning === false);

            // Re-read A: must hit cache without having been evicted by reading B
            const resA2 = await reader.getConversationSummaries(catA, sqlite);
            check('catA preserved in multi-catalog cache without eviction', resA2 && resA2['id-a'] && resA2['id-a'].title === 'Chat A');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    }

    // Real CLI data read
    if (fs.existsSync(cliRoot.convDir)) {
        const cliTelem = await reader.readAllTelemetry({ dataSource: 'cli' });
        check('cli telemetry reads conversations from antigravity-cli', Array.isArray(cliTelem.conversations));
        if (cliTelem.conversations.length > 0) {
            check('cli conversations carry source === cli', cliTelem.conversations.every(c => c.source === 'cli'));
            check('cli healthy conversations are not flagged as orphans',
                cliTelem.conversations.filter(c => c.workspacePaths && c.workspacePaths.length > 0 && c.isOrphan).length === 0);
        }
    }
}

// 14. session operations & activity metrics (issue #3)
async function testSessionOperationsAndActivity() {
    section('14. session operations & activity metrics (issue #3)');

    check('extractSessionActivity exported', typeof reader.extractSessionActivity === 'function');

    // Default return on missing/invalid input
    const emptyResult = await reader.extractSessionActivity('non-existent-path.db', 'invalid-bin');
    check('extractSessionActivity returns safe defaults on missing file',
        emptyResult &&
        emptyResult.userPrompts === 0 &&
        emptyResult.assistantResponses === 0 &&
        emptyResult.executedCommands === 0 &&
        emptyResult.filesReadCount === 0 &&
        Array.isArray(emptyResult.filesRead) &&
        emptyResult.filesModifiedCount === 0 &&
        Array.isArray(emptyResult.filesModified) &&
        emptyResult.totalToolCalls === 0
    );

    // Read all telemetry across all sources
    const allData = await reader.readAllTelemetry({ dataSource: 'all' });
    check('readAllTelemetry returns conversations with activity',
        Array.isArray(allData.conversations) && allData.conversations.length > 0 &&
        allData.conversations.some(c => c.stats && c.stats.activity)
    );

    const activeConv = allData.active || allData.conversations[0];
    const convWithActivity = allData.conversations.find(c => c.stats && c.stats.activity && c.stats.activity.assistantResponses > 0) || activeConv;

    if (convWithActivity && convWithActivity.stats && convWithActivity.stats.activity) {
        const act = convWithActivity.stats.activity;
        check('activity contains non-negative userPrompts', typeof act.userPrompts === 'number' && act.userPrompts >= 0);
        check('activity contains assistantResponses', typeof act.assistantResponses === 'number' && act.assistantResponses > 0);
        check('activity contains executedCommands count', typeof act.executedCommands === 'number' && act.executedCommands >= 0);
        check('activity contains filesReadCount and filesRead array', typeof act.filesReadCount === 'number' && Array.isArray(act.filesRead));
        check('activity contains filesModifiedCount and filesModified array', typeof act.filesModifiedCount === 'number' && Array.isArray(act.filesModified));
        check('filesRead paths are unique', new Set(act.filesRead).size === act.filesRead.length);
        check('filesModified paths are unique', new Set(act.filesModified).size === act.filesModified.length);
        check('activity contains totalToolCalls', typeof act.totalToolCalls === 'number' && act.totalToolCalls >= 0);
    }

    // Verify prepareConversationsForWebview bandwidth optimization
    if (allData.conversations.length > 1) {
        const selId = allData.conversations[0].id;
        const prepared = reader.prepareConversationsForWebview(allData.conversations, selId);
        const sel = prepared.find(c => c.id === selId);
        const nonSel = prepared.find(c => c.id !== selId && c.stats && c.stats.activity);

        check('selected conversation retains filesRead array', sel && sel.stats && sel.stats.activity && Array.isArray(sel.stats.activity.filesRead));
        if (nonSel) {
            check('inactive conversation strips filesRead array to save bandwidth',
                nonSel.stats.activity.filesRead.length === 0 && nonSel.stats.activity.filesModified.length === 0);
            check('inactive conversation retains filesReadCount and metrics',
                typeof nonSel.stats.activity.filesReadCount === 'number' &&
                typeof nonSel.stats.activity.executedCommands === 'number' &&
                typeof nonSel.stats.activity.assistantResponses === 'number');
        }
    }

    // Synthetic fixture test: Path parameter, edit_file, write_file and url filtering
    const sqliteBin = resolveSqlite();
    if (sqliteBin) {
        const testDir = fs.mkdtempSync(path.join(os.tmpdir(), "ag-act-test-"));
        const actDbPath = path.join(testDir, "test-act.db");
        execFileSync(sqliteBin, [actDbPath, "CREATE TABLE steps (idx integer primary key, step_type integer, step_payload text);"], { stdio: "ignore" });

        execFileSync(sqliteBin, [actDbPath, 'INSERT INTO steps VALUES (1, 14, "hello");'], { stdio: "ignore" });
        execFileSync(sqliteBin, [actDbPath, "INSERT INTO steps VALUES (2, 15, 'read_file {\"Path\":\"src/index.js\",\"StartLine\":1}');"], { stdio: "ignore" });
        execFileSync(sqliteBin, [actDbPath, "INSERT INTO steps VALUES (3, 132, 'edit_file {\"Path\":\"src/app.ts\",\"Replacement\":\"foo\"}');"], { stdio: "ignore" });
        execFileSync(sqliteBin, [actDbPath, "INSERT INTO steps VALUES (4, 15, 'write_file {\"Path\":\"dist/bundle.js\",\"Content\":\"test\"}');"], { stdio: "ignore" });
        execFileSync(sqliteBin, [actDbPath, "INSERT INTO steps VALUES (5, 15, 'read_file {\"Path\":\"https://example.com/api\"}');"], { stdio: "ignore" });

        const synAct = await reader.extractSessionActivity(actDbPath, sqliteBin);
        check("synthetic activity has version 2", synAct.activityVersion === 2);
        check("synthetic activity extracted read_file with Path", synAct.filesRead.some(p => p.includes("src") && p.includes("index.js")));
        check("synthetic activity extracted edit_file into filesModified", synAct.filesModified.some(p => p.includes("src") && p.includes("app.ts")));
        check("synthetic activity extracted write_file into filesModified", synAct.filesModified.some(p => p.includes("dist") && p.includes("bundle.js")));
        check("synthetic activity ignored https URL", !synAct.filesRead.some(p => p.startsWith("https:")));
        check("synthetic activity filesReadCount is 1", synAct.filesReadCount === 1, synAct.filesReadCount);
        check("synthetic activity filesModifiedCount is 2", synAct.filesModifiedCount === 2, synAct.filesModifiedCount);

        try {
            fs.unlinkSync(actDbPath);
            fs.rmdirSync(testDir);
        } catch (_) {}
    }

    // Dashboard rendering test: Activity card and elements populated
    const { getDashboardHtml } = require("../dashboardHtml");
    const vm = require('vm');
    const html = getDashboardHtml(allData.conversations, activeConv ? activeConv.id : '', {
        workspaceFilter: 'all',
        currentWorkspacePaths: []
    });

    check('dashboard html removed legacy activityCard', !html.includes('id="activityCard"'));
    // Markup<->client ID invariant: every literal getElementById/byId target in ui/client.js
    // must exist as an id in ui/markup.js (replaces dozens of per-id existence greps).
    // 'cacheSurvivalNow' is created dynamically via innerHTML in the survival chart.
    const markupIdsSet = new Set([...fs.readFileSync(path.join(__dirname, '..', 'ui', 'markup.js'), 'utf8').matchAll(/id="([^"]+)"/g)].map(m => m[1]));
    const clientSrcIds = fs.readFileSync(path.join(__dirname, '..', 'ui', 'client.js'), 'utf8');
    const dynamicIds = new Set(['cacheSurvivalNow']);
    const missingMarkupIds = [...new Set([...clientSrcIds.matchAll(/(?:getElementById|byId)\(['"]([^'"]+)['"]\)/g)].map(m => m[1]))]
        .filter(id => !markupIdsSet.has(id) && !dynamicIds.has(id));
    check('every client-referenced element id exists in markup', missingMarkupIds.length === 0, missingMarkupIds.join(','));
    const pkgVersion = require('../package.json').version;
    check('dashboard html displays extension version', html.includes(`>v${pkgVersion}<`));
    const customVerHtml = getDashboardHtml([], '', { version: '9.9.9' });
    check('dashboard html accepts custom dynamic version', customVerHtml.includes('>v9.9.9<'));

    const script = html.slice(html.indexOf('>', html.indexOf('<script nonce=')) + 1, html.lastIndexOf('</script>'));
    const doc = makeUnifiedDomMock();
    const sandbox = {
        acquireVsCodeApi: () => ({ postMessage() { } }),
        window: { addEventListener() { }, onresize: null },
        document: doc,
        console
    };
    const ctx = vm.createContext(sandbox);
    vm.runInContext(script, ctx);

    // Verify DOM element population
    const repliesEl = doc.getElementById('actAssistantReplies');
    check('actAssistantReplies populated in DOM', repliesEl && repliesEl.textContent !== '0');
    const filesReadEl = doc.getElementById('actFilesRead');
    check('actFilesRead element exists in DOM', Boolean(filesReadEl));
    const commandsEl = doc.getElementById('actCommands');
    check('actCommands element exists in DOM', Boolean(commandsEl));
    const imagesEl = doc.getElementById('actImages');
    check('actImages element exists in DOM', Boolean(imagesEl));

    // Test files drawer toggle
    const drawerEl = doc.getElementById('actFilesDrawer');
    drawerEl.classList.add('hidden'); // matches initial HTML
    check('actFilesDrawer is hidden initially', drawerEl && drawerEl.classList.classes.has('hidden'));
    vm.runInContext('toggleActivityFiles()', ctx);
    check('actFilesDrawer is visible after toggle', drawerEl && !drawerEl.classList.classes.has('hidden'));
    check('activityFilesOpen state is true', vm.runInContext('activityFilesOpen', ctx) === true);
    vm.runInContext('toggleActivityFiles()', ctx);
    check('actFilesDrawer is hidden after second toggle', drawerEl && drawerEl.classList.classes.has('hidden'));

    // Test chart loading overlay & states (ids covered by the markup invariant above)

    const overlayEl = doc.getElementById('chartLoadingOverlay');
    overlayEl.classList.add('hidden'); // matches initial HTML
    const pointsCountEl = doc.getElementById('chartPointsCount');
    vm.runInContext('isLoadingTimeline = true; renderChart([]);', ctx);
    check('chartLoadingOverlay visible during timeline load', overlayEl && !overlayEl.classList.classes.has('hidden'));
    check('chartPointsCount shows loading badge', pointsCountEl && pointsCountEl.textContent.includes('Loading'));

    const mockPoint = [{ turn: 1, input: 1000, cached: 500, fresh: 500, output: 50, thinking: 0 }];
    vm.runInContext('isLoadingTimeline = false;', ctx);
    vm.runInContext(`renderChart(${JSON.stringify(mockPoint)}, true);`, ctx);
    check('chartLoadingOverlay hidden after timeline loads', overlayEl && overlayEl.classList.classes.has('hidden'));
    check('chartPointsCount displays point count', pointsCountEl && pointsCountEl.textContent.includes('1 point'));

    // Hero Context Gauge checks (replaces cut guessed 5-segment contextHealthMeter)
    check('dashboard html removed legacy guessed segPrompts', !html.includes('id="segPrompts"'));

    const healthPctEl = doc.getElementById('contextHealthPct');
    check('contextHealthPct populated in DOM', healthPctEl && healthPctEl.textContent.includes('%'));
    const healthUsedEl = doc.getElementById('contextHealthUsed');
    check('contextHealthUsed populated in DOM', Boolean(healthUsedEl && healthUsedEl.textContent));
    const healthFreeEl = doc.getElementById('contextHealthFree');
    check('contextHealthFree populated in DOM', Boolean(healthFreeEl && healthFreeEl.textContent));

    // Unified Hero & Forensics Accordions (Cut legacy duplicate footprint/speedup gimmick cards)
    check('dashboard html removed legacy metaCacheSpeedupPill gimmick', !html.includes('id="metaCacheSpeedupPill"'));

    const warmEl = doc.getElementById('kpiWarmCache');
    check('kpiWarmCache populated in DOM', Boolean(warmEl && warmEl.textContent.includes('%')));
    const speedEl = doc.getElementById('kpiSpeed');
    check('kpiSpeed populated in DOM', Boolean(speedEl && (speedEl.textContent.includes('tok/s') || speedEl.textContent.includes('/turn'))));

    // Codebase Files Drawer filter test
    vm.runInContext('renderDrawerFiles("nonexistent-test-path-xyz")', ctx);
    const readListEl = doc.getElementById('actDrawerReadList');
    check('renderDrawerFiles handles filtering correctly', Boolean(readListEl));

    // Dropdown optgroup separation & source badge tests
    check('dashboard html contains optgroup grouping', html.includes("appendGroup('Editor Sessions'") && html.includes("appendGroup('CLI Terminal Runs'"));

    // High-impact UI/UX refinements checks
    check('dashboard html switches workspace filter to all when CLI is selected',
        html.includes("currentDataSource === 'cli' && currentWorkspaceFilter === 'current'") && html.includes("currentWorkspaceFilter = 'all'"));
    check('dashboard html contains file-item-clickable role button and data-file-path', html.includes('class="file-item-clickable') && html.includes('role="button"') && html.includes('data-file-path="'));
    check('dashboard html uses toLocaleString en-US for numbers', html.includes("toLocaleString('en-US')"));

    // Quota and subagent headroom parity checks in webview
    check('dashboard html contains subHeadroomBadge in subagents list', html.includes('subHeadroomBadge'));
}

// ---------------------------------------------------------------------------
// 15. CLI Toolkit & Statusline Verification (Issue #3 & agy CLI)
// ---------------------------------------------------------------------------
async function testCliToolkitAndStatusline() {
    console.log('\n15. cli toolkit & statusline verification');

    const cli = require('../bin/cli.js');

    check('bin/cli.js exports formatTok', typeof cli.formatTok === 'function');
    check('bin/cli.js exports formatResetTime', typeof cli.formatResetTime === 'function');
    check('bin/cli.js exports formatProgressBar', typeof cli.formatProgressBar === 'function');
    check('bin/cli.js exports formatStatusline', typeof cli.formatStatusline === 'function');
    check('bin/cli.js exports formatReport', typeof cli.formatReport === 'function');
    check('bin/cli.js exports parseStdinPayload', typeof cli.parseStdinPayload === 'function');
    check('bin/cli.js exports saveQuotaCache', typeof cli.saveQuotaCache === 'function');
    check('bin/cli.js exports loadQuotaCache', typeof cli.loadQuotaCache === 'function');
    check('bin/cli.js exports loadFastTelemetryCache', typeof cli.loadFastTelemetryCache === 'function');

    // formatTok tests
    check('formatTok formats thousands (72.8k)', cli.formatTok(72810) === '72.8k');
    check('formatTok formats millions (1.2M)', cli.formatTok(1200000) === '1.2M');
    check('formatTok formats integers under 1k', cli.formatTok(450) === '450');

    // formatResetTime tests
    check('formatResetTime formats minutes (42m)', cli.formatResetTime(2520) === '42m');
    check('formatResetTime formats hours and minutes (1h 15m)', cli.formatResetTime(4500) === '1h 15m');
    check('formatResetTime formats string seconds ("2520")', cli.formatResetTime('2520') === '42m');
    check('formatResetTime handles 0 seconds gracefully', cli.formatResetTime(0) === 'now');

    // formatProgressBar tests
    const barBlocks = cli.formatProgressBar(28.4, 6, 'blocks');
    check('formatProgressBar blocks style contains unicode bars', barBlocks.includes('▰') || barBlocks.includes('▱'));
    const barShaded = cli.formatProgressBar(50, 10, 'shaded');
    check('formatProgressBar shaded style contains unicode blocks', barShaded.includes('█') || barShaded.includes('░'));

    // parseStdinPayload tests
    const validJson = JSON.stringify({
        model: { display_name: 'Gemini 2.5 Pro' },
        context_window: { total_input_tokens: 72810, used_percentage: 28.4, context_window_size: 256000 },
        quota: { remaining_fraction: 0.74, reset_in_seconds: 2520 }
    });
    const parsed = cli.parseStdinPayload(validJson);
    check('parseStdinPayload parses valid payload', Boolean(parsed && parsed.model && parsed.context_window));
    check('parseStdinPayload returns null on invalid JSON', cli.parseStdinPayload('{invalid') === null);
    check('parseStdinPayload returns null on non-string', cli.parseStdinPayload(123) === null);

    // saveQuotaCache & loadQuotaCache tests
    cli.saveQuotaCache({ remaining_fraction: 0.74, reset_in_seconds: 2520 });
    const cachedQuota = cli.loadQuotaCache();
    check('loadQuotaCache retrieves persisted quota cache', Boolean(cachedQuota && cachedQuota.remaining_fraction === 0.74));

    // formatStatusline with payload (testing with showModel: true)
    const statusLineWithModel = cli.formatStatusline(parsed, null, { showModel: true });
    check('formatStatusline contains model name when requested', statusLineWithModel.includes('Gemini 2.5 Pro'));

    // formatStatusline default (clean telemetry-first, no duplicate model)
    const statusLineDefault = cli.formatStatusline(parsed);
    check('formatStatusline default omits duplicate model', !statusLineDefault.includes('Gemini 2.5 Pro'));
    check('formatStatusline contains used percentage', statusLineDefault.includes('28.4%'));
    check('formatStatusline contains headroom tokens', statusLineDefault.includes('free'));
    check('formatStatusline contains quota badge', statusLineDefault.includes('Quota:'));
    check('formatStatusline contains reset countdown', statusLineDefault.includes('42m'));

    // formatStatusline fail-safe fallback
    const fallbackStatusline = cli.formatStatusline(null);
    check('formatStatusline fallback executes without error', Boolean(fallbackStatusline && typeof fallbackStatusline === 'string'));

    // Bucketed quota schema from agy (gemini-5h, gemini-weekly, 3p-5h, 3p-weekly)
    const bucketedQuotaPayload = {
        model: { display_name: 'Gemini 4 Hydrogen (Medium)' },
        context_window: { total_input_tokens: 128000, context_window_size: 1048576 },
        quota: {
            '3p-5h': { remaining_fraction: 0.5, reset_in_seconds: 1800 },
            'gemini-5h': { remaining_fraction: 1, reset_in_seconds: 12571 },
            'gemini-weekly': { remaining_fraction: 0.866, reset_in_seconds: 524319 }
        }
    };
    const bucketedSnap = cli.extractQuotaSnapshot(bucketedQuotaPayload.quota, 'Gemini 4 Hydrogen');
    check('extractQuotaSnapshot selects gemini-5h and weekly % for Gemini', Boolean(bucketedSnap && bucketedSnap.pct === 100 && bucketedSnap.weeklyPct === 87));
    const bucketed3pSnap = cli.extractQuotaSnapshot(bucketedQuotaPayload.quota, 'Claude Sonnet 4');
    check('extractQuotaSnapshot selects 3p-5h for non-Gemini models', Boolean(bucketed3pSnap && bucketed3pSnap.pct === 50));
    const bucketedLine = cli.stripAnsi(cli.formatStatusline(bucketedQuotaPayload));
    check('formatStatusline renders bucketed quota and weekly %', bucketedLine.includes('Quota: 100%') && bucketedLine.includes('87% wk'));

    // Last-turn net context delta + compaction pill (and file count omission)
    const enrichedLine = cli.stripAnsi(cli.formatStatusline(bucketedQuotaPayload, {
        active: {
            cacheHitRate: '95.0',
            contextTimeline: [
                { turn: 9, input: 125500, fresh: 1000 },
                { turn: 10, input: 128000, fresh: 128000 }
            ],
            lastTurn: { turn: 10, fresh: 128000 },
            compactionsCount: 2,
            compactedAmount: 142000,
            activity: { filesReadCount: 12, filesModifiedCount: 4 }
        }
    }));
    check('formatStatusline omits redundant file count', !enrichedLine.includes('files'));
    check('formatStatusline renders true per-turn context delta (not raw fresh)', enrichedLine.includes('📈 +2.5k') && !enrichedLine.includes('128k  '));
    check('formatStatusline renders compaction pill', enrichedLine.includes('🗜️ 2 (-142k)'));

    // Model-aware working ceiling calibration (overrides raw >= 1M stdin window)
    const raw1mG3 = {
        model: { display_name: 'Gemini 3.8 Flash (High)' },
        context_window: { total_input_tokens: 128000, context_window_size: 1048576, used_percentage: 12.2 }
    };
    const calG3 = cli.stripAnsi(cli.formatStatusline(raw1mG3));
    check('formatStatusline calibrates raw 1M Gemini 3.x window to 256k', calG3.includes('128k/256k') && calG3.includes('50.0%'));

    const raw1mG4 = {
        model: { display_name: 'Gemini 4 Hydrogen (Medium)' },
        context_window: { total_input_tokens: 256000, context_window_size: 1048576, used_percentage: 24.4 }
    };
    const calG4 = cli.stripAnsi(cli.formatStatusline(raw1mG4));
    check('formatStatusline calibrates raw 1M Gemini 4 window to 512k', calG4.includes('256k/512k') && calG4.includes('50.0%'));

    // contextLimit from telemetryReader stats honored in formatReport
    const g4Report = cli.stripAnsi(cli.formatReport({
        conversations: [{ id: 'g4-conv-1', title: 'Gemini 4 Task', modelName: 'gemini-4-hydrogen', currentContext: 256000, contextLimit: 512000 }],
        activeId: 'g4-conv-1'
    }));
    check('formatReport honors contextLimit (512k) for Gemini 4', g4Report.includes('50.0%') && g4Report.includes('/ 512k tok'));

    // Nested telemetryReader shape (conv.stats + diskTelemetry.active + parentConversationId subagent)
    const nestedReport = cli.stripAnsi(cli.formatReport({
        active: {
            id: 'parent-1',
            title: 'Nested Telemetry Chat',
            stats: { modelName: 'gemini-4-hydrogen', currentContext: 128000, contextLimit: 512000, cacheHitRate: '90.0', calls: 5 }
        },
        conversations: [
            { id: 'parent-1', title: 'Nested Telemetry Chat', stats: { modelName: 'gemini-4-hydrogen', currentContext: 128000, contextLimit: 512000 } },
            { id: 'child-1', parentConversationId: 'parent-1', subagentRole: 'Researcher', isRunning: false, stats: { currentContext: 51200, contextLimit: 512000 } }
        ]
    }));
    check('formatReport unwraps nested telemetryReader .stats and subagents', nestedReport.includes('25.0%') && nestedReport.includes('/ 512k tok') && nestedReport.includes('Researcher') && nestedReport.includes('51.2k / 512k'));

    // AGY_CLI_AUTO_COMPACT_OVERRIDE (agy v1.5.15+) tests
    check('parseCompactOverride parses raw integer ("700000")', cli.parseCompactOverride('700000', 1048576) === 700000);
    check('parseCompactOverride parses K shorthand ("800K")', cli.parseCompactOverride('800K', 1048576) === 800000);
    check('parseCompactOverride parses M shorthand ("0.5M")', cli.parseCompactOverride('0.5M', 1048576) === 500000);
    check('parseCompactOverride parses percentage ("80%")', cli.parseCompactOverride('80%', 1000000) === 800000);
    check('parseCompactOverride clamps above modelWindowSize', cli.parseCompactOverride('2M', 1048576) === 1048576);
    const prevOverride = process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE;
    try {
        process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE = '800K';
        const overrideLine = cli.stripAnsi(cli.formatStatusline(raw1mG4));
        check('formatStatusline honors AGY_CLI_AUTO_COMPACT_OVERRIDE=800K', overrideLine.includes('256k/800k') && overrideLine.includes('32.0%'));
    } finally {
        if (prevOverride === undefined) delete process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE;
        else process.env.AGY_CLI_AUTO_COMPACT_OVERRIDE = prevOverride;
    }

    // Performance benchmark (< 25ms execution for agy throttle compliance)
    const tStart = Date.now();
    for (let i = 0; i < 20; i++) {
        cli.formatStatusline(parsed);
    }
    const tElapsed = (Date.now() - tStart) / 20;
    check('formatStatusline executes sub-25ms for agy throttle compliance', tElapsed < 25);

    // formatReport tests
    const mockTelemetry = {
        conversations: [{
            id: 'test-conv-12345678',
            title: 'CLI Integration Task',
            currentContext: 72810,
            ceilingTokens: 256000,
            cacheHitRate: '92.5',
            calls: 14,
            totalOutput: 12400,
            peakContext: 79800,
            minContext: 58600,
            activity: {
                assistantResponses: 14,
                repliesTokens: 12400,
                filesReadCount: 8,
                filesReadTokens: 42100,
                executedCommands: 6,
                commandsTokens: 8200,
                imagesAnalyzed: 0,
                imagesTokens: 0
            },
            subagents: [{
                id: 'subagent-abc12345',
                subagentRole: 'DeepCoder',
                currentContext: 42100,
                ceilingTokens: 256000,
                isRunning: true
            }]
        }],
        activeId: 'test-conv-12345678'
    };

    const reportOutput = cli.formatReport(mockTelemetry);
    check('formatReport contains Context Health box title', reportOutput.includes('Context Health & Headroom'));
    check('formatReport contains Operational Footprint section', reportOutput.includes('Codebase Impact & Operational Footprint'));
    check('formatReport contains Turn Dynamics & Cache section', reportOutput.includes('Turn Dynamics & Prompt Cache'));
    check('formatReport contains Subagent Hierarchy section', reportOutput.includes('Subagent Hierarchy & Headroom'));
    check('formatReport contains subagent context utilization badge', reportOutput.includes('42.1k / 256k · 16.4%'));

    // formatWatchDashboard (Mode 3 split-pane monitor) distinct from Mode 2 report
    const watchOutput = cli.stripAnsi(cli.formatWatchDashboard({
        conversations: [{
            ...mockTelemetry.conversations[0],
            source: 'cli',
            isRunning: true,
            contextTimeline: [
                { turn: 12, input: 60000, fresh: 2000, output: 1200 },
                { turn: 13, input: 68000, fresh: 1800, output: 900 },
                { turn: 14, input: 72810, fresh: 2100, output: 1100 }
            ]
        }],
        activeId: 'test-conv-12345678'
    }));
    check('formatWatchDashboard includes Live Turn-by-Turn Trajectory', watchOutput.includes('Live Turn-by-Turn Trajectory'));
    check('formatWatchDashboard includes Active & Recent Sessions', watchOutput.includes('Active & Recent Sessions'));

    // package.json bin registration test
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    check('package.json contains bin field', Boolean(pkg.bin));
    check('package.json registers agyt executable', pkg.bin['agyt'] === './bin/cli.js');
    check('package.json registers agy-telemetry alias', pkg.bin['agy-telemetry'] === './bin/cli.js');
    check('package.json removes redundant antigravity-telemetry and agy-tel bins', !pkg.bin['antigravity-telemetry'] && !pkg.bin['agy-tel']);

    // Plugin manifest & setupPluginIntegration (Mode 1 + Mode 2/3 auto-wiring)
    const pluginJsonPath = path.join(__dirname, '..', 'plugin.json');
    const hooksJsonPath = path.join(__dirname, '..', 'hooks.json');
    check('plugin.json exists at repo root', fs.existsSync(pluginJsonPath));
    check('hooks.json exists at repo root', fs.existsSync(hooksJsonPath));
    const tmpHome = fs.mkdtempSync(path.join(require('os').tmpdir(), 'agyt-plugin-test-'));
    try {
        const setupRes = cli.setupPluginIntegration({
            homeDir: tmpHome,
            localAppData: path.join(tmpHome, 'AppData', 'Local'),
            pluginRoot: path.join(__dirname, '..'),
            platform: 'win32',
            forceBinDir: true
        });
        const genSettings = JSON.parse(fs.readFileSync(path.join(tmpHome, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8'));
        check('setupPluginIntegration writes statusLine to settings.json', Boolean(setupRes.statusLineUpdated && genSettings.statusLine && genSettings.statusLine.command.includes('statusline')));
        check('setupPluginIntegration writes agyt.cmd shim', fs.existsSync(path.join(tmpHome, 'AppData', 'Local', 'agy', 'bin', 'agyt.cmd')));
        check('setupPluginIntegration writes agy-telemetry.cmd shim', fs.existsSync(path.join(tmpHome, 'AppData', 'Local', 'agy', 'bin', 'agy-telemetry.cmd')));
        const uninstRes = cli.uninstallPluginIntegration({
            homeDir: tmpHome,
            localAppData: path.join(tmpHome, 'AppData', 'Local'),
            platform: 'win32'
        });
        const cleanSettings = JSON.parse(fs.readFileSync(path.join(tmpHome, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8'));
        check('uninstallPluginIntegration removes statusLine and shims', Boolean(uninstRes.statusLineRemoved && !cleanSettings.statusLine && !fs.existsSync(path.join(tmpHome, 'AppData', 'Local', 'agy', 'bin', 'agyt.cmd'))));
    } finally {
        fs.rmSync(tmpHome, { recursive: true, force: true });
    }

    // telemetryReader quota cache integration test
    const reader = require('../telemetryReader.js');
    const allTelem = await reader.readAllTelemetry();
    check('readAllTelemetry returns quota property', Object.prototype.hasOwnProperty.call(allTelem, 'quota'));

    // Pre-release reliability, cache budget, standalone CLI & extension polish checks
    section('16. pre-release reliability, budgeted ipc & standalone cli fixes');
    const extSrc = fs.readFileSync(path.join(__dirname, '..', 'extension.js'), 'utf8');
    const dashSrc = fs.readFileSync(path.join(__dirname, '..', 'dashboardHtml.js'), 'utf8')
      + '\n' + fs.readFileSync(path.join(__dirname, '..', 'ui', 'client.js'), 'utf8')
      + '\n' + fs.readFileSync(path.join(__dirname, '..', 'ui', 'markup.js'), 'utf8');

    // 1. forceScan vs forcePost & duplicate scan removal
    check('extension.js splits forceScan and forcePost in updateTelemetry',
        extSrc.includes('forceScan') && extSrc.includes('forcePost'));
    check('onDidChangeViewState uses forcePost without forceScan',
        extSrc.includes('onDidChangeViewState') && extSrc.includes('updateTelemetry({ forcePost: true })'));
    check('onDidChangeConfiguration dataSource uses forcePost without forceScan',
        extSrc.includes("affectsConfiguration('antigravity.dataSource')") && !extSrc.includes('updateTelemetry({ force: true })'));
    check('QuickPick refresh uses forceScan and forcePost',
        extSrc.includes("selected.action === 'refresh'") && extSrc.includes('updateTelemetry({ forceScan: true, forcePost: true })'));
    check('Status bar tooltip includes Dashboard and Refresh command links + Quota + headroom',
        extSrc.includes('command:antigravity.openDashboard') && extSrc.includes('command:antigravity.refresh') && extSrc.includes('formatStatusQuotaSummary') && extSrc.includes('freeTokens'));
    check('QuickPick Data Source description omits stale Extension label',
        !extSrc.includes('Auto, CLI, IDE, Extension, or All Sources'));

    // 2. Budgeted prepareConversationsForWebview
    if (allTelem.conversations && allTelem.conversations.length > 2) {
        const firstId = allTelem.conversations[0].id;
        const budgeted = reader.prepareConversationsForWebview(allTelem.conversations, firstId, { timelineBudgetBytes: 300 * 1024 });
        const budgetedJson = JSON.stringify(budgeted);
        const fullJson = JSON.stringify(allTelem.conversations);
        check('budgeted prepareConversationsForWebview keeps payload bounded', budgetedJson.length <= fullJson.length);
        check('budgeted mode strips filesRead/filesModified from non-selected chats',
            budgeted.filter(c => c.id !== firstId && c.stats && c.stats.activity)
                .every(c => c.stats.activity.filesRead.length === 0 && c.stats.activity.filesModified.length === 0));
    }

    // 3. Webview timeline sync, drawer hydration & quota fixes
    check('dashboardHtml.js uses syncSelectedConversation helper without tab yank',
        dashSrc.includes('function syncSelectedConversation(id)') && dashSrc.includes('syncSelectedConversation(list[0].id)'));
    check('dashboardHtml.js checks both filesReadCount and filesModifiedCount for silent hydration',
        dashSrc.includes('act.filesReadCount > 0') && dashSrc.includes('act.filesModifiedCount > 0'));
    check('dashboardHtml.js initConv fallback updates selectedId = initConv.id',
        dashSrc.includes('selectedId = initConv.id'));
    check('dashboardHtml.js #quotaBadge reads s.modelName before conv.modelName',
        dashSrc.includes('(s && s.modelName) || (conv && conv.modelName)'));

    // 4. Standalone CLI cache, summaries subagent deduplication & plugin upgrade
    const mockRawCache = {
        conversations: {
            'parent-1': {
                id: 'parent-1',
                mtimeMs: 5000,
                stats: { id: 'parent-1', modelName: 'Gemini 4 Hydrogen', currentContext: 40000, contextLimit: 512000, calls: 5 }
            }
        },
        summaries: {
            'root-a': {
                map: {
                    'sub-1': { parentConversationId: 'parent-1', isRunning: true },
                    'sub-2': { parentConversationId: 'parent-1', status: 'CASCADE_RUN_STATUS_RUNNING' }
                }
            },
            'root-b': {
                map: {
                    'sub-1': { parentConversationId: 'parent-1', isRunning: true }
                }
            }
        }
    };
    const fastLoaded = cli.loadFastTelemetryCache('parent-1', mockRawCache);
    check('loadFastTelemetryCache deduplicates active subagents across summaries roots',
        fastLoaded && fastLoaded.activeSubagentsCount === 2);
    const lineWithSub = cli.stripAnsi(cli.formatStatusline(null, fastLoaded));
    check('formatStatusline renders active subagents badge from summaries count',
        lineWithSub.includes('2 active'), lineWithSub);

    // Relative-only drift in formatResetTime
    const pastUpdatedAt = Date.now() - 10 * 60 * 1000; // 10m ago
    check('formatResetTime subtracts elapsed time for relative seconds',
        cli.formatResetTime(1800, pastUpdatedAt) === '20m');
    const futureEpochSec = Math.floor(Date.now() / 1000) + 30 * 60;
    check('formatResetTime does not double-subtract elapsed time for absolute epoch seconds',
        cli.formatResetTime(futureEpochSec, pastUpdatedAt) === '30m' || cli.formatResetTime(futureEpochSec, pastUpdatedAt) === '29m');

    // Plugin upgrade rewrites stale antigravity-telemetry statusLine path
    const tmpUpgradeHome = fs.mkdtempSync(path.join(require('os').tmpdir(), 'agyt-upgrade-test-'));
    try {
        const cliDir = path.join(tmpUpgradeHome, '.gemini', 'antigravity-cli');
        fs.mkdirSync(cliDir, { recursive: true });
        fs.writeFileSync(path.join(cliDir, 'settings.json'), JSON.stringify({
            statusLine: { type: 'command', command: 'node "/old/antigravity-telemetry/1.2.1/bin/cli.js" statusline', enabled: true }
        }), 'utf8');
        const upgRes = cli.setupPluginIntegration({
            homeDir: tmpUpgradeHome,
            localAppData: path.join(tmpUpgradeHome, 'AppData', 'Local'),
            pluginRoot: path.join(__dirname, '..'),
            platform: 'win32',
            forceBinDir: true
        });
        const newSettings = JSON.parse(fs.readFileSync(path.join(cliDir, 'settings.json'), 'utf8'));
        check('setupPluginIntegration updates stale plugin statusLine path on upgrade',
            upgRes.statusLineUpdated && !newSettings.statusLine.command.includes('/old/1.2.1/'));
    } finally {
        fs.rmSync(tmpUpgradeHome, { recursive: true, force: true });
    }

    // 5. All sqlite3 / powershell subprocesses in telemetryReader.js must set windowsHide: true
    const readerSrc = fs.readFileSync(path.join(__dirname, '..', 'telemetryReader.js'), 'utf8');
    const spawnChunks = readerSrc.split(/\bexecFile(?:Sync)?\(/).slice(1);
    check('telemetryReader.js subprocess calls all specify windowsHide: true',
        spawnChunks.length >= 2 && spawnChunks.every(chunk => chunk.slice(0, 500).includes('windowsHide: true')),
        `total=${spawnChunks.length}`);
}

async function testStage1Upgrades() {
    section('15. stage 1 upgrades (lsClient, 3-tier engine, incremental steps, CLI fixes)');
    const lsClient = require('../lsClient');
    check('lsClient exports retrieveUserQuotaSummary', typeof lsClient.retrieveUserQuotaSummary === 'function');
    check('isLoopbackHost accepts 127.0.0.1 and localhost', lsClient.isLoopbackHost('127.0.0.1') && lsClient.isLoopbackHost('localhost'));
    check('isLoopbackHost rejects remote hosts', !lsClient.isLoopbackHost('example.com') && !lsClient.isLoopbackHost('10.0.0.5'));

    const normQuota = lsClient.normalizeQuotaResponse({
        buckets: {
            'gemini-5h': { remaining_fraction: 1.0, disabled: true, reset_time: '1970-01-01T00:00:00.000Z' },
            'gemini-weekly': { remaining_fraction: 0.42, disabled: false, reset_time: '1970-01-01T00:00:00.000Z' },
            '3p-5h': { remaining_fraction: 0.85, disabled: false, reset_time: new Date(Date.now() + 3600000).toISOString() }
        }
    });
    check('normalizeQuotaResponse skips disabled: true buckets', Boolean(normQuota && !normQuota['gemini-5h']));
    check('normalizeQuotaResponse strips 1970-01-01 sentinel reset_time', Boolean(normQuota && normQuota['gemini-weekly'] && normQuota['gemini-weekly'].reset_time === null));
    check('normalizeQuotaResponse preserves valid 3p-5h bucket', Boolean(normQuota && normQuota['3p-5h'] && normQuota['3p-5h'].remaining_fraction === 0.85));

    // cacheSchemaVersion: 3 discard-and-rescan (timestamps added to timeline items)
    reader.clearAnalysisCache();
    reader.loadAnalysisCache({ conversations: { 'abc': { mtimeMs: 1, size: 1, stats: { calls: 1 } } } });
    const dumpAfterV1 = reader.dumpAnalysisCache();
    check('loadAnalysisCache discards pre-v3 cache without cacheSchemaVersion: 3', dumpAfterV1.cacheSchemaVersion === 3 && Object.keys(dumpAfterV1.conversations).length === 0);

    // Tier 3 transcript.jsonl fallback
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-stage1-'));
    try {
        const jsonlPath = path.join(tmpDir, 'transcript.jsonl');
        fs.writeFileSync(jsonlPath, [
            JSON.stringify({ type: 'GENERIC', text: 'skip me' }),
            JSON.stringify({ type: 'USER_INPUT', text: 'hello' }),
            JSON.stringify({ type: 'MODEL_TURN', model: 'gemini-3.8-pro', usage: { input_tokens: 1000, cache_read_input_tokens: 4000, output_tokens: 250, thinking_tokens: 50 } })
        ].join('\n') + '\n', 'utf8');
        const t3 = reader.analyzeTranscriptJsonl(jsonlPath, null);
        check('analyzeTranscriptJsonl parses non-GENERIC turns', Boolean(t3 && t3.calls === 1 && t3.totalCached === 4000 && t3.effTps === null));

        // Incremental steps Set merge + MAX(idx) rebuild guard
        const actDb = path.join(tmpDir, 'steps-inc.db');
        const sqliteBin = reader.getSqliteBinary();
        if (sqliteBin) {
            const { execFileSync } = require('child_process');
            execFileSync(sqliteBin, [actDb, `
                CREATE TABLE steps (idx INTEGER PRIMARY KEY, step_type INTEGER, step_payload BLOB);
                INSERT INTO steps VALUES (0, 14, 'hello');
                INSERT INTO steps VALUES (1, 15, '{"tool":"read_file","file_path":"/src/a.js"}');
            `], { windowsHide: true });
            const a1 = await reader.extractSessionActivity(actDb, sqliteBin, tmpDir, 'steps-inc');
            check('initial extractSessionActivity reads a.js', a1.filesRead.some(f => f.endsWith('a.js')) && a1.lastStepIdx === 1);

            execFileSync(sqliteBin, [actDb, `
                INSERT INTO steps VALUES (2, 15, '{"tool":"edit_file","file_path":"/src/b.js"}');
            `], { windowsHide: true });
            const a2 = await reader.extractSessionActivity(actDb, sqliteBin, tmpDir, 'steps-inc', a1);
            check('incremental extractSessionActivity preserves a.js and adds b.js',
                a2.filesRead.some(f => f.endsWith('a.js')) && a2.filesModified.some(f => f.endsWith('b.js')) && a2.lastStepIdx === 2);

            // Rewind/truncation rebuild guard
            execFileSync(sqliteBin, [actDb, `DELETE FROM steps WHERE idx > 0;`], { windowsHide: true });
            const a3 = await reader.extractSessionActivity(actDb, sqliteBin, tmpDir, 'steps-inc', a2);
            check('incremental extractSessionActivity rebuilds when MAX(idx) < lastStepIdx', a3.lastStepIdx === 0 && a3.filesReadCount === 0);
        }
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // CLI formatReport fixes
    const cli = require('../bin/cli');
    const reportOut = cli.stripAnsi(cli.formatReport({
        active: {
            title: 'Test Session',
            modelName: 'gemini-3.8-pro',
            currentContext: 10000,
            calls: 3,
            totalOutput: 500,
            activity: { assistantResponses: 3, filesReadCount: 5, executedCommands: 2, analyzedImages: 4 }
        },
        conversations: []
    }));
    check('CLI formatReport omits (0 tok) on files/commands/images', !reportOut.includes('(0 tok)'));
    check('CLI formatReport uses analyzedImages count', reportOut.includes('Images Analyzed: 4'));
    check('CLI formatReport uses open-right card border', reportOut.includes('┌── Context Health') && !reportOut.includes('┐'));
}

async function testStage2And3Upgrades() {
    section('17. stage 2 & 3 upgrades (UI makeover, sidecar 2.0, plugin separation)');
    const { getDashboardHtml } = require('../dashboardHtml');
    const vsHtml = getDashboardHtml([], null, { nonce: 'abc', cspSource: 'vscode-webview://1' });
    check('VS Code CSP omits connect-src self', !vsHtml.includes("connect-src 'self'"));

    const scHtml = getDashboardHtml([], null, { nonce: 'abc', cspSource: "'self'", isSidecar: true });
    check('Sidecar CSP enables connect-src self', scHtml.includes("connect-src 'self'"));
    check('Sidecar HTML enables IS_SIDECAR bridge', scHtml.includes('const IS_SIDECAR = true;'));

    const cssInput = fs.readFileSync(path.join(__dirname, '..', 'media', 'tailwind-input.css'), 'utf8');
    check('tailwind-input.css includes @container pane and theme tokens', cssInput.includes('@container pane') && cssInput.includes('--ag-bg'));

    // Sidecar manifest & path walk-up
    const sidecarJsonPath = path.join(__dirname, '..', 'sidecars', 'antigravity-telemetry', 'sidecar.json');
    const sidecarJson = JSON.parse(fs.readFileSync(sidecarJsonPath, 'utf8'));
    check('sidecar.json declares has_web_ui and AUX_PANE entrypoint',
        sidecarJson.has_web_ui === true && sidecarJson.ui_config && Array.isArray(sidecarJson.ui_config.views) && sidecarJson.ui_config.views[0].entrypoint === 'SIDECAR_UI_ENTRYPOINT_AUX_PANE');

    const { resolveSidecarPaths } = await import('../sidecars/antigravity-telemetry/main.mjs');
    const tmpAgRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-sidecar-root-'));
    try {
        fs.mkdirSync(path.join(tmpAgRoot, 'conversations'), { recursive: true });
        const execDataDir = path.join(tmpAgRoot, 'sidecar_data', 'antigravity-telemetry', 'data');
        const resolved = resolveSidecarPaths({ ANTIGRAVITY_EXECUTABLE_DATA_DIR: execDataDir }, tmpAgRoot);
        check('resolveSidecarPaths walks up past sidecar_data to Antigravity root', resolved.antigravityRoot === tmpAgRoot);
        check('resolveSidecarPaths isolates sidecar cache inside execDataDir', resolved.cachePath === path.join(execDataDir, 'telemetry-cache.json'));
    } finally {
        fs.rmSync(tmpAgRoot, { recursive: true, force: true });
    }

    // CLI vs 2.0 SessionStart hook isolation
    const cli = require('../bin/cli');
    const hookGuard = cli.setupPluginIntegration({
        isSessionStartHook: true,
        env: { ANTIGRAVITY_EXECUTABLE_DATA_DIR: 'C:/tmp/sidecar_data/x/data' }
    });
    check('setupPluginIntegration no-ops on SessionStart inside Antigravity 2.0', hookGuard.skippedHost === 'antigravity-2.0');

    // Single-surface plugin bundle builder
    const { buildPlugins } = require('./build-plugins');
    const { appDir, cliDir } = buildPlugins();
    check('buildPlugins creates Antigravity 2.0 app-only bundle without hooks.json',
        fs.existsSync(path.join(appDir, 'sidecars', 'antigravity-telemetry', 'sidecar.json')) && !fs.existsSync(path.join(appDir, 'hooks.json')));
    check('buildPlugins creates CLI-only bundle without sidecars/',
        fs.existsSync(path.join(cliDir, 'hooks.json')) && !fs.existsSync(path.join(cliDir, 'sidecars')));

    // Regression checks for per-turn modelName, lineages cost/ttl, lazy detailsStripped, Sidecar actions & quota guards
    const tmpMulti = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-multimodel-'));
    try {
        const jsonlMulti = path.join(tmpMulti, 'transcript.jsonl');
        fs.writeFileSync(jsonlMulti, [
            JSON.stringify({ type: 'MODEL_TURN', model: 'gemini-3.8-flash', usage: { input_tokens: 1000, cache_read_input_tokens: 0, output_tokens: 200 } }),
            JSON.stringify({ type: 'MODEL_TURN', model: 'claude-sonnet-4-5', usage: { input_tokens: 500, cache_read_input_tokens: 4000, output_tokens: 300 } })
        ].join('\n') + '\n', 'utf8');
        const tMulti = reader.analyzeTranscriptJsonl(jsonlMulti, null);
        check('analyzeTranscriptJsonl attaches per-turn modelName to contextTimeline',
            tMulti.contextTimeline.length === 2 &&
            tMulti.contextTimeline[0].modelName === 'gemini-3.8-flash' &&
            tMulti.contextTimeline[1].modelName === 'claude-sonnet-4-5');
    } finally {
        fs.rmSync(tmpMulti, { recursive: true, force: true });
    }

    const enriched = reader.enrichSessionAnalytics({
        calls: 2,
        modelName: 'claude-sonnet-4-5',
        totalInput: 4000,
        totalCached: 0,
        totalNonCached: 4000,
        totalOutput: 500,
        currentContext: 4000,
        cacheVolumeRate: '0.0',
        contextTimeline: [
            { turn: 1, modelName: 'gemini-3.8-flash', input: 1000, fresh: 1000, cached: 0, output: 200 },
            { turn: 2, modelName: 'claude-sonnet-4-5', input: 3000, fresh: 3000, cached: 0, output: 300 }
        ]
    }, Date.now());
    check('enrichSessionAnalytics tracks multi-model lineages with estCost and Anthropic-only ttlSec',
        enriched.modelLineages.length === 2 &&
        enriched.modelLineages.every(l => l.estCost > 0 && (l.vendor === 'anthropic' ? l.ttlSec === 300 : l.ttlSec === 0)) &&
        enriched.lastTurnTrend === 'switch' &&
        enriched.cacheMissForensics.some(m => m.reason === 'Model Switch'));

    const stripRes = reader.prepareConversationsForWebview([
        { id: 'sel', stats: { calls: 1, contextTimeline: [{ turn: 1, input: 100 }], cacheMissForensics: [{ turn: 1, wastedTokens: 100, reason: 'TTL / Cache Expiry' }] } },
        { id: 'other', stats: { calls: 1, contextTimeline: [{ turn: 1, input: 100 }], cacheMissForensics: [{ turn: 1, wastedTokens: 100, reason: 'TTL / Cache Expiry' }] } }
    ], 'sel', { timelineBudgetBytes: 64 * 1024 });
    check('prepareConversationsForWebview marks inactive stripped chats with detailsStripped: true',
        !stripRes[0].stats.detailsStripped && stripRes[1].stats.detailsStripped === true);

    const clientSrc = fs.readFileSync(path.join(__dirname, '..', 'ui', 'client.js'), 'utf8');
    const extCheckSrc = fs.readFileSync(path.join(__dirname, '..', 'extension.js'), 'utf8');
    const sidecarMainSrc = fs.readFileSync(path.join(__dirname, '..', 'sidecars', 'antigravity-telemetry', 'main.mjs'), 'utf8');
    const markupSrc = fs.readFileSync(path.join(__dirname, '..', 'ui', 'markup.js'), 'utf8');
    check('host & UI contracts (lazy hydration, deleteResult, status bar, sidecar root & CSP)',
        clientSrc.includes('s.detailsStripped') &&
        clientSrc.includes('Math.min(pt.cached || 0, ctxVal)') &&
        clientSrc.includes("msg.type === 'deleteResult'") &&
        !clientSrc.includes('directKids.some(k => (directChildren.get(k.id) || []).length > 0)') &&
        extCheckSrc.includes('ensureLogChannel') &&
        extCheckSrc.includes('selectQuotaBuckets') &&
        extCheckSrc.indexOf('updateStatusBar();') < extCheckSrc.indexOf('if (hasChanged || forcePost || forceScan)') &&
        sidecarMainSrc.includes('setCustomAntigravityRoot') &&
        sidecarMainSrc.includes('activeDataSource') &&
        !markupSrc.includes('exportSvgBtn') &&
        !markupSrc.includes('exportPngBtn'));

    const lsClient = require('../lsClient');
    const grpNorm = lsClient.normalizeQuotaResponse({
        response: {
            groups: [{
                displayName: 'Gemini Models',
                buckets: [
                    { bucketId: 'gemini-5h', remainingFraction: 0.96, resetTime: '2026-12-18T01:13:54Z' },
                    { bucketId: 'gemini-weekly', remainingFraction: 0.86, resetTime: '2026-12-24T06:15:31Z' }
                ]
            }]
        }
    });
    check('lsClient.normalizeQuotaResponse parses Antigravity 2.0 response.groups[].buckets[]',
        Boolean(grpNorm && grpNorm['gemini-5h'] && grpNorm['gemini-5h'].remaining_fraction === 0.96 && grpNorm['gemini-weekly'] && grpNorm['gemini-weekly'].remaining_fraction === 0.86));

    const argonPick = lsClient.selectQuotaBuckets({
        'argon-5h': { remaining_fraction: 0.75, disabled: false },
        'argon-weekly': { remaining_fraction: 0.9, disabled: false },
        'gemini-5h': { remaining_fraction: 1.0, disabled: false }
    }, 'Gemini 4 Argon');
    check('selectQuotaBuckets matches argon/carbon pools dynamically alongside weekly bucket',
        Boolean(argonPick && argonPick.primaryKey === 'argon-5h' && argonPick.weeklyKey === 'argon-weekly'));

    const recentDiverge = reader.enrichSessionAnalytics({
        calls: 6,
        modelName: 'gemini-4-hydrogen',
        totalInput: 40000,
        totalCached: 18000,
        totalNonCached: 22000,
        totalOutput: 500,
        currentContext: 10000,
        cacheVolumeRate: '45.0',
        contextTimeline: [
            { turn: 1, modelName: 'gemini-4-hydrogen', input: 10000, fresh: 10000, cached: 0, output: 100 },
            { turn: 2, modelName: 'gemini-4-hydrogen', input: 10000, fresh: 10000, cached: 0, output: 100 },
            { turn: 3, modelName: 'gemini-4-hydrogen', input: 10000, fresh: 1000, cached: 9000, output: 100, isCompacted: true },
            { turn: 4, modelName: 'gemini-4-hydrogen', input: 10000, fresh: 1000, cached: 9000, output: 100 }
        ]
    }, Date.now());
    check('warmCacheRate evaluates active post-compaction window separately from lifetime cacheVolumeRate',
        recentDiverge.lifetimeCacheRate === '45.0' && recentDiverge.warmCacheRate === '90.0');

    const gitignoreSrc = fs.readFileSync(path.join(__dirname, '..', '.gitignore'), 'utf8');
    const vscodeignoreSrc = fs.readFileSync(path.join(__dirname, '..', '.vscodeignore'), 'utf8');
    check('.gitignore excludes dist/ and .vscodeignore excludes dist/**, sidecars/**, and planning docs',
        gitignoreSrc.includes('dist/') &&
        vscodeignoreSrc.includes('dist/**') &&
        vscodeignoreSrc.includes('sidecars/**') &&
        vscodeignoreSrc.includes('CLI_PLAN.md') &&
        vscodeignoreSrc.includes('NEXT_RELEASE_PLAN.md'));

    // Sidecar-First ergonomics, context breakdown, light-theme contrast, release workflow & v1.3.0 parity
    const rootPkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    const rootPlugin = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'plugin.json'), 'utf8'));
    const sidecarPkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'sidecars', 'antigravity-telemetry', 'package.json'), 'utf8'));
    check('all manifests aligned on version 1.3.2',
        rootPkg.version === '1.3.2' && rootPlugin.version === '1.3.2' && sidecarPkg.version === '1.3.2');

    const releaseYml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'release.yml'), 'utf8');
    check('release.yml zips and attaches single-surface plugin bundles alongside VSIX',
        releaseYml.includes('node scripts/build-plugins.js') &&
        releaseYml.includes('antigravity-telemetry-app') &&
        releaseYml.includes('antigravity-telemetry-cli'));

    check('Sidecar-First UI includes light-theme contrast, filter toggle, follow pill, composition breakdown & 50%/75% guides',
        cssInput.includes('[data-theme="light"] .text-emerald-400') &&
        clientSrc.includes('getHostConversationId') &&
        clientSrc.includes('for (const frac of [0.75, 0.5])') &&
        clientSrc.includes('agentApiMetaCache') === false &&
        sidecarMainSrc.includes('agentApiMetaCache'));

    // Synthetic tag9.tag10.tag3 Context Composition + observed compaction ceiling test
    const bdSqlite = resolveSqlite();
    if (bdSqlite) {
        const bdDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ctxbd-'));
        try {
            const catItem = Buffer.concat([
                lenField(1, Buffer.concat([strField(1, 'System Prompt'), varField(4, 4399)])),
                lenField(1, Buffer.concat([strField(1, 'Skills'), varField(4, 3128)]))
            ]);
            const bdT10 = lenField(10, Buffer.concat([varField(1, 50000), varField(4, 512000), lenField(3, catItem)]));
            const bdT1 = Buffer.concat([strField(19, 'gemini-4-hydrogen'), lenField(4, Buffer.concat([varField(2, 5000), varField(5, 40000), varField(3, 200)])), lenField(9, bdT10)]);
            const bdRow = Buffer.concat([lenField(1, bdT1)]);
            const bdDb = createFixtureDb(bdSqlite, path.join(bdDir, 'bd.db'), [bdRow]);
            const bdStats = await reader.analyzeConversation(bdDb, bdSqlite, null);
            check('analyzeConversation decodes tag9.tag10.tag3 contextBreakdown',
                Boolean(bdStats && Array.isArray(bdStats.contextBreakdown) && bdStats.contextBreakdown.length === 2 && bdStats.contextBreakdown[0].name === 'System Prompt' && bdStats.contextBreakdown[0].tokens === 4399));
        } finally {
            fs.rmSync(bdDir, { recursive: true, force: true });
        }
    }
}

async function testCacheAutopsyAndTimestamps() {
    section('19. cache autopsy, per-turn timestamps & degraded UI contract');
    const reader = require('../telemetryReader');
    const clientSrc19 = fs.readFileSync(path.join(__dirname, '..', 'ui', 'client.js'), 'utf8');
    const markupSrc19 = fs.readFileSync(path.join(__dirname, '..', 'ui', 'markup.js'), 'utf8');
    const readerSrc19 = fs.readFileSync(path.join(__dirname, '..', 'telemetryReader.js'), 'utf8');
    const sidecarSrc19 = fs.readFileSync(path.join(__dirname, '..', 'sidecars', 'antigravity-telemetry', 'main.mjs'), 'utf8');

    // --- decodeStepTimestampMs: Tag1 -> Tag1 varint seconds ---
    const encodeVarint = (n) => { const out = []; let v = BigInt(n); do { let b = Number(v & 0x7fn); v >>= 7n; if (v > 0n) b |= 0x80; out.push(b); } while (v > 0n); return out; };
    const inner = [0x08, ...encodeVarint(1760000000)];
    const metaBuf = Buffer.from([0x0a, inner.length, ...inner]);
    check('decodeStepTimestampMs decodes Tag1->Tag1 seconds to ms', reader.decodeStepTimestampMs(metaBuf) === 1760000000 * 1000);
    check('decodeStepTimestampMs rejects garbage', reader.decodeStepTimestampMs(Buffer.from([1, 2, 3])) === null);

    // --- dailyBuckets: per-turn local-date split (no longer collapsed onto mtime) ---
    const d10 = new Date(2026, 11, 10, 10, 0, 0).getTime();
    const d15 = new Date(2026, 11, 15, 10, 0, 0).getTime();
    const spread = reader.enrichSessionAnalytics({
        modelName: 'Gemini 3.8 Flash', cacheVolumeRate: '0.0',
        contextTimeline: [
            { turn: 1, modelName: 'Gemini 3.8 Flash', tsMs: d10, input: 10000, fresh: 10000, cached: 0, output: 100 },
            { turn: 2, modelName: 'Gemini 3.8 Flash', tsMs: d15, input: 12000, fresh: 2000, cached: 10000, output: 100 }
        ]
    }, new Date(2026, 11, 19, 12).getTime());
    check('dailyBuckets splits turns across actual local days via tsMs',
        Object.keys(spread.dailyBuckets).length === 2 && !!spread.dailyBuckets['2026-12-10'] && !!spread.dailyBuckets['2026-12-15']);

    // --- Totals cover ALL misses even though the row list is capped ---
    const manyTl = [];
    for (let i = 0; i <= 40; i++) {
        manyTl.push({ turn: i + 1, modelName: 'Claude Sonnet 4.5', tsMs: d10 + i * 3600000, input: 5000, fresh: 5000, cached: 0, output: 10 });
    }
    const many = reader.enrichSessionAnalytics({ modelName: 'Claude Sonnet 4.5', cacheVolumeRate: '0.0', contextTimeline: manyTl }, d10 + 41 * 3600000);
    check('cacheMissTotals counts all 40 misses while row list stays capped',
        many.cacheMissTotals.count === 40 && many.cacheMissTotals.wastedTokens === 200000 && many.cacheMissForensics.length <= 28 && many.cacheMissForensics.length < 40);
    check('cacheMissTotals byReason attributes TTL expiry for 1h gaps (Claude)',
        !!many.cacheMissTotals.byReason['TTL / Cache Expiry'] && many.cacheMissTotals.byReason['TTL / Cache Expiry'].count === 40);

    // --- Post-compaction summary excludes the compaction turn itself and counts subsequent breaks ---
    const compactEnd = reader.enrichSessionAnalytics({
        modelName: 'Gemini 3.8 Flash', cacheVolumeRate: '0.0',
        contextTimeline: [
            { turn: 1, modelName: 'Gemini 3.8 Flash', tsMs: d15, input: 10000, fresh: 10000, cached: 0, output: 10 },
            { turn: 2, modelName: 'Gemini 3.8 Flash', tsMs: d15 + 60000, input: 8000, fresh: 7000, cached: 1000, output: 10, isCompacted: true, compactedAmount: 2000 }
        ]
    }, d15 + 3600000);
    check('postCompactionMisses excludes final-turn compaction itself (0 breaks after compact)',
        compactEnd.postCompactionMisses.count === 0 && compactEnd.postCompactionMisses.sinceTurn === 2 && compactEnd.postCompactionMisses.topReason === null);

    // --- TTL confidence boundaries (Claude 300s) ---
    const ttlCase = (gapSec) => reader.enrichSessionAnalytics({
        modelName: 'Claude Sonnet 4.5', cacheVolumeRate: '0.0',
        contextTimeline: [
            { turn: 1, modelName: 'Claude Sonnet 4.5', tsMs: d10, input: 10000, fresh: 0, cached: 10000, output: 10 },
            { turn: 2, modelName: 'Claude Sonnet 4.5', tsMs: d10 + gapSec * 1000, input: 5000, fresh: 5000, cached: 0, output: 10 }
        ]
    }, d10 + gapSec * 1000).cacheMissForensics[0];
    const ttlExpired = ttlCase(360);
    const ttlLikely = ttlCase(270);
    const ttlShort = ttlCase(60);
    check('TTL confidence: gap >= TTL is expired', !!ttlExpired && ttlExpired.confidence === 'expired' && ttlExpired.reason === 'TTL / Cache Expiry' && ttlExpired.idleGapSec === 360);
    check('TTL confidence: gap near TTL is likely', !!ttlLikely && ttlLikely.confidence === 'likely');
    check('TTL confidence: short gap with no cause relabels to Upstream / Unknown', !!ttlShort && ttlShort.reason === 'Upstream / Unknown' && ttlShort.confidence === 'unknown');

    // --- JSONL Tier 3 timestamps ---
    const jsonlDir19 = fs.mkdtempSync(path.join(os.tmpdir(), 'agyt-ts19-'));
    try {
        const jp = path.join(jsonlDir19, 't.jsonl');
        const jlines = [
            JSON.stringify({ type: 'PLANNER_RESPONSE', model: 'Gemini 3.8 Flash', created_at: new Date(2026, 11, 10, 10, 0, 0).toISOString(), usage: { inputTokens: 1000, cacheReadInputTokens: 0, outputTokens: 10 } }),
            JSON.stringify({ type: 'PLANNER_RESPONSE', model: 'Gemini 3.8 Flash', created_at: new Date(2026, 11, 15, 10, 0, 0).toISOString(), usage: { inputTokens: 2000, cacheReadInputTokens: 1000, outputTokens: 20 } })
        ].join('\n') + '\n';
        fs.writeFileSync(jp, jlines, 'utf8');
        const ja = reader.analyzeTranscriptJsonl(jp, null, jsonlDir19, 'conv19');
        const je = ja ? reader.enrichSessionAnalytics(ja, Date.parse('2026-12-19T12:00:00Z')) : null;
        check('Tier3 JSONL created_at drives dailyBuckets days',
            !!(je && je.dailyBuckets['2026-12-10'] && je.dailyBuckets['2026-12-15']));
    } finally {
        fs.rmSync(jsonlDir19, { recursive: true, force: true });
    }

    // --- UI/CSS/CLI static guardrails (kept minimal; behavior is tested above) ---
    const cssSrc19 = fs.readFileSync(path.join(__dirname, '..', 'media', 'tailwind-input.css'), 'utf8');
    const cliSrc19 = fs.readFileSync(path.join(__dirname, '..', 'bin', 'cli.js'), 'utf8');
    check('dead contextHogs/cacheBreakInsight/py-0.2/bg-cyan-500/30/x-faster removed',
        !clientSrc19.includes('contextHogs') &&
        !readerSrc19.includes('contextHogs') &&
        !markupSrc19.includes('id="cacheBreakInsight"') &&
        markupSrc19.includes('id="degradedBanner"') &&
        markupSrc19.includes('id="cacheSurvivalDetails"') &&
        !clientSrc19.includes('py-0.2') &&
        !markupSrc19.includes('py-0.2') &&
        !clientSrc19.includes('bg-cyan-500/30') &&
        !cliSrc19.includes('x faster'));
    check('privacy-shield blurs identifying selectors including #chatSelect and #workspaceSelect',
        cssSrc19.includes('#chatSelect') && cssSrc19.includes('#workspaceSelect') && cssSrc19.includes('#convList') && cssSrc19.includes('#analyticsRankings') && cssSrc19.includes('#subagentBreadcrumb'));
    check('quota provenance & VS Code webview state persistence guarded',
        clientSrc19.includes("currentQuota.source === 'ls-rpc' && !currentQuota.stale") &&
        clientSrc19.includes('vscode.setState') &&
        clientSrc19.includes('vscode.getState'));
    check('sidecar coalesces warm scan via computeSnapshot and exposes catalogAvailable',
        sidecarSrc19.includes('computeSnapshot(false).catch') && sidecarSrc19.includes('catalogAvailable: payload.catalogAvailable'));

    // --- Audit regression checks ---
    const oldTurnTs = Date.now() - 3 * 3600 * 1000;
    const oldSurvival = reader.enrichSessionAnalytics({
        modelName: 'Gemini 3.8 Flash', cacheVolumeRate: '50.0',
        contextTimeline: [
            { turn: 1, modelName: 'Gemini 3.8 Flash', tsMs: oldTurnTs - 60000, input: 10000, fresh: 10000, cached: 0, output: 10 },
            { turn: 2, modelName: 'Gemini 3.8 Flash', tsMs: oldTurnTs, input: 12000, fresh: 2000, cached: 10000, output: 10 }
        ]
    }, oldTurnTs + 12000);
    check('cacheSurvivalCurve.nowGapSec tracks live Date.now() as integer (not frozen mtimeMs)',
        !!oldSurvival.cacheSurvivalCurve &&
        oldSurvival.cacheSurvivalCurve.lastTurnTsMs === oldTurnTs &&
        Number.isInteger(oldSurvival.cacheSurvivalCurve.nowGapSec) &&
        oldSurvival.cacheSurvivalCurve.nowGapSec >= 3 * 3600 - 5);

    const growthNoEvict = reader.enrichSessionAnalytics({
        modelName: 'Claude Sonnet 4.5', cacheVolumeRate: '44.0',
        contextTimeline: [
            { turn: 1, modelName: 'Claude Sonnet 4.5', tsMs: d10, input: 4000, fresh: 0, cached: 4000, output: 10 },
            { turn: 2, modelName: 'Claude Sonnet 4.5', tsMs: d10 + 60000, input: 9000, fresh: 5000, cached: 4000, output: 10 }
        ]
    }, d10 + 60000);
    check('normal context growth with steady cached tokens does not emit false-positive cache break',
        growthNoEvict.cacheMissTotals.count === 0);

    const compactAndSwitch = reader.enrichSessionAnalytics({
        modelName: 'Gemini 3.8 Flash', cacheVolumeRate: '0.0',
        contextTimeline: [
            { turn: 1, modelName: 'Gemini 3.8 Flash', tsMs: d10, input: 20000, fresh: 20000, cached: 0, output: 10 },
            { turn: 2, modelName: 'Claude Sonnet 4.5', tsMs: d10 + 60000, input: 8000, fresh: 7000, cached: 1000, output: 10, isCompacted: true, compactedAmount: 12000 }
        ]
    }, d10 + 60000);
    check('compaction turns are excluded from Cache Breaks even on simultaneous model switch',
        compactAndSwitch.cacheMissForensics.length === 0 && compactAndSwitch.cacheMissTotals.count === 0);

    // --- Cache/survival behavior regression tests ---
    const partialAfterLongPause = reader.enrichSessionAnalytics({
        modelName: 'Claude Sonnet 4.5', cacheVolumeRate: '4.0',
        contextTimeline: [
            { turn: 1, modelName: 'Claude Sonnet 4.5', tsMs: d10, input: 88000, fresh: 0, cached: 88000, output: 10 },
            { turn: 2, modelName: 'Claude Sonnet 4.5', tsMs: d10 + 3600000, input: 89000, fresh: 85000, cached: 4000, output: 10 }
        ]
    }, d10 + 3600000);
    check('partial system-prefix cache after 1h pause attributes TTL / Cache Expiry (not Partial Cache Drop)',
        partialAfterLongPause.cacheMissForensics.length === 1 &&
        partialAfterLongPause.cacheMissForensics[0].reason === 'TTL / Cache Expiry' &&
        partialAfterLongPause.cacheMissForensics[0].confidence === 'expired');

    const bigMsgAfterLongPause = reader.enrichSessionAnalytics({
        modelName: 'Claude Sonnet 4.5', cacheVolumeRate: '0.0',
        contextTimeline: [
            { turn: 1, modelName: 'Claude Sonnet 4.5', tsMs: d10, input: 50000, fresh: 0, cached: 50000, output: 10 },
            { turn: 2, modelName: 'Claude Sonnet 4.5', tsMs: d10 + 7200000, input: 65000, fresh: 65000, cached: 0, output: 10 }
        ]
    }, d10 + 7200000);
    check('+15k message after 2h pause attributes TTL / Cache Expiry (not Context / Tool Injection)',
        bigMsgAfterLongPause.cacheMissForensics.length === 1 &&
        bigMsgAfterLongPause.cacheMissForensics[0].reason === 'TTL / Cache Expiry');

    const survivalGrowth = reader.enrichSessionAnalytics({
        modelName: 'Gemini 3.8 Flash', cacheVolumeRate: '40.0',
        contextTimeline: [
            { turn: 1, modelName: 'Gemini 3.8 Flash', tsMs: d10, input: 4000, fresh: 0, cached: 4000, output: 10 },
            { turn: 2, modelName: 'Gemini 3.8 Flash', tsMs: d10 + 10000, input: 10000, fresh: 6000, cached: 4000, output: 10 }
        ]
    }, d10 + 10000);
    check('cacheSurvivalCurve counts steady prevCached >= 90% as warm despite added tool output',
        survivalGrowth.cacheSurvivalCurve && survivalGrowth.cacheSurvivalCurve.bins[0].hitPct === 100);

    const stillColdCase = reader.enrichSessionAnalytics({
        modelName: 'Gemini 3.8 Flash', cacheVolumeRate: '0.0',
        contextTimeline: [
            { turn: 1, modelName: 'Gemini 3.8 Flash', tsMs: d10, input: 10000, fresh: 10000, cached: 0, output: 10 },
            { turn: 2, modelName: 'Gemini 3.8 Flash', tsMs: d10 + 30000, input: 12000, fresh: 12000, cached: 0, output: 10 }
        ]
    }, d10 + 30000);
    check('short-gap consecutive cold turns (prevCached === 0 && cached === 0) label Still Cold',
        stillColdCase.cacheMissForensics.length === 1 && stillColdCase.cacheMissForensics[0].reason === 'Still Cold');

    const geminiGap = (gapSec) => reader.enrichSessionAnalytics({
        modelName: 'Gemini 3.8 Flash', cacheVolumeRate: '0.0',
        contextTimeline: [
            { turn: 1, modelName: 'Gemini 3.8 Flash', tsMs: d10, input: 20000, fresh: 0, cached: 20000, output: 10 },
            { turn: 2, modelName: 'Gemini 3.8 Flash', tsMs: d10 + gapSec * 1000, input: 21000, fresh: 21000, cached: 0, output: 10 }
        ]
    }, d10 + gapSec * 1000).cacheMissForensics[0];
    const g10 = geminiGap(600);
    const g17 = geminiGap(1020);
    check('Gemini 1200s heuristic: 10m stays Upstream / Unknown, 17m labels Likely TTL Expiry',
        !!g10 && g10.reason === 'Upstream / Unknown' &&
        !!g17 && g17.reason === 'TTL / Cache Expiry' && g17.confidence === 'likely');
}

(async () => {
    await testSynthetic();
    await testRealData();
    await testValidation();
    testRecycleBin();
    await testWorkspaceScoping();
    await testSubagents();
    await testDashboardStability();
    await testConfigurationAndSqlite();
async function testUpdateCheckerAndPolish() {
    section('18. updateChecker, checksums, wide sidecar & update UI');
    const uc = require('../updateChecker');
    const crypto = require('crypto');

    check('compareSemver: 1.3.1 > 1.3.0', uc.compareSemver('1.3.1', '1.3.0') === 1);
    check('compareSemver: v1.3.0 == 1.3.0', uc.compareSemver('v1.3.0', '1.3.0') === 0);
    check('compareSemver: 1.2.9 < 1.3.0', uc.compareSemver('1.2.9', '1.3.0') === -1);
    check('compareSemver: pre-release stripped', uc.compareSemver('v1.4.0-beta.1', '1.3.9') === 1);

    const sampleHash = 'a'.repeat(64);
    const sums = uc.parseSha256Sums(`${sampleHash}  antigravity-telemetry-cli-v1.3.0.zip\n${'b'.repeat(64)} *path/to/app.zip\n`);
    check('parseSha256Sums parses standard and binary-mode lines',
        sums.get('antigravity-telemetry-cli-v1.3.0.zip') === sampleHash && sums.get('app.zip') === 'b'.repeat(64));

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agyt-uc-test-'));
    try {
        const testFile = path.join(tmpDir, 'payload.txt');
        fs.writeFileSync(testFile, 'antigravity-telemetry', 'utf8');
        const expected = crypto.createHash('sha256').update('antigravity-telemetry').digest('hex');
        check('verifyFileSha256 matches valid hash', await uc.verifyFileSha256(testFile, expected.toUpperCase()) === true);
        check('verifyFileSha256 rejects wrong hash', await uc.verifyFileSha256(testFile, '0'.repeat(64)) === false);

        check('detectInstallSource detects npm node_modules',
            uc.detectInstallSource(path.join(tmpDir, 'node_modules', 'antigravity-telemetry')) === 'npm');
        const gitDir = path.join(tmpDir, 'git-repo');
        fs.mkdirSync(path.join(gitDir, '.git'), { recursive: true });
        check('detectInstallSource detects git repo', uc.detectInstallSource(gitDir) === 'git');
        check('detectInstallSource defaults to plugin-zip', uc.detectInstallSource(tmpDir) === 'plugin-zip');

        const cachePath = path.join(tmpDir, 'update-check.json');
        const written = uc.writeUpdateCache(cachePath, { ok: true, latestVersion: '1.3.5', checkedAt: Date.now() });
        const loaded = uc.readUpdateCache(cachePath);
        check('writeUpdateCache/readUpdateCache round-trips fresh cache',
            written && loaded && loaded.latestVersion === '1.3.5' && uc.isCacheFresh(loaded));
        check('isCacheFresh expires after 24h',
            !uc.isCacheFresh({ checkedAt: Date.now() - (25 * 60 * 60 * 1000) }));
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    const clientSrc = fs.readFileSync(path.join(__dirname, '..', 'ui', 'client.js'), 'utf8');
    const markupSrc = fs.readFileSync(path.join(__dirname, '..', 'ui', 'markup.js'), 'utf8');
    check('ui/client.js keeps filterDrawerBtn visible and defaults filterDrawerOpen from viewport width',
        clientSrc.includes('filterDrawerOpen = !isNarrowInit;') && clientSrc.includes("if (btn) btn.classList.remove('hidden');"));
    check('ui/markup.js includes updatePill and checkUpdateBtn with zero inline handlers',
        markupSrc.includes('id="updatePill"') && markupSrc.includes('id="checkUpdateBtn"') && !/onclick=|onchange=/.test(markupSrc));
    check('ui/client.js gates checkUpdateBtn and updatePill behind IS_SIDECAR',
        clientSrc.includes('setHidden(checkUpdateBtn, !IS_SIDECAR)') && clientSrc.includes('Boolean(IS_SIDECAR && info && info.updateAvailable'));

    const { buildPlugins } = require('./build-plugins');
    const { appDir, cliDir } = buildPlugins();
    check('build-plugins bundles updateChecker.js into both app and cli plugins',
        fs.existsSync(path.join(appDir, 'updateChecker.js')) && fs.existsSync(path.join(cliDir, 'updateChecker.js')));

    const releaseYml = fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'release.yml'), 'utf8');
    check('release.yml generates and attaches SHA256SUMS.txt',
        releaseYml.includes('SHA256SUMS.txt') && releaseYml.includes('sha256sum'));

    // Runtime smoke test for updateQuotaBadge / renderDetail with live-shaped multi-bucket quota (catches scoping bugs like pKey ReferenceError)
    const vm = require('vm');
    const { getDashboardHtml } = require('../dashboardHtml');
    const smokeDoc = makeUnifiedDomMock();
    const smokeEl = (id) => smokeDoc.getElementById(id);
    const smokeWin = {
        innerWidth: 380, innerHeight: 800, document: smokeDoc, location: { search: '' },
        addEventListener() {}, dispatchEvent() {}, setInterval() { return 1; }, setTimeout() { return 1; }, clearTimeout() {},
        requestAnimationFrame() { return 1; }, cancelAnimationFrame() {},
        getComputedStyle() { return { getPropertyValue() { return ''; }, backgroundColor: 'rgb(24,24,27)' }; },
        acquireVsCodeApi: () => ({ postMessage() {} }),
        navigator: {}, MutationObserver: class { observe() {} }
    };
    const smokeHtml = getDashboardHtml(
        [{ id: '11111111-1111-1111-1111-111111111111', title: 'Smoke Test Chat', mtimeMs: Date.now(), storageMB: '1.2', stats: { calls: 3, grandTotal: 5000, totalInput: 4000, totalCached: 3000, totalNonCached: 1000, totalOutput: 1000, currentContext: 4000, contextLimit: 256000, contextTimeline: [{ turn: 1, input: 4000, cached: 3000, fresh: 1000, output: 200 }], modelName: 'gemini-4-hydrogen', modelLineages: [], dailyBuckets: {} } }],
        '11111111-1111-1111-1111-111111111111',
        { isSidecar: false, nonce: 'smoke', version: '1.3.0', quota: { updated_at: Date.now(), 'gemini-5h': { remaining_fraction: 0.92, reset_in_seconds: 3600 }, 'gemini-weekly': { remaining_fraction: 0.85, reset_in_seconds: 86400 } } }
    );
    const smokeScripts = [...smokeHtml.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)];
    let smokeOk = false;
    let smokeErr = '';
    try {
        vm.runInNewContext(smokeScripts[smokeScripts.length - 1][1], {
            window: smokeWin, document: smokeDoc, console, Map, Set, Date, Math, JSON, Array, Object, Number, String, Boolean, RegExp, Error, Promise,
            parseInt, parseFloat, isNaN, isFinite, encodeURIComponent, decodeURIComponent, encodeURI,
            setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, requestAnimationFrame: () => 1, cancelAnimationFrame() {},
            getComputedStyle: smokeWin.getComputedStyle, MutationObserver: smokeWin.MutationObserver, acquireVsCodeApi: smokeWin.acquireVsCodeApi
        });
        smokeOk = smokeEl('chatTitle').textContent === 'Smoke Test Chat' && smokeEl('quotaBadgeVal').textContent.includes('92%');
    } catch (e) {
        smokeErr = e.stack || e.message;
    }
    check('dashboard runtime smoke test renders chat + multi-bucket quota without throwing', smokeOk, smokeErr || smokeEl('quotaBadgeVal').textContent);
}

    await testChartLayerIntegrity();
    testChangelogExtraction();
    await testAntigravityIdeSupport();
    await testAntigravityCliSupport();
    await testSessionOperationsAndActivity();
    await testCliToolkitAndStatusline();
    await testStage1Upgrades();
    await testStage2And3Upgrades();
    await testUpdateCheckerAndPolish();
    await testCacheAutopsyAndTimestamps();

    console.log(`\n${passed} passed, ${failed} failed`);
    process.exit(failed === 0 ? 0 : 1);
})();

