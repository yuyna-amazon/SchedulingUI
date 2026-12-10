// ==UserScript==
// @name         SchedulingUI
// @namespace    https://github.com/yuyna-amazon/SchedulingUI
// @version      24.3
// @description  Amazon Logistics SchedulingUI
// @author       yuyna
// @icon         https://www.google.com/s2/favicons?sz=64&domain=amazon.com
// @match        https://logistics.amazon.co.jp/internal/scheduling/dsps*
// @match        https://bogyov2.harmony.a2z.com/*
// @updateURL    https://raw.githubusercontent.com/yuyna-amazon/SchedulingUI/main/SchedulingUI.user.js
// @downloadURL  https://raw.githubusercontent.com/yuyna-amazon/SchedulingUI/main/SchedulingUI.user.js
// @grant        GM_info
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_openInTab
// @grant        GM_addStyle
// @require      https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js
// @require      https://cdnjs.cloudflare.com/ajax/libs/exceljs/4.4.0/exceljs.min.js
// ==/UserScript==

if (window.location.hostname === 'bogyov2.harmony.a2z.com') {
    const bogyoParams = new URLSearchParams(window.location.search);
    let hasPendingSprRequest = false;
    try {
        const pendingSprValue = GM_getValue('schedulingui-bogyo-spr-request', '');
        const pendingSprRequest = pendingSprValue ? JSON.parse(pendingSprValue) : null;
        hasPendingSprRequest = !!(pendingSprRequest
            && Number.isFinite(pendingSprRequest.requestedAt)
            && Date.now() - pendingSprRequest.requestedAt < 5 * 60 * 1000);
    } catch (error) { }
    if (bogyoParams.get('suiSpr') === '1' || hasPendingSprRequest) {
        initBogyoSprReference();
    } else {
        initBogyoCapSetAutomation();
    }
} else {
    newFunction();
}

async function initBogyoSprReference() {
    'use strict';

    const requestStorageKey = 'schedulingui-bogyo-spr-request';
    const resultStorageKey = 'schedulingui-bogyo-spr-result';
    const params = new URLSearchParams(window.location.search);
    let savedRequest = null;
    try {
        const savedValue = GM_getValue(requestStorageKey, '');
        savedRequest = savedValue ? JSON.parse(savedValue) : null;
    } catch (error) {
        console.warn('[SchedulingUI] BOGYO SPR参照リクエストを読み取れませんでした', error);
    }

    const savedRequestIsFresh = savedRequest
        && Number.isFinite(savedRequest.requestedAt)
        && Date.now() - savedRequest.requestedAt < 5 * 60 * 1000;
    const targetDate = params.get('suiDate') || (savedRequestIsFresh ? savedRequest.date : '');
    const targetNode = (params.get('suiNode') || (savedRequestIsFresh ? savedRequest.node : '') || '').trim().toUpperCase();
    const requestId = params.get('suiRequest') || (savedRequestIsFresh ? savedRequest.requestId : '');
    if (!targetDate || !targetNode || !requestId) return;

    const cleanUrl = new URL(window.location.href);
    ['suiSpr', 'suiDate', 'suiNode', 'suiRequest'].forEach(key => cleanUrl.searchParams.delete(key));
    window.history.replaceState(null, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);

    const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
    const normalizeText = (value) => String(value || '').replace(/\s+/g, ' ').trim();
    const normalizeHeader = (value) => normalizeText(value).toLowerCase();
    const normalizeDateKey = (value) => {
        const match = /(\d{4})\D+(\d{1,2})\D+(\d{1,2})/.exec(normalizeText(value));
        return match
            ? match[1] + '-' + match[2].padStart(2, '0') + '-' + match[3].padStart(2, '0')
            : normalizeText(value);
    };
    const isVisible = (element) => !!(element && (element.offsetWidth || element.offsetHeight || element.getClientRects().length));
    const waitFor = async (getter, timeoutMs = 30000, intervalMs = 150) => {
        const startedAt = Date.now();
        while (Date.now() - startedAt < timeoutMs) {
            const result = getter();
            if (result) return result;
            await sleep(intervalMs);
        }
        return null;
    };
    const findVisibleButtonByText = (pattern) => Array.from(document.querySelectorAll('button'))
        .find(button => isVisible(button) && pattern.test(normalizeText(button.textContent)));
    const clickLikeUser = (element) => {
        element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        element.focus({ preventScroll: true });
        const base = { bubbles: true, cancelable: true, composed: true, button: 0 };
        if (typeof PointerEvent === 'function') {
            element.dispatchEvent(new PointerEvent('pointerdown', { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 1 }));
        }
        element.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
        if (typeof PointerEvent === 'function') {
            element.dispatchEvent(new PointerEvent('pointerup', { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 0 }));
        }
        element.dispatchEvent(new MouseEvent('mouseup', { ...base, buttons: 0 }));
        element.dispatchEvent(new MouseEvent('click', { ...base, buttons: 0 }));
    };
    const findSelectedToken = (value) => Array.from(document.querySelectorAll('[role="group"][aria-label]'))
        .find(token => isVisible(token) &&
            normalizeText(token.getAttribute('aria-label')).toUpperCase() === String(value).toUpperCase());
    const clearOtherNodeTokens = async () => {
        const stationPattern = /^[A-Z0-9]{3,8}$/;
        const tokens = Array.from(document.querySelectorAll('[role="group"][aria-label]'))
            .filter(token => isVisible(token))
            .filter(token => stationPattern.test(normalizeText(token.getAttribute('aria-label')).toUpperCase()))
            .filter(token => normalizeText(token.getAttribute('aria-label')).toUpperCase() !== targetNode);
        for (const token of tokens) {
            const label = normalizeText(token.getAttribute('aria-label')).toUpperCase();
            const dismissButton = token.querySelector('button, [role="button"]');
            if (!dismissButton) continue;
            clickLikeUser(dismissButton);
            await waitFor(() => {
                const current = Array.from(document.querySelectorAll('[role="group"][aria-label]'))
                    .find(candidate => isVisible(candidate) &&
                        normalizeText(candidate.getAttribute('aria-label')).toUpperCase() === label);
                return current ? null : true;
            }, 5000);
            await sleep(300);
        }
    };
    const findVisibleDropdownChoices = (trigger) => {
        const triggerRect = trigger.getBoundingClientRect();
        const listboxes = Array.from(document.querySelectorAll('[role="listbox"]'))
            .filter(listbox => isVisible(listbox))
            .filter(listbox => {
                const rect = listbox.getBoundingClientRect();
                const verticallyNear = rect.bottom >= triggerRect.top - 4 && rect.top - triggerRect.bottom < 700;
                const horizontallyAligned = rect.right > triggerRect.left && rect.left < triggerRect.right;
                return verticallyNear && horizontallyAligned;
            })
            .sort((a, b) => Math.abs(a.getBoundingClientRect().top - triggerRect.bottom) -
                Math.abs(b.getBoundingClientRect().top - triggerRect.bottom));
        const listbox = listboxes[0];
        if (!listbox) return [];

        let choices = Array.from(listbox.querySelectorAll('[role="option"]'));
        if (!choices.length) choices = Array.from(listbox.querySelectorAll('li'));
        return choices.filter(element => normalizeText(element.getAttribute('aria-label') || element.textContent));
    };
    const findVisibleDropdownChoice = (trigger, value) => {
        const expected = normalizeText(value).toUpperCase();
        return findVisibleDropdownChoices(trigger)
            .find(element => normalizeText(element.getAttribute('aria-label') || element.textContent).toUpperCase() === expected) || null;
    };
    const selectBogyoNode = async () => {
        await clearOtherNodeTokens();
        if (findSelectedToken(targetNode)) return;
        const getReadyNodeButton = () => {
            const button = findVisibleButtonByText(/^select\s+nodes?$/i);
            if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true') return null;
            return button;
        };
        let nodeButton = await waitFor(getReadyNodeButton, 30000);
        if (!nodeButton) throw new Error('Nodeの選択ボタンが操作可能になりませんでした');

        let dropdownOpen = null;
        for (let attempt = 0; attempt < 3 && !dropdownOpen; attempt++) {
            nodeButton = await waitFor(getReadyNodeButton, 5000);
            if (!nodeButton) break;
            if (nodeButton.getAttribute('aria-expanded') !== 'true') {
                if (attempt === 0) clickLikeUser(nodeButton);
                else nodeButton.click();
            }
            dropdownOpen = await waitFor(() => {
                const current = getReadyNodeButton();
                return current && current.getAttribute('aria-expanded') === 'true' ? current : null;
            }, 5000);
            if (!dropdownOpen) await sleep(500);
        }
        if (!dropdownOpen) throw new Error('Nodeのドロップダウンが開きませんでした');

        const nodeOption = await waitFor(() => findVisibleDropdownChoice(dropdownOpen, targetNode), 10000);
        if (!nodeOption) throw new Error('Node「' + targetNode + '」が候補に見つかりませんでした');
        await sleep(300);
        clickLikeUser(nodeOption);

        const selected = await waitFor(() => findSelectedToken(targetNode), 10000);
        if (!selected) throw new Error('Node「' + targetNode + '」を選択できませんでした');
        await sleep(300);
    };
    const prepareBogyoSprView = async () => {
        const capUpliftTab = await waitFor(() =>
            document.querySelector('button[data-testid="CAP_UPLIFT"]') ||
            Array.from(document.querySelectorAll('button[role="tab"]'))
                .find(button => normalizeText(button.textContent) === 'Cap Uplift'),
        10000);
        if (!capUpliftTab) throw new Error('Cap Upliftタブが見つかりませんでした');
        if (capUpliftTab.getAttribute('aria-selected') !== 'true') {
            clickLikeUser(capUpliftTab);
            const selected = await waitFor(() => {
                const current = document.querySelector('button[data-testid="CAP_UPLIFT"]');
                return current && current.getAttribute('aria-selected') === 'true';
            }, 10000);
            if (!selected) throw new Error('Cap Upliftタブへ切り替えられませんでした');
        }
        await sleep(500);

        await selectBogyoNode();
        const nodeButton = findVisibleButtonByText(/^select\s+nodes?$/i);
        if (nodeButton?.getAttribute('aria-expanded') === 'true') {
            clickLikeUser(nodeButton);
            await waitFor(() => {
                const current = findVisibleButtonByText(/^select\s+nodes?$/i);
                return current && current.getAttribute('aria-expanded') !== 'true';
            }, 5000);
        }
        await sleep(500);
    };
    let observedSprStations = [];
    const readSprTable = () => {
        const tables = Array.from(document.querySelectorAll('table'));
        for (const table of tables) {
            const rows = Array.from(table.querySelectorAll('tbody tr'));
            if (!rows.length) continue;
            const headers = Array.from(table.querySelectorAll('thead th')).map(th => normalizeHeader(th.textContent));
            const dateIndex = headers.indexOf('ofd date');
            const stationIndex = headers.indexOf('station');
            const cycleIndex = headers.indexOf('cycle name');
            const serviceIndex = headers.indexOf('service type');
            const sprIndex = headers.indexOf('spr');
            if ([dateIndex, stationIndex, cycleIndex, serviceIndex, sprIndex].some(index => index < 0)) continue;

            const dateRows = rows.filter(row => {
                const cells = row.querySelectorAll('td');
                return normalizeDateKey(cells[dateIndex]?.textContent) === normalizeDateKey(targetDate);
            });
            const pageStations = dateRows.map(row => {
                const cells = row.querySelectorAll('td');
                return normalizeText(cells[stationIndex]?.textContent).toUpperCase();
            }).filter(Boolean);
            observedSprStations = Array.from(new Set(observedSprStations.concat(pageStations)));
            const matchingRows = dateRows.filter(row => {
                const cells = row.querySelectorAll('td');
                return normalizeText(cells[stationIndex]?.textContent).toUpperCase() === targetNode;
            });
            return { table, matchingRows, cycleIndex, serviceIndex, sprIndex };
        }
        return null;
    };
    const appendSprValues = (tableInfo, values) => {
        tableInfo.matchingRows.forEach(row => {
            const cells = row.querySelectorAll('td');
            const cycle = normalizeText(cells[tableInfo.cycleIndex]?.textContent).toUpperCase();
            const service = normalizeText(cells[tableInfo.serviceIndex]?.textContent)
                .replace(/_/g, ' ')
                .replace(/\s+/g, ' ')
                .toUpperCase();
            const sprText = normalizeText(cells[tableInfo.sprIndex]?.textContent).replace(/,/g, '');
            const spr = Number(sprText);
            if (!cycle || !Number.isFinite(spr)) return;

            let type = '';
            if (service === 'AMFLEX KEI VAN') type = 'van';
            else if (service === 'AMFLEX KEI CAR') type = 'car';
            else if (service === 'STANDARD PARCEL') type = 'dsp';
            if (!type) return;

            if (!values[cycle]) values[cycle] = {};
            values[cycle][type] = spr;
        });
    };
    const collectSprValuesAcrossPages = async () => {
        const firstTableInfo = await waitFor(() => readSprTable(), 60000, 250);
        if (!firstTableInfo) throw new Error('OFD Date・Cycle Name・Service Type・SPR列を持つ表が見つかりませんでした');

        const values = {};
        const selectionRoot = firstTableInfo.table.closest('[data-selection-root="true"]');
        const getPageButtons = () => selectionRoot
            ? Array.from(selectionRoot.querySelectorAll('button[aria-label]')).filter(button => /^\d+$/.test(button.getAttribute('aria-label') || ''))
            : [];
        const pageNumbers = Array.from(new Set(getPageButtons().map(button => Number(button.getAttribute('aria-label')))))
            .filter(Number.isFinite)
            .sort((a, b) => a - b);

        if (!pageNumbers.length) {
            appendSprValues(firstTableInfo, values);
            return values;
        }

        for (const pageNumber of pageNumbers) {
            let pageButton = getPageButtons().find(button => Number(button.getAttribute('aria-label')) === pageNumber);
            if (!pageButton) continue;
            if (pageButton.getAttribute('aria-current') !== 'true') {
                clickLikeUser(pageButton);
                const selectedPage = await waitFor(() => {
                    pageButton = getPageButtons().find(button => Number(button.getAttribute('aria-label')) === pageNumber);
                    return pageButton && pageButton.getAttribute('aria-current') === 'true' ? pageButton : null;
                }, 10000);
                if (!selectedPage) throw new Error('BOGYO表の' + pageNumber + 'ページ目を開けませんでした');
                await sleep(700);
            }
            const tableInfo = await waitFor(() => readSprTable(), 10000, 200);
            if (tableInfo) appendSprValues(tableInfo, values);
        }
        return values;
    };

    try {
        await prepareBogyoSprView();
        const values = await collectSprValuesAcrossPages();
        if (!Object.keys(values).length) {
            const observed = observedSprStations.length ? '（表のStation: ' + observedSprStations.join(', ') + '）' : '';
            throw new Error('OFD Date「' + targetDate + '」・Station「' + targetNode + '」のVan・Car・DSP SPRが見つかりませんでした' + observed);
        }
        GM_setValue(resultStorageKey, JSON.stringify({
            requestId,
            date: targetDate,
            node: targetNode,
            values,
            completedAt: Date.now()
        }));
        console.info('[SchedulingUI] BOGYO SPR参照完了:', targetDate, targetNode, values);
    } catch (error) {
        console.error('[SchedulingUI] BOGYO SPR参照エラー', error);
        try {
            GM_setValue(resultStorageKey, JSON.stringify({
                requestId,
                date: targetDate,
                node: targetNode,
                error: error.message,
                completedAt: Date.now()
            }));
        } catch (storageError) { }
    } finally {
        try { GM_deleteValue(requestStorageKey); } catch (error) { }
    }
}

async function initBogyoCapSetAutomation() {
    'use strict';

    const requestStorageKey = 'schedulingui-bogyo-capset-request';
    const params = new URLSearchParams(window.location.search);
    let savedRequest = null;
    try {
        const savedValue = GM_getValue(requestStorageKey, '');
        savedRequest = savedValue ? JSON.parse(savedValue) : null;
    } catch (error) {
        console.warn('[SchedulingUI] BOGYO連携データを読み取れませんでした', error);
    }

    const savedRequestIsFresh = savedRequest
        && Number.isFinite(savedRequest.requestedAt)
        && Date.now() - savedRequest.requestedAt < 5 * 60 * 1000;
    const requestedByUrl = params.get('suiAuto') === '1';
    const targetDate = params.get('suiDate') || (savedRequestIsFresh ? savedRequest.date : '');
    const targetNode = (params.get('suiNode') || (savedRequestIsFresh ? savedRequest.node : '') || '').trim().toUpperCase();
    const targetCaps = savedRequestIsFresh && savedRequest.caps && typeof savedRequest.caps === 'object'
        ? savedRequest.caps
        : {};
    if ((!requestedByUrl && !savedRequestIsFresh) || !targetDate || !targetNode) return;

    console.info('[SchedulingUI] BOGYO CapSet自動選択を開始します:', targetDate, targetNode);

    // 自動入力用パラメータは取得後にURLから除去する。
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete('suiAuto');
    cleanUrl.searchParams.delete('suiDate');
    cleanUrl.searchParams.delete('suiNode');
    window.history.replaceState(null, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);

    const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
    const normalizeText = (value) => String(value || '').replace(/\s+/g, ' ').trim();
    const isVisible = (element) => !!(element && (element.offsetWidth || element.offsetHeight || element.getClientRects().length));
    const waitFor = async (getter, timeoutMs = 30000, intervalMs = 150) => {
        const startedAt = Date.now();
        let hiddenStartedAt = document.hidden ? Date.now() : null;
        let hiddenDuration = 0;
        const handleVisibilityChange = () => {
            if (document.hidden) {
                if (hiddenStartedAt === null) hiddenStartedAt = Date.now();
            } else if (hiddenStartedAt !== null) {
                hiddenDuration += Date.now() - hiddenStartedAt;
                hiddenStartedAt = null;
            }
        };
        document.addEventListener('visibilitychange', handleVisibilityChange);
        try {
            while (true) {
                const currentHiddenDuration = hiddenStartedAt === null ? 0 : Date.now() - hiddenStartedAt;
                const activeElapsed = Date.now() - startedAt - hiddenDuration - currentHiddenDuration;
                if (activeElapsed >= timeoutMs) return null;
                if (!document.hidden) {
                    const result = getter();
                    if (result) return result;
                }
                await sleep(intervalMs);
            }
        } finally {
            document.removeEventListener('visibilitychange', handleVisibilityChange);
        }
    };

    const findTextControl = (text) => {
        const candidates = Array.from(document.querySelectorAll('button, a, [role="tab"], span'));
        const label = candidates.find(element => isVisible(element) && normalizeText(element.textContent) === text);
        return label ? (label.closest('button, a, [role="tab"]') || label) : null;
    };

    const findVisibleButtonByText = (pattern) => Array.from(document.querySelectorAll('button'))
        .find(button => isVisible(button) && pattern.test(normalizeText(button.textContent)));

    const findInteractableButtonByText = (pattern) => {
        const button = findVisibleButtonByText(pattern);
        if (!button || !button.isConnected || button.disabled) return null;
        const rect = button.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return hit && (button === hit || button.contains(hit) || hit.closest('button') === button) ? button : null;
    };

    const clickLikeUser = (element) => {
        element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        element.focus({ preventScroll: true });
        const base = { bubbles: true, cancelable: true, composed: true, button: 0 };
        if (typeof PointerEvent === 'function') {
            element.dispatchEvent(new PointerEvent('pointerdown', { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 1 }));
        }
        element.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
        if (typeof PointerEvent === 'function') {
            element.dispatchEvent(new PointerEvent('pointerup', { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 0 }));
        }
        element.dispatchEvent(new MouseEvent('mouseup', { ...base, buttons: 0 }));
        element.dispatchEvent(new MouseEvent('click', { ...base, buttons: 0 }));
    };

    const getBogyoTableInfo = () => {
        const tables = Array.from(document.querySelectorAll('table'));
        for (const table of tables) {
            if (!isVisible(table)) continue;
            const rows = Array.from(table.querySelectorAll('tbody tr'));
            if (!rows.length) continue;
            const headers = Array.from(table.querySelectorAll('thead th')).map(th => normalizeText(th.textContent));
            const dateIndex = headers.findIndex(text => text === 'OFD Date');
            const stationIndex = headers.findIndex(text => text === 'Station');
            const cycleIndex = headers.findIndex(text => text === 'Cycle Name');
            const otrIndex = headers.findIndex(text => text === 'OTR');
            const cvpIndex = headers.findIndex(text => text === 'CvP');
            const sourceSoftIndex = headers.findIndex(text => text === 'Soft Cap');
            const sourceHardIndex = headers.findIndex(text => text === 'Hard Cap');
            const softIndex = headers.findIndex(text => text === 'DS Soft Cap');
            const hardIndex = headers.findIndex(text => text === 'DS Hard Cap');
            if ([dateIndex, stationIndex, cycleIndex, otrIndex, cvpIndex, sourceSoftIndex, sourceHardIndex, softIndex, hardIndex].every(index => index >= 0)) {
                return { table, rows, dateIndex, stationIndex, cycleIndex, otrIndex, cvpIndex, sourceSoftIndex, sourceHardIndex, softIndex, hardIndex };
            }
        }
        return null;
    };

    const findBogyoCycleRow = (cycleName) => {
        const info = getBogyoTableInfo();
        if (!info) return null;
        const expectedCycle = normalizeText(cycleName).toUpperCase();
        const expectedDate = normalizeText(targetDate);
        const expectedStation = normalizeText(targetNode).toUpperCase();
        const row = info.rows.find(candidate => {
            const cells = candidate.querySelectorAll('td');
            return cells[info.dateIndex] && normalizeText(cells[info.dateIndex].textContent) === expectedDate &&
                cells[info.stationIndex] && normalizeText(cells[info.stationIndex].textContent).toUpperCase() === expectedStation &&
                cells[info.cycleIndex] && normalizeText(cells[info.cycleIndex].textContent).toUpperCase() === expectedCycle;
        });
        return row ? { ...info, row } : null;
    };

    const areBogyoSourceCapsLoaded = (cycleNames) => cycleNames.every(cycleName => {
        const info = findBogyoCycleRow(cycleName);
        if (!info) return false;
        const cells = info.row.querySelectorAll('td');
        return [info.otrIndex, info.cvpIndex, info.sourceSoftIndex, info.sourceHardIndex].every(index => {
            const text = normalizeText(cells[index]?.textContent);
            return text !== '' && text !== '-';
        });
    });

    const readBogyoCellNumber = (cells, index) => {
        const text = normalizeText(cells[index]?.textContent).replace(/,/g, '');
        if (text === '' || text === '-') return null;
        const value = Number(text);
        return Number.isFinite(value) ? value : null;
    };

    const buildAdjustedBogyoCaps = (cycleNames, requestedCaps) => {
        const adjusted = {};
        cycleNames.forEach(cycle => {
            const info = findBogyoCycleRow(cycle);
            if (!info) return;
            const cells = info.row.querySelectorAll('td');
            const sourceSoftRaw = readBogyoCellNumber(cells, info.sourceSoftIndex);
            const sourceHardRaw = readBogyoCellNumber(cells, info.sourceHardIndex);
            const sourceSoft = sourceSoftRaw === null ? null : Math.floor(sourceSoftRaw);
            const sourceHard = sourceHardRaw === null ? null : Math.floor(sourceHardRaw);
            const requestedSoft = Math.round(Number(requestedCaps[cycle].soft));
            const requestedHard = Math.round(Number(requestedCaps[cycle].hard));
            let direction = null;
            if (sourceSoft !== null && requestedSoft > sourceSoft) direction = 'increase';
            else if (sourceSoft !== null && requestedSoft < sourceSoft) direction = 'decrease';
            else if (sourceHard !== null && requestedHard > sourceHard) direction = 'increase';
            else if (sourceHard !== null && requestedHard < sourceHard) direction = 'decrease';

            let soft = requestedSoft;
            let hard = requestedHard;
            let softAdjusted = false;
            let hardAdjusted = false;
            if (direction === 'increase' && sourceHard !== null && hard < sourceHard) {
                hard = sourceHard;
                hardAdjusted = true;
            } else if (direction === 'decrease' && sourceHard !== null && hard > sourceHard) {
                hard = sourceHard;
                hardAdjusted = true;
            }

            adjusted[cycle] = {
                soft,
                hard,
                requestedSoft,
                requestedHard,
                sourceSoft,
                sourceHard,
                direction,
                softAdjusted,
                hardAdjusted
            };
        });
        return adjusted;
    };

    const setControlledInputValue = (input, value) => {
        const nextValue = String(value);
        input.focus();
        input.select();

        let insertedAsUserInput = false;
        try {
            insertedAsUserInput = document.execCommand('insertText', false, nextValue) && input.value === nextValue;
        } catch (error) { }

        if (!insertedAsUserInput) {
            const previousValue = input.value;
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
            if (setter) setter.call(input, nextValue);
            else input.value = nextValue;
            if (input._valueTracker) input._valueTracker.setValue(previousValue);
            input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        }

        input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        input.blur();
    };

    const findSelectedToken = (value) => Array.from(document.querySelectorAll('[role="group"][aria-label]'))
        .find(token => normalizeText(token.getAttribute('aria-label')).toUpperCase() === String(value).toUpperCase());

    const findVisibleDropdownChoices = (trigger) => {
        const triggerRect = trigger.getBoundingClientRect();
        const listboxes = Array.from(document.querySelectorAll('[role="listbox"]'))
            .filter(listbox => isVisible(listbox))
            .filter(listbox => {
                const rect = listbox.getBoundingClientRect();
                const verticallyNear = rect.bottom >= triggerRect.top - 4 && rect.top - triggerRect.bottom < 700;
                const horizontallyAligned = rect.right > triggerRect.left && rect.left < triggerRect.right;
                return verticallyNear && horizontallyAligned;
            })
            .sort((a, b) => Math.abs(a.getBoundingClientRect().top - triggerRect.bottom) -
                Math.abs(b.getBoundingClientRect().top - triggerRect.bottom));
        const listbox = listboxes[0];
        if (!listbox) return [];

        let choices = Array.from(listbox.querySelectorAll('[role="option"]'));
        if (!choices.length) choices = Array.from(listbox.querySelectorAll('li'));
        return choices.filter(element => normalizeText(element.getAttribute('aria-label') || element.textContent));
    };

    const findVisibleDropdownChoice = (trigger, value) => {
        const expected = normalizeText(value).toUpperCase();
        return findVisibleDropdownChoices(trigger)
            .find(element => normalizeText(element.getAttribute('aria-label') || element.textContent).toUpperCase() === expected) || null;
    };

    const normalizeBogyoReasonText = (value) => {
        const text = normalizeText(value);
        const upper = text.toUpperCase();
        if (upper.includes('INCREASE - OTR CAPACITY ADJUSTMENT')) return 'Increase - OTR Capacity Adjustment';
        if (upper.includes('DECREASE - OTR CAPACITY')) return 'Decrease - OTR capacity';
        if (/\bOTHER\b/i.test(text)) return 'Other';
        return text;
    };

    const findBogyoReasonChoice = (trigger) => findVisibleDropdownChoices(trigger)[0] || null;

    const createBogyoConfirmationTableImage = async (table) => {
        const tableRect = table.getBoundingClientRect();
        const firstHeader = table.querySelector('thead th');
        const firstColumnWidth = firstHeader ? firstHeader.getBoundingClientRect().width : 0;
        const width = Math.max(1, Math.ceil(tableRect.width - firstColumnWidth));
        const height = Math.max(1, Math.ceil(tableRect.height));
        const clone = table.cloneNode(true);
        clone.querySelectorAll('tr').forEach(row => row.firstElementChild?.remove());
        clone.querySelector('#schedulingui-bogyo-copy-image')?.remove();
        clone.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
        clone.style.cssText = 'width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0 3px;background:#fff;color:#333;font:12px Arial,sans-serif;';

        clone.querySelectorAll('th,td').forEach(cell => {
            const isHeader = cell.tagName === 'TH';
            let background = isHeader ? '#FFF9C4' : '#F7F7F7';
            let color = isHeader ? '#555555' : '#333333';
            if (!isHeader && cell.classList.contains('bogyo-soft-col')) {
                background = '#E3F2FD';
                color = '#1E88E5';
            }
            if (!isHeader && cell.classList.contains('bogyo-hard-col')) {
                background = '#F3E5F5';
                color = '#9C27B0';
            }
            if (cell.classList.contains('bogyo-cap-corrected')) color = '#EF5350';
            cell.style.cssText = 'width:auto;border:none;padding:7px 6px;text-align:center;white-space:nowrap;' +
                'background:' + background + ';color:' + color + ';font-weight:' +
                (isHeader || cell.classList.contains('bogyo-soft-col') || cell.classList.contains('bogyo-hard-col') ? '700' : '400') + ';';
        });
        clone.querySelectorAll('.bogyo-cap-arrow').forEach(arrow => {
            let color = '#AAAAAA';
            let transform = 'none';
            if (arrow.classList.contains('bogyo-cap-arrow-up')) { color = '#42A5F5'; transform = 'rotate(-90deg)'; }
            if (arrow.classList.contains('bogyo-cap-arrow-down')) { color = '#EF5350'; transform = 'rotate(90deg)'; }
            arrow.style.cssText = 'display:inline-block;margin-left:6px;color:' + color + ';font:700 16px/1 "Segoe UI Symbol",sans-serif;transform:' + transform + ';';
        });

        const wrapper = document.createElement('div');
        wrapper.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
        wrapper.style.cssText = 'width:' + width + 'px;height:' + height + 'px;background:#fff;overflow:hidden;';
        wrapper.appendChild(clone);
        const serialized = new XMLSerializer().serializeToString(wrapper);
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '">' +
            '<foreignObject width="100%" height="100%">' + serialized + '</foreignObject></svg>';
        const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });

        let drawable;
        let bitmap = null;
        try {
            bitmap = await createImageBitmap(svgBlob);
            drawable = bitmap;
        } catch (error) {
            const url = URL.createObjectURL(svgBlob);
            try {
                const image = new Image();
                image.src = url;
                await image.decode();
                drawable = image;
            } finally {
                URL.revokeObjectURL(url);
            }
        }

        const scale = 2;
        const canvas = document.createElement('canvas');
        canvas.width = width * scale;
        canvas.height = height * scale;
        const context = canvas.getContext('2d');
        context.fillStyle = '#FFFFFF';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.scale(scale, scale);
        context.drawImage(drawable, 0, 0, width, height);
        bitmap?.close();

        let outputCanvas = canvas;
        try {
            const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
            let lastContentY = canvas.height - 1;
            outer: for (; lastContentY >= 0; lastContentY--) {
                const rowOffset = lastContentY * canvas.width * 4;
                for (let x = 0; x < canvas.width; x++) {
                    const offset = rowOffset + x * 4;
                    if (pixels[offset] < 250 || pixels[offset + 1] < 250 || pixels[offset + 2] < 250) break outer;
                }
            }
            const croppedHeight = Math.min(canvas.height, Math.max(scale, lastContentY + 1 + scale));
            if (croppedHeight < canvas.height) {
                outputCanvas = document.createElement('canvas');
                outputCanvas.width = canvas.width;
                outputCanvas.height = croppedHeight;
                outputCanvas.getContext('2d').drawImage(canvas, 0, 0);
            }
        } catch (error) { }

        const pngBlob = await new Promise((resolve, reject) => {
            outputCanvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG画像を作成できませんでした')), 'image/png');
        });
        return pngBlob;
    };

    let bogyoConfirmationStyleReady = false;
    const ensureBogyoConfirmationStyles = () => {
        if (bogyoConfirmationStyleReady) return;
        const css = [
            '#schedulingui-bogyo-confirm{background:#fff;color:#333;border:2px solid #fff;border-radius:8px;padding:18px;min-width:820px;max-width:96vw;box-sizing:border-box;font-family:Arial,sans-serif;font-size:12px;box-shadow:0 6px 24px rgba(0,0,0,.35);}',
            '#schedulingui-bogyo-confirm::backdrop{background:rgba(0,0,0,.55);}',
            '#schedulingui-bogyo-confirm h2{color:#333;margin:0 0 10px;padding:0 0 8px;border-bottom:2px solid #fff;font-size:18px;}',
            '#schedulingui-bogyo-confirm p{color:#333;margin:8px 0;}',
            '#schedulingui-bogyo-confirm table{width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0 3px;background:#fff;color:#333;}',
            '#schedulingui-bogyo-confirm thead{background:#fff;}',
            '#schedulingui-bogyo-confirm th,#schedulingui-bogyo-confirm td{width:auto;border:none;padding:7px 6px;text-align:center;white-space:nowrap;color:#333;}',
            '#schedulingui-bogyo-confirm th{color:#666;font-weight:bold;}',
            '#schedulingui-bogyo-confirm tbody td{background:#f7f7f7;}',
            '#schedulingui-bogyo-confirm .bogyo-soft-col{background:#e3f2fd;color:#1e88e5;font-weight:bold;}',
            '#schedulingui-bogyo-confirm .bogyo-hard-col{background:#f3e5f5;color:#9c27b0;font-weight:bold;}',
            '#schedulingui-bogyo-confirm thead th{background:#fff9c4!important;color:#555!important;}',
            '#schedulingui-bogyo-confirm .bogyo-cap-corrected{color:#ef5350!important;font-weight:bold;}',
            '#schedulingui-bogyo-confirm button{background:#222;color:#fff;border:1px solid #aaa;border-radius:3px;padding:4px 8px;font-weight:bold;cursor:pointer;}',
            '#schedulingui-bogyo-confirm button[aria-pressed="false"]{background:#c62828;border-color:#ef9a9a;}',
            '#schedulingui-bogyo-confirm button[aria-pressed="true"]{background:#00796b;border-color:#80cbc4;}',
            '#schedulingui-bogyo-confirm button:disabled{background:#555;color:#bbb;cursor:not-allowed;}',
            '#schedulingui-bogyo-confirm button[aria-pressed="false"]:disabled{background:#8e0000;color:#ddd;border-color:#ef9a9a;}',
            '#schedulingui-bogyo-actions{text-align:right;margin-top:12px;}',
            '#schedulingui-bogyo-actions button{min-width:72px;padding:6px 12px;}',
            '#schedulingui-bogyo-copy-actions{text-align:right;margin:4px 0 6px;}',
            '#schedulingui-bogyo-execute{background:#00796b!important;border-color:#80cbc4!important;color:#fff!important;}',
            '#schedulingui-bogyo-cancel{background:#37474f!important;border-color:#78909c!important;color:#fff!important;}',
            '#schedulingui-bogyo-copy-image{min-width:72px!important;margin:0;padding:6px 12px!important;background:#1e88e5!important;border-color:#90caf9!important;color:#fff!important;font-size:12px!important;}',
            '#schedulingui-bogyo-confirm .bogyo-cap-arrow{display:inline-block;margin-left:6px;border:none;padding:0;font-family:"Segoe UI Symbol","Arial Unicode MS",sans-serif;font-size:16px;font-weight:bold;line-height:1;vertical-align:middle;}',
            '#schedulingui-bogyo-confirm .bogyo-cap-arrow-up{color:#42a5f5;transform:rotate(-90deg);}',
            '#schedulingui-bogyo-confirm .bogyo-cap-arrow-down{color:#ef5350;transform:rotate(90deg);}',
            '#schedulingui-bogyo-confirm .bogyo-cap-arrow-same{color:#aaa;transform:none;}',
            '#schedulingui-bogyo-status{position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);z-index:2147483647;min-width:220px;padding:28px 48px;border-radius:8px;background:rgba(0,0,0,.82);color:#fff;font:700 36px/1.4 Arial,sans-serif;text-align:center;box-shadow:0 4px 16px rgba(0,0,0,.35);pointer-events:none;}'
        ].join('');
        try {
            if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in document) {
                const sheet = new CSSStyleSheet();
                sheet.replaceSync(css);
                document.adoptedStyleSheets = Array.from(document.adoptedStyleSheets).concat(sheet);
                bogyoConfirmationStyleReady = true;
                return;
            }
        } catch (error) { }
        const style = document.createElement('style');
        style.textContent = css;
        document.head.appendChild(style);
        bogyoConfirmationStyleReady = true;
    };

    const showBogyoCapSetConfirmation = (cycleNames, targetCaps) => new Promise(resolve => {
        ensureBogyoConfirmationStyles();
        const dialog = document.createElement('dialog');
        dialog.id = 'schedulingui-bogyo-confirm';
        dialog.setAttribute('aria-label', 'BOGYO CapSet確認');

        const title = document.createElement('h2');
        title.textContent = 'BOGYO CapSet確認';
        dialog.appendChild(title);

        const summary = document.createElement('p');
        summary.textContent = 'OFD Date: ' + targetDate + ' / Node: ' + targetNode;
        dialog.appendChild(summary);

        const guide = document.createElement('p');
        guide.textContent = 'ONのCycleだけCapSetします。内容を確認してから実行してください。';
        dialog.appendChild(guide);

        const copyActions = document.createElement('p');
        copyActions.id = 'schedulingui-bogyo-copy-actions';
        const copyImageButton = document.createElement('button');
        copyImageButton.id = 'schedulingui-bogyo-copy-image';
        copyImageButton.type = 'button';
        copyImageButton.textContent = '画像コピー';
        copyImageButton.title = 'CycleからAfter Hardまでを画像としてクリップボードへコピー';
        copyActions.appendChild(copyImageButton);
        dialog.appendChild(copyActions);

        const table = document.createElement('table');
        table.setAttribute('cellpadding', '6');
        table.setAttribute('cellspacing', '0');
        const thead = document.createElement('thead');
        const headerRow = document.createElement('tr');
        ['実行', 'Cycle', 'Before Soft', 'After Soft', 'Before Hard', 'After Hard'].forEach(text => {
            const th = document.createElement('th');
            th.textContent = text;
            if (text.includes('Soft')) th.classList.add('bogyo-soft-col');
            if (text.includes('Hard')) th.classList.add('bogyo-hard-col');
            headerRow.appendChild(th);
        });
        thead.appendChild(headerRow);
        table.appendChild(thead);

        const tbody = document.createElement('tbody');
        const enabled = {};
        cycleNames.forEach(cycle => {
            const info = findBogyoCycleRow(cycle);
            if (!info) return;
            const cells = info.row.querySelectorAll('td');
            const beforeSoft = readBogyoCellNumber(cells, info.softIndex);
            const beforeHard = readBogyoCellNumber(cells, info.hardIndex);
            const cap = targetCaps[cycle];
            const afterSoft = Number(cap.soft);
            const afterHard = Number(cap.hard);
            const unchanged = beforeSoft === afterSoft && beforeHard === afterHard;
            enabled[cycle] = !unchanged;

            const row = document.createElement('tr');
            const toggleCell = document.createElement('td');
            const toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.textContent = enabled[cycle] ? 'ON' : 'OFF';
            toggle.setAttribute('aria-pressed', enabled[cycle] ? 'true' : 'false');
            toggle.addEventListener('click', () => {
                enabled[cycle] = !enabled[cycle];
                toggle.textContent = enabled[cycle] ? 'ON' : 'OFF';
                toggle.setAttribute('aria-pressed', enabled[cycle] ? 'true' : 'false');
            });
            toggleCell.appendChild(toggle);
            row.appendChild(toggleCell);

            const appendTextCell = (value, className) => {
                const td = document.createElement('td');
                td.textContent = String(value);
                if (className) td.className = className;
                row.appendChild(td);
            };
            appendTextCell(cycle);
            appendTextCell(beforeSoft === null ? '-' : beforeSoft, 'bogyo-soft-col');

            const afterSoftCell = document.createElement('td');
            afterSoftCell.classList.add('bogyo-soft-col');
            if (cap.softAdjusted) afterSoftCell.classList.add('bogyo-cap-corrected');
            afterSoftCell.appendChild(document.createTextNode(String(afterSoft)));
            const softChange = beforeSoft === null ? 0 : Math.sign(afterSoft - beforeSoft);
            const arrow = document.createElement('span');
            arrow.className = 'bogyo-cap-arrow ' + (softChange > 0
                ? 'bogyo-cap-arrow-up'
                : (softChange < 0 ? 'bogyo-cap-arrow-down' : 'bogyo-cap-arrow-same'));
            arrow.textContent = '➜';
            arrow.title = softChange > 0 ? 'Soft増加' : (softChange < 0 ? 'Soft減少' : 'Soft変更なし');
            afterSoftCell.appendChild(arrow);
            row.appendChild(afterSoftCell);

            appendTextCell(beforeHard === null ? '-' : beforeHard, 'bogyo-hard-col');

            const afterHardCell = document.createElement('td');
            afterHardCell.classList.add('bogyo-hard-col');
            if (cap.hardAdjusted) afterHardCell.classList.add('bogyo-cap-corrected');
            afterHardCell.appendChild(document.createTextNode(String(afterHard)));
            const hardChange = beforeHard === null ? 0 : Math.sign(afterHard - beforeHard);
            const hardArrow = document.createElement('span');
            hardArrow.className = 'bogyo-cap-arrow ' + (hardChange > 0
                ? 'bogyo-cap-arrow-up'
                : (hardChange < 0 ? 'bogyo-cap-arrow-down' : 'bogyo-cap-arrow-same'));
            hardArrow.textContent = '➜';
            hardArrow.title = hardChange > 0 ? 'Hard増加' : (hardChange < 0 ? 'Hard減少' : 'Hard変更なし');
            afterHardCell.appendChild(hardArrow);
            row.appendChild(afterHardCell);
            tbody.appendChild(row);
        });
        table.appendChild(tbody);
        dialog.appendChild(table);

        let copyImageBlob = null;
        const canCopyImage = !!(navigator.clipboard && typeof navigator.clipboard.write === 'function' && typeof ClipboardItem === 'function');
        if (copyImageButton) {
            copyImageButton.disabled = true;
            copyImageButton.textContent = canCopyImage ? '準備中…' : '非対応';
            if (!canCopyImage) copyImageButton.title = 'このブラウザでは画像のクリップボードコピーを利用できません';
            copyImageButton.addEventListener('click', async () => {
                if (!copyImageBlob) return;
                try {
                    await navigator.clipboard.write([new ClipboardItem({ 'image/png': copyImageBlob })]);
                    copyImageButton.textContent = 'コピー済み';
                    setTimeout(() => {
                        if (copyImageButton?.isConnected) copyImageButton.textContent = '画像コピー';
                    }, 1500);
                } catch (error) {
                    console.error('[SchedulingUI] 確認表の画像コピーに失敗しました', error);
                    alert('画像をクリップボードへコピーできませんでした。\n' + error.message);
                }
            });
        }

        const actions = document.createElement('p');
        actions.id = 'schedulingui-bogyo-actions';
        const executeButton = document.createElement('button');
        executeButton.id = 'schedulingui-bogyo-execute';
        executeButton.type = 'button';
        executeButton.textContent = '実行';
        const cancelButton = document.createElement('button');
        cancelButton.id = 'schedulingui-bogyo-cancel';
        cancelButton.type = 'button';
        cancelButton.textContent = 'キャンセル';
        actions.appendChild(executeButton);
        actions.appendChild(document.createTextNode(' '));
        actions.appendChild(cancelButton);
        dialog.appendChild(actions);

        let settled = false;
        const finish = result => {
            if (settled) return;
            settled = true;
            dialog.close();
            dialog.remove();
            resolve(result);
        };
        executeButton.addEventListener('click', () => {
            const selected = cycleNames.filter(cycle => enabled[cycle]);
            if (!selected.length) {
                alert('実行するCycleを1つ以上ONにしてください。');
                return;
            }
            finish(selected);
        });
        cancelButton.addEventListener('click', () => finish(null));
        dialog.addEventListener('cancel', event => {
            event.preventDefault();
            finish(null);
        });

        document.body.appendChild(dialog);
        dialog.showModal();
        if (copyImageButton && canCopyImage) {
            requestAnimationFrame(async () => {
                try {
                    copyImageBlob = await createBogyoConfirmationTableImage(table);
                    if (copyImageButton.isConnected) {
                        copyImageButton.disabled = false;
                        copyImageButton.textContent = '画像コピー';
                    }
                } catch (error) {
                    console.error('[SchedulingUI] 確認表の画像作成に失敗しました', error);
                    if (copyImageButton.isConnected) {
                        copyImageButton.disabled = true;
                        copyImageButton.textContent = '作成失敗';
                        copyImageButton.title = error.message;
                    }
                }
            });
        }
    });

    const completedCycles = [];
    const skippedCycles = [];
    let bogyoStatusElement = null;
    const setBogyoStatus = (text) => {
        if (!text) {
            bogyoStatusElement?.remove();
            bogyoStatusElement = null;
            return;
        }
        ensureBogyoConfirmationStyles();
        if (!bogyoStatusElement || !bogyoStatusElement.isConnected) {
            bogyoStatusElement = document.createElement('div');
            bogyoStatusElement.id = 'schedulingui-bogyo-status';
            bogyoStatusElement.setAttribute('role', 'status');
            bogyoStatusElement.setAttribute('aria-live', 'polite');
            document.body.appendChild(bogyoStatusElement);
        }
        bogyoStatusElement.textContent = text;
    };

    setBogyoStatus('Setting…');
    try {
        if (window.location.pathname !== '/ssd-updates') {
            const ssdUpdatesLink = await waitFor(() => document.querySelector('a[href="/ssd-updates"]'));
            if (!ssdUpdatesLink) throw new Error('SSD Updatesリンクが見つかりません');
            ssdUpdatesLink.click();
            const moved = await waitFor(() => window.location.pathname === '/ssd-updates');
            if (!moved) throw new Error('SSD Updates画面を開けませんでした');
        }

        await sleep(500);

        const visibleInputs = await waitFor(() => {
            const dateButton = findVisibleButtonByText(/^select\s+ofd\s+dates?$/i);
            const nodeButton = findVisibleButtonByText(/^select\s+nodes?$/i);
            return dateButton && nodeButton ? { dateButton, nodeButton } : null;
        }, 30000);
        if (!visibleInputs) throw new Error('OFD DateとNodeの入力欄が表示されませんでした');
        console.info('[SchedulingUI] OFD DateとNodeの入力欄の表示を確認しました');
        await sleep(1500);

        const dateButton = await waitFor(() => findInteractableButtonByText(/^select\s+ofd\s+dates?$/i), 10000);
        if (!dateButton) throw new Error('OFD Dateボタンがクリック可能な状態になりませんでした');

        if (!findSelectedToken(targetDate)) {
            console.info('[SchedulingUI] OFD Dateボタンをクリックします');
            clickLikeUser(dateButton);
            const dateDropdownOpen = await waitFor(() => dateButton.getAttribute('aria-expanded') === 'true', 5000);
            if (!dateDropdownOpen) throw new Error('OFD Dateのドロップダウンが開きませんでした');
            console.info('[SchedulingUI] OFD Dateドロップダウンの表示を確認しました');

            const dateOptionVisible = await waitFor(() => findVisibleDropdownChoice(dateButton, targetDate), 2000);
            if (!dateOptionVisible) throw new Error('OFD Dateのドロップダウンに日付（' + targetDate + '）が表示されませんでした');
            console.info('[SchedulingUI] OFD Date候補の表示を確認しました:', targetDate);
            await sleep(300);

            const dateOption = findVisibleDropdownChoice(dateButton, targetDate);
            if (!dateOption) throw new Error('表示された日付（' + targetDate + '）を取得できませんでした');
            clickLikeUser(dateOption);
            console.info('[SchedulingUI] OFD Date候補をクリックしました:', targetDate);
            const dateSelected = await waitFor(() => findSelectedToken(targetDate), 8000);
            if (!dateSelected) throw new Error('日付（' + targetDate + '）を選択できませんでした');
            await sleep(300);
        }

        const nodeButton = await waitFor(() => findInteractableButtonByText(/^select\s+nodes?$/i), 10000);
        if (!nodeButton) throw new Error('Nodeボタンがクリック可能な状態になりませんでした');

        if (!findSelectedToken(targetNode)) {
            console.info('[SchedulingUI] Nodeボタンをクリックします');
            clickLikeUser(nodeButton);
            const nodeDropdownOpen = await waitFor(() => nodeButton.getAttribute('aria-expanded') === 'true', 5000);
            if (!nodeDropdownOpen) throw new Error('Nodeのドロップダウンが開きませんでした');
            console.info('[SchedulingUI] Nodeドロップダウンの表示を確認しました');

            const nodeOptionVisible = await waitFor(() => findVisibleDropdownChoice(nodeButton, targetNode), 10000);
            if (!nodeOptionVisible) throw new Error('NodeのドロップダウンにNode（' + targetNode + '）が表示されませんでした');
            console.info('[SchedulingUI] Node候補の表示を確認しました:', targetNode);
            await sleep(300);

            const nodeOption = findVisibleDropdownChoice(nodeButton, targetNode);
            if (!nodeOption) throw new Error('表示されたNode（' + targetNode + '）を取得できませんでした');
            clickLikeUser(nodeOption);
            console.info('[SchedulingUI] Node候補をクリックしました:', targetNode);
            const nodeSelected = await waitFor(() => findSelectedToken(targetNode), 8000);
            if (!nodeSelected) throw new Error('Node（' + targetNode + '）を選択できませんでした');
        }

        await sleep(300);
        const closeNodeButton = await waitFor(() => findInteractableButtonByText(/^select\s+nodes?$/i), 5000);
        if (!closeNodeButton) throw new Error('Nodeドロップダウンを閉じるボタンが見つかりませんでした');

        if (closeNodeButton.getAttribute('aria-expanded') === 'true') {
            console.info('[SchedulingUI] Nodeボタンを再クリックしてドロップダウンを閉じます');
            clickLikeUser(closeNodeButton);
            const dropdownClosed = await waitFor(() => {
                const currentButton = findVisibleButtonByText(/^select\s+nodes?$/i);
                return currentButton && currentButton.getAttribute('aria-expanded') !== 'true';
            }, 5000);
            if (!dropdownClosed) throw new Error('Nodeのドロップダウンを閉じられませんでした');
            console.info('[SchedulingUI] Nodeドロップダウンを閉じました');
        }

        const capUpliftTab = await waitFor(() => findTextControl('Cap Uplift'), 10000);
        if (!capUpliftTab) throw new Error('Cap Upliftタブが見つかりません');
        console.info('[SchedulingUI] 日付とNodeの選択後にCap Upliftタブを開きます');
        clickLikeUser(capUpliftTab);
        setBogyoStatus('Cap Uplift表示待ち…');
        const capUpliftTableVisible = await waitFor(() => getBogyoTableInfo(), 30000);
        if (!capUpliftTableVisible) throw new Error('Cap Upliftの表が表示されませんでした');
        console.info('[SchedulingUI] Cap Upliftの表表示を確認しました');

        const capCycleOrder = ['SSD_1', 'SSD_1_B', 'SSD_2', 'SSD_3', 'SSD_3_B', 'SSD_4'];
        const targetCycles = capCycleOrder.filter(cycle => {
            const cap = targetCaps[cycle];
            return cap && Number.isFinite(Number(cap.soft)) && Number.isFinite(Number(cap.hard));
        });
        if (targetCycles.length !== capCycleOrder.length) {
            const missing = capCycleOrder.filter(cycle => !targetCycles.includes(cycle));
            throw new Error('SUIのSoft/Hard値が不足しています: ' + missing.join(', '));
        }

        setBogyoStatus('BOGYOデータ読込待ち…');
        const sourceCapsLoaded = await waitFor(() => areBogyoSourceCapsLoaded(targetCycles), 60000);
        if (!sourceCapsLoaded) throw new Error('BOGYOのOTR・CvP・Soft Cap・Hard Capが読み込まれませんでした');

        setBogyoStatus('CapSet確認待ち…');
        const adjustedTargetCaps = buildAdjustedBogyoCaps(targetCycles, targetCaps);
        const cyclesToProcess = await showBogyoCapSetConfirmation(targetCycles, adjustedTargetCaps);
        if (!cyclesToProcess) {
            console.info('[SchedulingUI] BOGYO CapSetはユーザーによりキャンセルされました:', targetDate, targetNode);
            return;
        }
        console.info('[SchedulingUI] BOGYO CapSet対象Cycle:', cyclesToProcess);

        const completedReasons = {};
        for (let cycleIndex = 0; cycleIndex < cyclesToProcess.length; cycleIndex++) {
            const targetCycle = cyclesToProcess[cycleIndex];
            const targetCap = adjustedTargetCaps[targetCycle];
            const softValue = Number(targetCap.soft);
            const hardValue = Number(targetCap.hard);
            setBogyoStatus(targetCycle + ' 入力中…');

            const cycleRowInfo = await waitFor(() => findBogyoCycleRow(targetCycle), 30000);
            if (!cycleRowInfo) throw new Error('Cycle Name「' + targetCycle + '」の行が見つかりません');
            const initialCells = cycleRowInfo.row.querySelectorAll('td');
            const currentDsSoft = Number(normalizeText(initialCells[cycleRowInfo.softIndex]?.textContent).replace(/,/g, ''));
            const currentDsHard = Number(normalizeText(initialCells[cycleRowInfo.hardIndex]?.textContent).replace(/,/g, ''));
            if (currentDsSoft === softValue && currentDsHard === hardValue) {
                completedCycles.push(targetCycle);
                completedReasons[targetCycle] = '変更なし';
                console.info('[SchedulingUI] BOGYO CapSet変更不要:', targetCycle, { soft: softValue, hard: hardValue });
                continue;
            }

            const sourceSoft = Number(targetCap.sourceSoft);
            const sourceHard = Number(targetCap.sourceHard);
            const isIncrease = targetCap.direction === 'increase' &&
                Number.isFinite(sourceSoft) && Number.isFinite(sourceHard) &&
                softValue >= sourceSoft && hardValue >= sourceHard &&
                (softValue > sourceSoft || hardValue > sourceHard);
            const isDecrease = targetCap.direction === 'decrease' &&
                Number.isFinite(sourceSoft) && Number.isFinite(sourceHard) &&
                softValue <= sourceSoft && hardValue <= sourceHard &&
                (softValue < sourceSoft || hardValue < sourceHard);
            if (!isIncrease && !isDecrease) {
                skippedCycles.push(targetCycle);
                completedReasons[targetCycle] = 'スキップ（基準Cap方向不一致）';
                console.warn('[SchedulingUI] BOGYO CapSetスキップ（基準Cap方向不一致）:', targetCycle, {
                    sourceSoft,
                    targetSoft: softValue,
                    sourceHard,
                    targetHard: hardValue
                });
                continue;
            }
            const expectedReason = isIncrease
                ? 'Increase - OTR Capacity Adjustment'
                : 'Decrease - OTR capacity';

            const softCell = initialCells[cycleRowInfo.softIndex];
            const editButton = softCell && softCell.querySelector('button[aria-label^="Edit DS Soft Cap"]');
            if (!editButton) throw new Error(targetCycle + ' のDS Soft Cap編集ボタンが見つかりません');
            clickLikeUser(editButton);

            const editInputs = await waitFor(() => {
                const current = findBogyoCycleRow(targetCycle);
                if (!current) return null;
                const softInput = current.row.querySelector('input[aria-label="DS Soft Cap"]');
                const hardInput = current.row.querySelector('input[aria-label="DS Hard Cap"]');
                return softInput && hardInput ? { softInput, hardInput } : null;
            }, 10000);
            if (!editInputs) throw new Error(targetCycle + ' のSoft/Hard入力欄が表示されませんでした');

            const initialInputSoft = Number(String(editInputs.softInput.value || '').replace(/,/g, ''));
            const initialInputHard = Number(String(editInputs.hardInput.value || '').replace(/,/g, ''));
            if (initialInputSoft === softValue && initialInputHard === hardValue) {
                const current = findBogyoCycleRow(targetCycle);
                const cancelButton = current && current.row.querySelector('button[aria-label="Cancel changes"]');
                if (!cancelButton) throw new Error(targetCycle + ' は変更不要ですがキャンセルボタンが見つかりません');
                clickLikeUser(cancelButton);
                const editClosed = await waitFor(() => {
                    const latest = findBogyoCycleRow(targetCycle);
                    return latest && !latest.row.querySelector('input[aria-label="DS Soft Cap"]');
                }, 5000);
                if (!editClosed) throw new Error(targetCycle + ' の変更不要行を閉じられませんでした');
                completedCycles.push(targetCycle);
                completedReasons[targetCycle] = '変更なし';
                console.info('[SchedulingUI] BOGYO CapSet変更不要（編集値確認）:', targetCycle, { soft: softValue, hard: hardValue });
                continue;
            }

            setControlledInputValue(editInputs.softInput, softValue);
            const currentInputs = await waitFor(() => {
                const current = findBogyoCycleRow(targetCycle);
                if (!current) return null;
                const softInput = current.row.querySelector('input[aria-label="DS Soft Cap"]');
                const hardInput = current.row.querySelector('input[aria-label="DS Hard Cap"]');
                return softInput && hardInput ? { softInput, hardInput } : null;
            }, 3000);
            if (!currentInputs) throw new Error(targetCycle + ' の入力欄を再取得できませんでした');
            setControlledInputValue(currentInputs.hardInput, hardValue);

            const reasonButton = await waitFor(() => {
                const current = findBogyoCycleRow(targetCycle);
                if (!current) return null;
                return Array.from(current.row.querySelectorAll('button[aria-haspopup="listbox"]'))
                    .find(button => !button.disabled) || null;
            }, 10000);
            if (!reasonButton) {
                const current = findBogyoCycleRow(targetCycle);
                const rowText = normalizeText(current?.row.textContent);
                if (/opposite directions/i.test(rowText)) {
                    const cancelButton = current && current.row.querySelector('button[aria-label="Cancel changes"]');
                    if (!cancelButton) throw new Error(targetCycle + ' は方向不一致ですがキャンセルボタンが見つかりません');
                    clickLikeUser(cancelButton);
                    const editClosed = await waitFor(() => {
                        const latest = findBogyoCycleRow(targetCycle);
                        return latest && !latest.row.querySelector('input[aria-label="DS Soft Cap"]');
                    }, 5000);
                    if (!editClosed) throw new Error(targetCycle + ' の方向不一致行を閉じられませんでした');
                    skippedCycles.push(targetCycle);
                    completedReasons[targetCycle] = 'スキップ（Soft/Hard方向不一致）';
                    console.warn('[SchedulingUI] BOGYO CapSetスキップ（Soft/Hard方向不一致）:', targetCycle, {
                        soft: softValue,
                        hard: hardValue
                    });
                    continue;
                }
                const softInput = current && current.row.querySelector('input[aria-label="DS Soft Cap"]');
                const hardInput = current && current.row.querySelector('input[aria-label="DS Hard Cap"]');
                throw new Error(targetCycle + ' のReason選択欄が有効になりませんでした' +
                    '（入力値 Soft=' + (softInput ? softInput.value : '取得不可') +
                    ', Hard=' + (hardInput ? hardInput.value : '取得不可') + '）');
            }
            clickLikeUser(reasonButton);

            const reasonDropdownOpen = await waitFor(() => reasonButton.getAttribute('aria-expanded') === 'true', 5000);
            if (!reasonDropdownOpen) throw new Error(targetCycle + ' のReasonドロップダウンを開けませんでした');
            const reasonOption = await waitFor(() => findBogyoReasonChoice(reasonButton), 5000);
            if (!reasonOption) throw new Error(targetCycle + ' のReason先頭候補が見つかりませんでした');
            const selectedReason = normalizeBogyoReasonText(reasonOption.getAttribute('aria-label') || reasonOption.textContent);
            if (/\bOTHER\b/i.test(selectedReason)) {
                throw new Error(targetCycle + ' でOther Reasonが候補になったため停止しました');
            }
            if (selectedReason !== expectedReason) {
                throw new Error(targetCycle + ' のReasonが想定と一致しません（想定: ' + expectedReason + ' / 候補: ' + selectedReason + '）');
            }
            clickLikeUser(reasonOption);

            const reasonSelected = await waitFor(() => {
                const current = findBogyoCycleRow(targetCycle);
                if (!current) return false;
                return Array.from(current.row.querySelectorAll('button[aria-haspopup="listbox"]'))
                    .some(button => normalizeBogyoReasonText(button.textContent) === selectedReason);
            }, 5000);
            if (!reasonSelected) throw new Error(targetCycle + ' のReason「' + selectedReason + '」を選択できませんでした');
            const selectedReasonButton = Array.from(findBogyoCycleRow(targetCycle)?.row.querySelectorAll('button[aria-haspopup="listbox"]') || [])
                .find(button => normalizeText(button.textContent) !== 'Select Reason');
            const confirmedReason = normalizeBogyoReasonText(selectedReasonButton?.textContent);
            if (!confirmedReason || /\bOTHER\b/i.test(confirmedReason) || confirmedReason !== selectedReason) {
                throw new Error(targetCycle + ' のReason確認に失敗しました（選択値: ' + (confirmedReason || '取得不可') + '）');
            }

            const saveButton = await waitFor(() => {
                const current = findBogyoCycleRow(targetCycle);
                if (!current) return null;
                const button = current.row.querySelector('button[aria-label="Save changes"]');
                return button && !button.disabled ? button : null;
            }, 5000);
            if (!saveButton) throw new Error(targetCycle + ' の保存ボタンが有効になりませんでした');
            clickLikeUser(saveButton);

            const saved = await waitFor(() => {
                const current = findBogyoCycleRow(targetCycle);
                if (!current || current.row.querySelector('input[aria-label="DS Soft Cap"]')) return false;
                const cells = current.row.querySelectorAll('td');
                const savedSoft = Number(normalizeText(cells[current.softIndex]?.textContent).replace(/,/g, ''));
                const savedHard = Number(normalizeText(cells[current.hardIndex]?.textContent).replace(/,/g, ''));
                return savedSoft === softValue && savedHard === hardValue;
            }, 30000);
            if (!saved) throw new Error(targetCycle + ' の保存結果を確認できませんでした');

            completedCycles.push(targetCycle);
            completedReasons[targetCycle] = selectedReason;
            console.info('[SchedulingUI] BOGYO CapSet保存完了:', targetCycle, { soft: softValue, hard: hardValue, reason: selectedReason });
            await sleep(500);
        }

        setBogyoStatus(skippedCycles.length ? 'CapSet完了（一部スキップ）' : 'CapSet完了');
        await sleep(600);
        setBogyoStatus('');
        const reasonSummary = cyclesToProcess.map(cycle => cycle + ': ' + (completedReasons[cycle] || '未処理')).join('\n');
        alert('BOGYO CapSetが完了しました。\n' + reasonSummary);
        console.info('[SchedulingUI] BOGYO CapSet完了:', targetDate, targetNode, {
            completed: completedCycles,
            skipped: skippedCycles
        });
    } catch (error) {
        console.error('[SchedulingUI] BOGYO CapSet自動入力エラー', error);
        const completedMessage = completedCycles.length
            ? '\n完了済み: ' + completedCycles.join(', ')
            : '\n完了済み: なし';
        const skippedMessage = skippedCycles.length
            ? '\nスキップ済み: ' + skippedCycles.join(', ')
            : '';
        setBogyoStatus('');
        alert('BOGYO CapSetの自動入力に失敗しました。' + completedMessage + skippedMessage + '\n' + error.message);
    } finally {
        setBogyoStatus('');
        try { GM_deleteValue(requestStorageKey); } catch (error) { }
    }
}

function newFunction() {
    (function () {
        'use strict';

        // === スクリプトバージョン（ヘッダーの @version と同期） ===
        const SCRIPT_VERSION = (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version)
            ? GM_info.script.version
            : '23.1';

        // === 同一開始時刻あたりの必須上限（Yard capacity / 超過でハイライト） ===
        const YARD_CAPACITY_DEFAULT = 15;
        const YARD_CAPACITY_MIN = 1;
        const YARD_CAPACITY_MAX = 999;

        // === 状態管理 ===
        let currentSSDData = null;
        let currentTimeDataList = [];
        let currentBlockDataList = [];
        let currentBsAdjustDataList = [];
        let currentTotals = { accepted: 0, required: 0, proDPAccepted: 0, proDPRequired: 0 };
        let isCalculating = false;
        let debounceTimer = null;
        let observer = null;
        let cachedTable = null;
        let isFutureRequiredDownloading = false;
        // 取得を開始したボタン ('week' | 'fill' | null)。「取得中」表示を出す対象を決める
        let futureDownloadSource = null;
        // Fill取得の進捗ラベル（例: '3/14'）。空文字なら「取得中」を表示
        let fillProgressLabel = '';
        let lastCalculatedTime = '';
        // 再描画の抑止・遅延用
        let isRenderingUI = false;
        let lastRenderSignature = '';
        let sprFileDialogOpen = false;
        let sprFileProcessor = null;
        let deferredRenderCount = 0;

        // === プリコンパイル正規表現 ===
        const TIME_REGEX = /(\d+):(\d+)\s*(午前|午後|am|pm)/i;
        const TIME_STRICT_REGEX = /^\d{1,2}:\d{2}\s*(午前|午後|am|pm)$/i;
        const DIGIT_REGEX = /^\d+$/;
        const DECIMAL_REGEX = /^\d+(?:\.\d+)?$/;
        const DURATION_REGEX = /^(\d+(?:\.\d+)?)\s*hours?$/i;
        const JP_DATE_REGEX = /(\d+)-(\d+)月/;
        const EN_DATE_REGEX = /\b(\d{1,2})-([A-Za-z]{3,9})\b/i;
        const EN_MONTHS = Object.freeze({
            jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3,
            apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
            aug: 8, august: 8, sep: 9, sept: 9, september: 9,
            oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12
        });
        const REQUIRED_REGEX = /text:\s*required\(\)/;
        const SCHEDULED_REGEX = /text:\s*scheduled\(\)/;
        const CYCLE_TEXT_REGEX = /\b(CYCLE[\s_-]*[A-Z0-9_]+)\b/i;

        // === 定数 ===
        const SSD_DEFAULTS = {
            'SSD_1': 1, 'SSD_C1': 1, 'SSD_1_B': 1, 'SSD_2': 1,
            'SSD_3': 1, 'SSD_C3': 1, 'SSD_3_B': 1, 'SSD_4': 1
        };
        const SSD_ADJUSTMENT_DEFAULTS = {
            'SSD_1': 0, 'SSD_C1': 0, 'SSD_1_B': 0, 'SSD_2': 0,
            'SSD_3': 0, 'SSD_C3': 0, 'SSD_3_B': 0, 'SSD_4': 0
        };
        const SSD_SOFT_ADJUSTMENT_DEFAULTS = {
            'SSD_1': 0, 'SSD_C1': 0, 'SSD_1_B': 0, 'SSD_2': 0,
            'SSD_3': 0, 'SSD_C3': 0, 'SSD_3_B': 0, 'SSD_4': 0
        };
        const C1C3_OVERRIDE_DEFAULTS = { 'SSD_C1': 0, 'SSD_C3': 0, 'SSD_C1_1': 0, 'SSD_C1_1B': 0, 'SSD_C3_3B': 0, 'SSD_C3_4': 0, 'CVP_BUF_1': 0, 'CVP_BUF_1B': 0, 'CVP_BUF_3B': 0, 'CVP_BUF_4': 0 };
        const CVP_FIXED_OVERRIDE_KEYS = ['SSD_C1_1', 'SSD_C1_1B', 'SSD_C3_3B', 'SSD_C3_4'];
        const CVP_BUFFER_OVERRIDE_KEYS = ['CVP_BUF_1', 'CVP_BUF_1B', 'CVP_BUF_3B', 'CVP_BUF_4'];
        const CVP_CYCLE_KEYS = ['SSD_1', 'SSD_1_B', 'SSD_3_B', 'SSD_4'];
        const CVP_CYCLE_ENABLED_DEFAULTS = { 'SSD_1': true, 'SSD_1_B': true, 'SSD_3_B': true, 'SSD_4': true };

        // === SSD時間帯（分, min <= 開始時刻 < max）===
        // 設定パネル（⚙）から変更可能。max: null = 上限なし（Infinity）
        const SSD_TIME_RANGE_DEFAULTS = {
            'SSD_1': { min: 0, max: 360 },
            'SSD_C1': { min: 360, max: 360 }, // 現行仕様維持（手入力override用）
            'SSD_1_B': { min: 360, max: 540 },
            'SSD_2': { min: 540, max: 720 },
            'SSD_3': { min: 720, max: 960 },
            'SSD_C3': { min: 960, max: 960 }, // 現行仕様維持（手入力override用）
            'SSD_3_B': { min: 960, max: 1140 },
            'SSD_4': { min: 1140, max: null }  // null = Infinity
        };
        const SSD_TIME_RANGE_ORDER = ['SSD_1', 'SSD_C1', 'SSD_1_B', 'SSD_2', 'SSD_3', 'SSD_C3', 'SSD_3_B', 'SSD_4'];

        // 同じ境界時刻を共有するフィールド（連動用）
        const SSD_TIME_BOUNDARY_GROUPS = [
            ['SSD_1.min'],
            ['SSD_1.max', 'SSD_C1.min', 'SSD_C1.max', 'SSD_1_B.min'],
            ['SSD_1_B.max', 'SSD_2.min'],
            ['SSD_2.max', 'SSD_3.min'],
            ['SSD_3.max', 'SSD_C3.min', 'SSD_C3.max', 'SSD_3_B.min'],
            ['SSD_3_B.max', 'SSD_4.min']
        ];

        // 実際に判定で使う配列（applySSDTimeRanges() で構築）
        let SSD_TIME_RANGES = SSD_TIME_RANGE_ORDER.map(k => ({
            key: k,
            min: SSD_TIME_RANGE_DEFAULTS[k].min,
            max: SSD_TIME_RANGE_DEFAULTS[k].max === null ? Infinity : SSD_TIME_RANGE_DEFAULTS[k].max
        }));

        const SSD_LIST = ['SSD_1', 'SSD_1_B', 'SSD_2', 'SSD_3', 'SSD_3_B', 'SSD_4', 'SSD_C1', 'SSD_C3'];
        const SPR_LIST = ['SSD_1', 'SSD_1_B', 'SSD_2', 'SSD_3', 'SSD_3_B', 'SSD_4'];
        const SSDF_LIST = ['SSDF_1', 'SSDF_2', 'SSDF_3', 'SSDF_4', 'SSDF_5', 'SSDF_6', 'SSDF_7', 'SSDF_8'];
        const SSDF_DEFAULTS = {
            'SSDF_1': 50, 'SSDF_2': 30.8, 'SSDF_3': 26.9, 'SSDF_4': 33.9,
            'SSDF_5': 32, 'SSDF_6': 26, 'SSDF_7': 1, 'SSDF_8': 1
        };
        const SSDF_ADJUSTMENT_DEFAULTS = {};
        SSDF_LIST.forEach(k => {
            SSDF_ADJUSTMENT_DEFAULTS[k] = 0;
        });
        const SSDF_LENGTH_SPR_DEFAULTS = {
            'SSDF_1': { '5': 59.1, '4.5': 55.7, '4': 48.8, '3.5': 39.5, '3': 27.3, '2.5': 12, '2': 14.1 },
            'SSDF_2': { '5': 38.5, '4.5': 53.6, '4': 49.8, '3.5': 46, '3': 26.9, '2.5': 19.5, '2': 12, '1.5': 16 },
            'SSDF_3': { '4.5': 32.1, '4': 39.5, '3.5': 21.2, '3': 24.8, '2.5': 20, '2': 17 },
            'SSDF_4': { '5': 57.8, '4.5': 43, '4': 42.9, '3.5': 32.7, '3': 26.2, '2.5': 18.2, '2': 14 },
            'SSDF_5': { '5': 54.7, '4.5': 52.4, '4': 41.1, '3.5': 30.2, '3': 25.8, '2.5': 15.1, '2': 11.8 },
            'SSDF_6': { '4.5': 38.2, '4': 42.4, '3.5': 31.5, '3': 23, '2.5': 17.6, '2': 9.4 },
            'SSDF_7': {},
            'SSDF_8': {}
        };
        // 8 Sector は deliveryWindowEnd を start inclusive / end exclusive で分類する。
        const SSDF_TIME_RANGES = [
            { key: 'SSDF_1', min: 0, max: 420 },
            { key: 'SSDF_2', min: 420, max: 600 },
            { key: 'SSDF_3', min: 600, max: 780 },
            { key: 'SSDF_4', min: 780, max: 960 },
            { key: 'SSDF_5', min: 960, max: 1140 },
            { key: 'SSDF_6', min: 1140, max: 1260 },
            { key: 'SSDF_7', min: 1260, max: 1320 },
            { key: 'SSDF_8', min: 1320, max: 1440 }
        ];

        const getCycleMode = () => getStorage('dsp-cycle-mode', '6') === '8' ? '8' : '6';
        const saveCycleMode = (mode) => setStorage('dsp-cycle-mode', mode === '8' ? '8' : '6');
        const isEightSectorMode = () => getCycleMode() === '8';
        const getActiveCycleKeys = () => isEightSectorMode() ? SSDF_LIST : SSD_LIST;
        const getActivePrimaryCycleKeys = () => isEightSectorMode() ? SSDF_LIST : SPR_LIST;
        const getModeStorageKey = (sixKey, eightKey) => isEightSectorMode() ? eightKey : sixKey;

        // === SSD表示名（内部キーは固定、表示・Excel出力名のみ変更可）===
        const SSD_LABEL_DEFAULTS = {};
        SSD_TIME_RANGE_ORDER.forEach(k => { SSD_LABEL_DEFAULTS[k] = k; });

        // === 未来1週間必須ダウンロード設定 ===
        // 横 = 日付 / 縦 = SSD
        // 1_B / 3_B も含めて出力
        const FUTURE_REQUIRED_EXPORT_KEYS = ['SSD_1', 'SSD_1_B', 'SSD_2', 'SSD_3', 'SSD_3_B', 'SSD_4'];
        const FUTURE_REQUIRED_DAYS = 7;
        const FUTURE_REQUIRED_START_OFFSET = 0; // 0 = 選択中の日付を含む1週間

        // === Daily SPR設定テンプレート（Amazon Drive） ===
        const SPR_TEMPLATE_NAME = 'Daily SPR設定.xlsx';
        const SPR_TEMPLATE_URL = 'https://drive.corp.amazon.com/view/yuyna@/Daily%20SPR%E8%A8%AD%E5%AE%9A.xlsx?download=true';
        const SPR_TEMPLATE_8_NAME = 'Daily SPR設定_8Sector.xlsx';
        const SPR_TEMPLATE_8_URL = 'https://drive.corp.amazon.com/documents/yuyna@/Daily%20SPR%E8%A8%AD%E5%AE%9A_8Sector.xlsx';

        // === Cap Set Fileテンプレート ===
        const BOGYO_CAP_SET_URL = 'https://bogyov2.harmony.a2z.com/ssd-updates';
        const CAP_SET_TEMPLATE_URL = 'https://amazon.awsapps.com/workdocs-amazon/index.html#/document/c26cf02264749b290c47c8f444d377c428eb7d762d5bb220483d70dd03cab162';
        const CAP_SET_REASON_OPTIONS = Object.freeze([
            'Increase - OTR Capacity Adjustment',
            'Increase - UTR Capacity Adjustment',
            'Increase - Volume acquisition',
            'Increase - CVP attainment',
            'Increase - Over Route recovery',
            'Increase - Core injection',
            'Increase - SSD-G',
            'Decrease - OTR capacity',
            'Decrease - UTR capacity',
            'Decrease - Break prevention',
            'Decrease - Core injection',
            'Decrease - SSD-G',
            'Increase - Other理由を明記してください',
            'Decrease - Other 理由を明記してください',
            'COSI Weekly Setting'
        ]);
        const CAP_SET_CYCLE_OPTIONS = Object.freeze([
            'SSD_1', 'SSD_1_B', 'SSD_2', 'SSD_3', 'SSD_3_B', 'SSD_4',
            'SSD_5', 'SSD_6', 'SSD_7', 'SSD_8', 'SSD_C1', 'SSD_C3',
            'SSDF_1', 'SSDF_2', 'SSDF_3', 'SSDF_4', 'SSDF_5', 'SSDF_6', 'SSDF_7', 'SSDF_8'
        ]);
        const CAP_SET_NOTES = Object.freeze([
            '※調整したいStation、Cycle、Soft Caps、Hard Capsの値を入力してください',
            '※半角文字で入力してください',
            '※Capsの数値にカンマ等を入れないでください',
            '※reasonに該当がない場合は直接理由を記載してください。',
            '※SSD_5~8は現在8CycleNode限定です。',
            '※Tier2 NodeはSSD1/2/3を使用してください',
            '※VFK1/VIT1はSSD1~4'
        ]);

        // === Fillサマリー設定 ===
        const FILL_DAYS_DEFAULT = 7;
        const FILL_DAYS_MIN = 1;
        const FILL_DAYS_MAX = 31;


        // === ユーティリティ ===
        const STANDARD_ROW_SERVICE_TYPES = new Set([
            'Standard Parcel',
            'Passenger Car Small',
            'DSP Initiated Work (Standard Vehicle)'
        ]);
        const canonicalizeServiceTypeName = (value) => {
            const raw = String(value || '').trim();
            const spaced = raw.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
            return spaced.toLowerCase() === 'amflex kei car sml' ? 'AmFlex Kei Car Sml' : raw;
        };
        const isServiceTypeName = (name) => {
            const normalized = canonicalizeServiceTypeName(name);
            return normalized.includes('AmFlex') || STANDARD_ROW_SERVICE_TYPES.has(normalized);
        };

        const getStationCodeFromSelectorTitle = () => {
            const title = document.querySelector('.selectorTitle')?.textContent?.trim() || '';
            const match = /\(([A-Z0-9]{3,8})\)/i.exec(title);
            return match ? match[1].toUpperCase() : '';
        };

        const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

        const parseTime = (timeStr) => {
            const match = TIME_REGEX.exec(timeStr);
            if (!match) return 0;
            let hour = +match[1];
            const minute = +match[2];
            const period = match[3].toLowerCase();
            if ((period === '午後' || period === 'pm') && hour !== 12) hour += 12;
            if ((period === '午前' || period === 'am') && hour === 12) hour = 0;
            return hour * 60 + minute;
        };

        // "2 hours 30 minutes" / "3 hours" / "45 minutes" → 時間（小数）
        const parseDurationToHours = (text) => {
            if (!text) return '';
            const t = String(text).trim();
            const h = /(\d+(?:\.\d+)?)\s*(?:hours?|時間)/i.exec(t);
            const m = /(\d+)\s*(?:minutes?|mins?|分)/i.exec(t);
            if (!h && !m) return '';
            const hours = (h ? parseFloat(h[1]) : 0) + (m ? Number(m[1]) / 60 : 0);
            if (!hours) return '';
            return Math.round(hours * 100) / 100;
        };

        const getSSDGroup = (timeMinutes) => {
            for (let i = 0; i < SSD_TIME_RANGES.length; i++) {
                const r = SSD_TIME_RANGES[i];
                if (timeMinutes >= r.min && timeMinutes < r.max) return r.key;
            }
            return null;
        };

        const getPageKo = () => {
            try {
                if (typeof unsafeWindow !== 'undefined' && unsafeWindow && unsafeWindow.ko) return unsafeWindow.ko;
            } catch (e) { }
            try {
                if (window && window.ko) return window.ko;
            } catch (e) { }
            return null;
        };

        const unwrapKoValue = (value) => {
            let current = value;
            const koApi = getPageKo();
            for (let i = 0; i < 4 && typeof current === 'function'; i++) {
                try {
                    current = koApi && typeof koApi.unwrap === 'function' ? koApi.unwrap(current) : current();
                } catch (e) { return null; }
            }
            return current;
        };

        const getValidDateMinutes = (value) => {
            if (!value || typeof value.getTime !== 'function') return null;
            try {
                const time = value.getTime();
                return Number.isFinite(time) ? value.getHours() * 60 + value.getMinutes() : null;
            } catch (e) { return null; }
        };

        const normalizeHourMinute = (hour, minute) => {
            const h = Number(hour);
            const m = Number(minute);
            if (!Number.isFinite(h) || !Number.isFinite(m) || m < 0 || m >= 60) return null;
            if (h === 24 && m === 0) return 0;
            if (h < 0 || h >= 24) return null;
            return Math.floor(h) * 60 + Math.floor(m);
        };

        const parseDeliveryWindowEndMinutes = (raw) => {
            const value = unwrapKoValue(raw);
            if (value === null || value === undefined || value === '') return null;

            const directDateMinutes = getValidDateMinutes(value);
            if (directDateMinutes !== null) return directDateMinutes;

            if (typeof value === 'number') {
                if (!Number.isFinite(value) || value < 0) return null;
                if (value <= 1440) return Math.floor(value) % 1440;
                // 1日以内の整数は秒単位、Unix timeは桁数で秒/ミリ秒を区別する。
                if (Number.isInteger(value) && value <= 86400) return Math.floor(value / 60) % 1440;
                if (value >= 1e9 && value < 1e11) return getValidDateMinutes(new Date(value * 1000));
                if (value >= 1e11 && value < 1e14) return getValidDateMinutes(new Date(value));
                return null;
            }

            if (typeof value === 'object') {
                if (typeof value.toDate === 'function') {
                    try {
                        const dateMinutes = getValidDateMinutes(value.toDate());
                        if (dateMinutes !== null) return dateMinutes;
                    } catch (e) { }
                }
                let hour = value.hour !== undefined ? value.hour : value.hours;
                let minute = value.minute !== undefined ? value.minute : value.minutes;
                try { if (typeof hour === 'function') hour = hour.call(value); } catch (e) { hour = null; }
                try { if (typeof minute === 'function') minute = minute.call(value); } catch (e) { minute = null; }
                const objectMinutes = normalizeHourMinute(unwrapKoValue(hour), unwrapKoValue(minute));
                if (objectMinutes !== null) return objectMinutes;
            }

            const text = String(value).trim();
            if (/^\d+(?:\.\d+)?$/.test(text)) return parseDeliveryWindowEndMinutes(Number(text));
            // 日付付き文字列はタイムゾーンを含めてDateに解釈する。
            if (/\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{4}-\d{2}-\d{2}T/i.test(text)) {
                const dateMinutes = getValidDateMinutes(new Date(text));
                if (dateMinutes !== null) return dateMinutes;
            }

            const match = /(午前|午後|am|pm)?\s*(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*(午前|午後|am|pm)?/i.exec(text);
            if (match) {
                let hour = Number(match[2]);
                const minute = Number(match[3]);
                const period = String(match[1] || match[4] || '').toLowerCase();
                if ((period === '午後' || period === 'pm') && hour !== 12) hour += 12;
                if ((period === '午前' || period === 'am') && hour === 12) hour = 0;
                const textMinutes = normalizeHourMinute(hour, minute);
                if (textMinutes !== null) return textMinutes;
            }

            return getValidDateMinutes(new Date(text));
        };

        const getDeliveryWindowEndMinutes = (row) => {
            const koApi = getPageKo();
            if (!koApi || !row) return null;

            const models = [];
            const seenModels = new Set();
            const addModel = value => {
                const model = unwrapKoValue(value);
                if (model === null || model === undefined || seenModels.has(model)) return;
                seenModels.add(model);
                models.push(model);
            };
            const getContext = node => {
                if (typeof koApi.contextFor !== 'function') return null;
                try { return koApi.contextFor(node); } catch (e) { return null; }
            };
            const addDataFor = node => {
                if (typeof koApi.dataFor !== 'function') return;
                try { addModel(koApi.dataFor(node)); } catch (e) { }
            };

            // provider行自身のdirect modelを最優先し、そのcontextの祖先model、祖先DOMのmodelの順に確認する。
            const rowContext = getContext(row);
            if (rowContext) addModel(rowContext.$data);
            addDataFor(row);
            if (rowContext) (rowContext.$parents || []).forEach(addModel);

            for (let node = row.parentElement; node && node.nodeType === 1; node = node.parentElement) {
                const context = getContext(node);
                if (context) addModel(context.$data);
                addDataFor(node);
                if (context) (context.$parents || []).forEach(addModel);
                if (node.tagName === 'TABLE') break;
            }

            for (let i = 0; i < models.length; i++) {
                const model = models[i];
                try {
                    if (!('deliveryWindowEnd' in Object(model))) continue;
                    const minutes = parseDeliveryWindowEndMinutes(model.deliveryWindowEnd);
                    if (minutes !== null) return minutes;
                } catch (e) { }
            }
            return null;
        };

        const calculateDeliveryWindowEndMinutes = (startMinutes, blockLengthHours) => {
            if (startMinutes === null || startMinutes === undefined || startMinutes === '') return null;
            if (blockLengthHours === null || blockLengthHours === undefined || blockLengthHours === '') return null;
            const start = Number(startMinutes);
            const length = Number(blockLengthHours);
            if (!Number.isFinite(start) || start < 0 || start >= 1440 || !Number.isFinite(length) || length <= 0) return null;
            return (Math.floor(start) + Math.round(length * 60)) % 1440;
        };

        const getSSDFGroup = (deliveryWindowEndMinutes) => {
            if (deliveryWindowEndMinutes === null || deliveryWindowEndMinutes === undefined || deliveryWindowEndMinutes === '') return null;
            const minutes = Number(deliveryWindowEndMinutes);
            if (!Number.isFinite(minutes)) return null;
            for (let i = 0; i < SSDF_TIME_RANGES.length; i++) {
                const r = SSDF_TIME_RANGES[i];
                if (minutes >= r.min && minutes < r.max) return r.key;
            }
            return null;
        };

        const getShortServiceType = (name) => {
            if (!name) return '-';
            const canonical = canonicalizeServiceTypeName(name);
            if (canonical === 'AmFlex Kei Car Sml') return canonical;
            const parts = canonical.split('_');
            return parts.length >= 2 ? parts.slice(1).join('_') : canonical;
        };

        // AmFlex Kei Van / AmFlex Kei Car Sml の必須・受諾を集計
        // ProDP は timeDataList 生成時点で除外済み
        const calcVanCarCounts = (list) => {
            let vanReq = 0, vanAcc = 0, carReq = 0, carAcc = 0;
            (list || []).forEach(function (td) {
                if (td.isDSP) return;
                const n = String(td.serviceType || '').replace(/_/g, ' ');
                if (/Car\s*Sml/i.test(n)) {
                    carReq += td.required || 0;
                    carAcc += td.accepted || 0;
                } else if (/\bVan\b/i.test(n)) {
                    vanReq += td.required || 0;
                    vanAcc += td.accepted || 0;
                }
            });
            return { vanReq, vanAcc, carReq, carAcc };
        };

        const getBaseAccepted = (sk, d, overrides) => (sk === 'SSD_C1' || sk === 'SSD_C3') ? (overrides[sk] || 0) : d.accepted;

        const applyPct = (baseSoft, pct) => Math.round(baseSoft * (1 + pct / 100));

        const applyPctForSSD = (sk, baseSoft, pct) => {
            if (sk === 'SSD_C1' || sk === 'SSD_C3') return Math.round(baseSoft);
            return applyPct(baseSoft, pct);
        };

        // overrides['SSD_C1'] = 1B入力値 (= SSD_1_B に割り当てる枠数)
        // SSD_1_B の Soft は override値そのもの、SSD_C1 の Soft は (受諾×SPR) - override値
        const applySubtract = (sk, soft, overrides, subtract) => {
            if (!subtract) return soft;
            if (sk === 'SSD_1_B') return Math.max(0, soft - (overrides['SSD_C1'] || 0));
            if (sk === 'SSD_3_B') return Math.max(0, soft - (overrides['SSD_C3'] || 0));
            return soft;
        };

        const applySoftAdjustment = (soft, adjust) => Math.max(0, soft + (adjust || 0));

        const getCycleMultiplier = (sk, multipliers) => (sk === 'SSD_C1' || sk === 'SSD_C3') ? 1 : (multipliers[sk] || 1);

        // 入力値固定モードで、入力値が「受諾 × SPR」を超えないようにする上限
        const getFixedInputMax = (dataKey, ssdData, multipliers) => {
            const accepted = ssdData && ssdData[dataKey] ? ssdData[dataKey].accepted : 0;
            const spr = multipliers ? (multipliers[dataKey] || 1) : 1;
            const bogyoAcceptedSoft = getBogyoAcceptedSoftForCycle(dataKey, spr);
            return Math.max(0, bogyoAcceptedSoft === null ? Math.round(accepted * spr) : bogyoAcceptedSoft);
        };

        const capFixedInput = (dataKey, value, ssdData, multipliers) => {
            const max = getFixedInputMax(dataKey, ssdData, multipliers);
            const v = Math.max(0, Number(value) || 0);
            return Math.min(v, max);
        };

        const calculateCycleSoft = (sk, baseValue, buffer, multiplier, pct, overrides, subtract, softAdjust, ssdData, allMultipliers) => {
            const cvpFixedMode = CVP_FIXED_OVERRIDE_KEYS.every(k => overrides && overrides[k] !== undefined);
            const cvpCycleEnabled = overrides && overrides.__cvpCycleEnabled
                ? overrides.__cvpCycleEnabled
                : CVP_CYCLE_ENABLED_DEFAULTS;
            const bogyoAcceptedSoft = getBogyoAcceptedSoftForCycle(sk, multiplier);
            const normalBaseSoft = (bogyoAcceptedSoft === null ? baseValue * multiplier : bogyoAcceptedSoft) + buffer * multiplier;
            if (!cvpFixedMode && (sk === 'SSD_C1' || sk === 'SSD_C3')) return 0;
            if (subtract && cvpFixedMode && CVP_CYCLE_KEYS.includes(sk) && cvpCycleEnabled[sk] === false) {
                const baseSoft = normalBaseSoft;
                return applySoftAdjustment(applyPctForSSD(sk, baseSoft, pct), softAdjust);
            }
            if (subtract && cvpFixedMode) {
                const fixedMode = get1B3BFixedMode();
                if (sk === 'SSD_1') {
                    if (fixedMode) {
                        // 入力値固定：SSD_C1_1の値をベースにする（上限は SSD_1 の受諾×SPR）
                        const baseRaw = overrides['SSD_C1_1'] !== undefined ? overrides['SSD_C1_1'] : baseValue;
                        const base = capFixedInput('SSD_1', baseRaw, ssdData, allMultipliers);
                        const maxSoft = getFixedInputMax('SSD_1', ssdData, allMultipliers);
                        const baseSoft = base + buffer * multiplier;
                        const soft = applySoftAdjustment(applyPct(baseSoft, pct), softAdjust);
                        return Math.min(maxSoft, soft);
                    } else {
                        // 減算モード：通常計算 - SSD_C1_1入力値
                        const baseSoft = normalBaseSoft;
                        const soft = applySoftAdjustment(applyPct(baseSoft, pct), softAdjust);
                        return Math.max(0, soft - (overrides['SSD_C1_1'] || 0));
                    }
                }
                if (sk === 'SSD_1_B') {
                    if (fixedMode) {
                        // 入力値固定：SSD_C1_1Bの値をベースにする
                        const baseRaw = overrides['SSD_C1_1B'] !== undefined ? overrides['SSD_C1_1B'] : baseValue;
                        const base = capFixedInput('SSD_1_B', baseRaw, ssdData, allMultipliers);
                        const maxSoft = getFixedInputMax('SSD_1_B', ssdData, allMultipliers);
                        const baseSoft = base + buffer * multiplier;
                        const soft = applySoftAdjustment(applyPct(baseSoft, pct), softAdjust);
                        return Math.min(maxSoft, soft);
                    } else {
                        // 減算モード：通常計算 - SSD_C1_1B入力値
                        const baseSoft = normalBaseSoft;
                        const soft = applySoftAdjustment(applyPct(baseSoft, pct), softAdjust);
                        return Math.max(0, soft - (overrides['SSD_C1_1B'] || 0));
                    }
                }
                if (sk === 'SSD_3_B') {
                    if (fixedMode) {
                        // 入力値固定：SSD_C3_3Bの値をベースにする
                        const baseRaw = overrides['SSD_C3_3B'] !== undefined ? overrides['SSD_C3_3B'] : baseValue;
                        const base = capFixedInput('SSD_3_B', baseRaw, ssdData, allMultipliers);
                        const maxSoft = getFixedInputMax('SSD_3_B', ssdData, allMultipliers);
                        const baseSoft = base + buffer * multiplier;
                        const soft = applySoftAdjustment(applyPct(baseSoft, pct), softAdjust);
                        return Math.min(maxSoft, soft);
                    } else {
                        // 減算モード：通常計算 - SSD_C3_3B入力値
                        const baseSoft = normalBaseSoft;
                        const soft = applySoftAdjustment(applyPct(baseSoft, pct), softAdjust);
                        return Math.max(0, soft - (overrides['SSD_C3_3B'] || 0));
                    }
                }
                if (sk === 'SSD_4') {
                    if (fixedMode) {
                        // 入力値固定：SSD_C3_4の値をベースにする
                        const baseRaw = overrides['SSD_C3_4'] !== undefined ? overrides['SSD_C3_4'] : baseValue;
                        const base = capFixedInput('SSD_4', baseRaw, ssdData, allMultipliers);
                        const maxSoft = getFixedInputMax('SSD_4', ssdData, allMultipliers);
                        const baseSoft = base + buffer * multiplier;
                        const soft = applySoftAdjustment(applyPct(baseSoft, pct), softAdjust);
                        return Math.min(maxSoft, soft);
                    } else {
                        // 減算モード：通常計算 - SSD_C3_4入力値
                        const baseSoft = normalBaseSoft;
                        const soft = applySoftAdjustment(applyPct(baseSoft, pct), softAdjust);
                        return Math.max(0, soft - (overrides['SSD_C3_4'] || 0));
                    }
                }
                if (sk === 'SSD_C1') {
                    if (fixedMode) {
                        // (SSD_1の受諾×SPR_1 - SSD_1入力値) + (SSD_1_Bの受諾×SPR_1B - SSD_1B入力値) - CVP_Buffer×SPR
                        const acc1 = ssdData && ssdData['SSD_1'] ? ssdData['SSD_1'].accepted : 0;
                        const spr1 = allMultipliers ? (allMultipliers['SSD_1'] || 1) : 1;
                        const acc1B = ssdData && ssdData['SSD_1_B'] ? ssdData['SSD_1_B'].accepted : 0;
                        const spr1B = allMultipliers ? (allMultipliers['SSD_1_B'] || 1) : 1;
                        const ov = overrides || {};
                        const cycle1On = cvpCycleEnabled['SSD_1'] !== false;
                        const cycle1BOn = cvpCycleEnabled['SSD_1_B'] !== false;
                        const bogyoSoft1 = getBogyoAcceptedSoftForCycle('SSD_1', spr1);
                        const bogyoSoft1B = getBogyoAcceptedSoftForCycle('SSD_1_B', spr1B);
                        const acceptedSoft1 = bogyoSoft1 === null ? Math.round(acc1 * spr1) : bogyoSoft1;
                        const acceptedSoft1B = bogyoSoft1B === null ? Math.round(acc1B * spr1B) : bogyoSoft1B;
                        const part1 = cycle1On ? Math.max(0, acceptedSoft1 - (ov['SSD_C1_1'] || 0)) : 0;
                        const part2 = cycle1BOn ? Math.max(0, acceptedSoft1B - (ov['SSD_C1_1B'] || 0)) : 0;
                        const bufSub = (cycle1On ? Math.round((ov['CVP_BUF_1'] || 0) * spr1) : 0) +
                            (cycle1BOn ? Math.round((ov['CVP_BUF_1B'] || 0) * spr1B) : 0);
                        return Math.max(0, part1 + part2 + bufSub);
                    } else {
                        // 減算モード：入力値合算をそのまま表示
                        return overrides['SSD_C1'] || 0;
                    }
                }
                if (sk === 'SSD_C3') {
                    if (fixedMode) {
                        // (SSD_3_Bの受諾×SPR_3B - SSD_3B入力値) + (SSD_4の受諾×SPR_4 - SSD_4入力値) - CVP_Buffer×SPR
                        const acc3B = ssdData && ssdData['SSD_3_B'] ? ssdData['SSD_3_B'].accepted : 0;
                        const spr3B = allMultipliers ? (allMultipliers['SSD_3_B'] || 1) : 1;
                        const acc4 = ssdData && ssdData['SSD_4'] ? ssdData['SSD_4'].accepted : 0;
                        const spr4 = allMultipliers ? (allMultipliers['SSD_4'] || 1) : 1;
                        const ov = overrides || {};
                        const cycle3BOn = cvpCycleEnabled['SSD_3_B'] !== false;
                        const cycle4On = cvpCycleEnabled['SSD_4'] !== false;
                        const bogyoSoft3B = getBogyoAcceptedSoftForCycle('SSD_3_B', spr3B);
                        const bogyoSoft4 = getBogyoAcceptedSoftForCycle('SSD_4', spr4);
                        const acceptedSoft3B = bogyoSoft3B === null ? Math.round(acc3B * spr3B) : bogyoSoft3B;
                        const acceptedSoft4 = bogyoSoft4 === null ? Math.round(acc4 * spr4) : bogyoSoft4;
                        const part1 = cycle3BOn ? Math.max(0, acceptedSoft3B - (ov['SSD_C3_3B'] || 0)) : 0;
                        const part2 = cycle4On ? Math.max(0, acceptedSoft4 - (ov['SSD_C3_4'] || 0)) : 0;
                        const bufSub = (cycle3BOn ? Math.round((ov['CVP_BUF_3B'] || 0) * spr3B) : 0) +
                            (cycle4On ? Math.round((ov['CVP_BUF_4'] || 0) * spr4) : 0);
                        return Math.max(0, part1 + part2 + bufSub);
                    } else {
                        // 減算モード：入力値合算をそのまま表示
                        return overrides['SSD_C3'] || 0;
                    }
                }
            }
            const baseSoft = normalBaseSoft;
            return applySoftAdjustment(applyPctForSSD(sk, baseSoft, pct), softAdjust);
        };

        // === ストレージ ===
        const getStorage = (key, defaultVal) => {
            try {
                const stored = localStorage.getItem(key);
                if (stored === null) return defaultVal;
                if (typeof defaultVal === 'boolean') return stored === 'true';
                if (typeof defaultVal === 'object') return { ...defaultVal, ...JSON.parse(stored) };
                return stored;
            } catch (e) {
                return defaultVal;
            }
        };

        const setStorage = (key, val) => localStorage.setItem(key, typeof val === 'object' ? JSON.stringify(val) : String(val));

        const BOGYO_SPR_CACHE_KEY = 'dsp-bogyo-spr-cache';
        const getBogyoSprApplyEnabled = () => getStorage('dsp-bogyo-spr-apply-enabled', true);
        const saveBogyoSprApplyEnabled = (value) => setStorage('dsp-bogyo-spr-apply-enabled', !!value);
        const getBogyoSprCache = () => getStorage(BOGYO_SPR_CACHE_KEY, {});
        const getBogyoSprValues = (date, node) => {
            if (!date || !node) return {};
            const cache = getBogyoSprCache();
            const entry = cache[date + '|' + String(node).toUpperCase()];
            return entry && entry.values && typeof entry.values === 'object' ? entry.values : {};
        };
        const saveBogyoSprValues = (date, node, values) => {
            const cache = getBogyoSprCache();
            cache[date + '|' + String(node).toUpperCase()] = { values, savedAt: Date.now() };
            setStorage(BOGYO_SPR_CACHE_KEY, cache);
        };
        const formatBogyoSprValue = (value) => Number.isFinite(Number(value)) ? Number(value).toFixed(2) : '';
        const getBogyoSprServiceKey = (serviceType) => {
            const normalized = String(serviceType || '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
            if (normalized === 'AMFLEX KEI VAN') return 'van';
            if (normalized === 'AMFLEX KEI CAR' || normalized === 'AMFLEX KEI CAR SML') return 'car';
            if (normalized === 'STANDARD PARCEL') return 'dsp';
            return '';
        };
        const getCurrentBogyoSprValues = () => getBogyoSprValues(
            formatYMD(resolveBaseDateFromSelectedTab(getSelectedDateText())),
            getStationCodeFromSelectorTitle()
        );
        // BOGYO SPRがあるService Typeだけ置換し、欠損・対象外Service Typeは従来SPRを使う。
        const getBogyoAcceptedSoftForCycle = (cycle, fallbackSpr) => {
            if (!getBogyoSprApplyEnabled()) return null;
            const cycleSpr = getCurrentBogyoSprValues()[cycle];
            if (!cycleSpr || typeof cycleSpr !== 'object') return null;
            const rows = (currentTimeDataList || []).filter(td => td.ssdGroup === cycle);
            if (!rows.length) return null;

            let usedBogyoSpr = false;
            let total = 0;
            rows.forEach(td => {
                const serviceKey = getBogyoSprServiceKey(td.serviceType);
                const bogyoSpr = serviceKey ? Number(cycleSpr[serviceKey]) : NaN;
                const spr = Number.isFinite(bogyoSpr) ? bogyoSpr : fallbackSpr;
                if (Number.isFinite(bogyoSpr)) usedBogyoSpr = true;
                total += (Number(td.accepted) || 0) * spr;
            });
            return usedBogyoSpr ? Math.round(total) : null;
        };

        const getSSDMultipliers = () => getStorage(
            getModeStorageKey('dsp-ssd-multipliers', 'dsp-ssdf-multipliers'),
            isEightSectorMode() ? SSDF_DEFAULTS : SSD_DEFAULTS
        );
        const saveSSDMultipliers = (m) => setStorage(getModeStorageKey('dsp-ssd-multipliers', 'dsp-ssdf-multipliers'), m);
        const getSSDAdjustments = () => getStorage(
            getModeStorageKey('dsp-ssd-adjustments', 'dsp-ssdf-adjustments'),
            isEightSectorMode() ? SSDF_ADJUSTMENT_DEFAULTS : SSD_ADJUSTMENT_DEFAULTS
        );
        const saveSSDAdjustments = (a) => setStorage(getModeStorageKey('dsp-ssd-adjustments', 'dsp-ssdf-adjustments'), a);
        const getSSDSoftAdjustments = () => getStorage(
            getModeStorageKey('dsp-ssd-soft-adjustments', 'dsp-ssdf-soft-adjustments'),
            isEightSectorMode() ? SSDF_ADJUSTMENT_DEFAULTS : SSD_SOFT_ADJUSTMENT_DEFAULTS
        );
        const saveSSDSoftAdjustments = (a) => setStorage(getModeStorageKey('dsp-ssd-soft-adjustments', 'dsp-ssdf-soft-adjustments'), a);
        const getSoftPct = () => Number(getStorage('dsp-soft-pct', '0'));
        const saveSoftPct = (v) => setStorage('dsp-soft-pct', String(v));
        const getHardPct = () => Number(getStorage('dsp-hard-pct', '10'));
        const saveHardPct = (v) => setStorage('dsp-hard-pct', String(v));
        const getC1C3Overrides = () => getStorage('dsp-c1c3-overrides', C1C3_OVERRIDE_DEFAULTS);
        const saveC1C3Overrides = (v) => setStorage('dsp-c1c3-overrides', v);
        const getCvpApplyEnabled = () => getStorage('dsp-cvp-apply-enabled', true);
        const saveCvpApplyEnabled = (v) => setStorage('dsp-cvp-apply-enabled', !!v);
        const getCvpCycleEnabled = () => {
            const stored = getStorage('dsp-cvp-cycle-enabled', CVP_CYCLE_ENABLED_DEFAULTS);
            const out = {};
            CVP_CYCLE_KEYS.forEach(key => { out[key] = stored[key] !== false; });
            return out;
        };
        const saveCvpCycleEnabled = (v) => setStorage('dsp-cvp-cycle-enabled', v);
        const getEffectiveC1C3Overrides = () => {
            if (isEightSectorMode()) return {};
            const overrides = getC1C3Overrides();
            if (getCvpApplyEnabled()) return { ...overrides, __cvpCycleEnabled: getCvpCycleEnabled() };
            const effective = { ...overrides, 'SSD_C1': 0, 'SSD_C3': 0 };
            CVP_FIXED_OVERRIDE_KEYS.concat(CVP_BUFFER_OVERRIDE_KEYS).forEach(k => { delete effective[k]; });
            return effective;
        };
        const buildBogyoCycleCaps = () => {
            if (!currentSSDData) return {};
            const multipliers = getSSDMultipliers();
            const adjustments = getSSDAdjustments();
            const softAdjustments = getSSDSoftAdjustments();
            const overrides = getEffectiveC1C3Overrides();
            const pct = getSoftPct();
            const hardPct = getHardPct();
            const caps = {};
            getActivePrimaryCycleKeys().forEach(sk => {
                const data = currentSSDData[sk];
                if (!data) return;
                const multiplier = getCycleMultiplier(sk, multipliers);
                const baseAccepted = getBaseAccepted(sk, data, overrides);
                const soft = calculateCycleSoft(
                    sk,
                    baseAccepted,
                    adjustments[sk] || 0,
                    multiplier,
                    pct,
                    overrides,
                    true,
                    softAdjustments[sk] || 0,
                    currentSSDData,
                    multipliers
                );
                caps[sk] = {
                    soft: Math.round(soft),
                    hard: Math.round(soft * (1 + hardPct / 100))
                };
            });
            return caps;
        };
        const get1B3BFixedMode = () => true;
        // SPR算出パネルの開閉状態（再描画をまたいで保持）
        const getSprCalcPanelOpen = () => getStorage('dsp-spr-calc-open', false);
        const saveSprCalcPanelOpen = (v) => setStorage('dsp-spr-calc-open', !!v);
        // Fillダウンロードの取得日数（前回入力値を保持）
        const getFillDays = () => {
            const n = parseInt(getStorage('dsp-fill-days', String(FILL_DAYS_DEFAULT)), 10);
            if (isNaN(n)) return FILL_DAYS_DEFAULT;
            return Math.min(FILL_DAYS_MAX, Math.max(FILL_DAYS_MIN, n));
        };
        const saveFillDays = (v) => setStorage('dsp-fill-days', String(v));
        // Block数の集計基準（必須 / 受諾）
        const getSprCalcBasis = () => (getStorage('dsp-spr-calc-basis', 'required') === 'accepted' ? 'accepted' : 'required');
        const saveSprCalcBasis = (v) => setStorage('dsp-spr-calc-basis', v === 'accepted' ? 'accepted' : 'required');
        // 開始時刻別の必須 adjust（行ごとの ±台数 / SPR算出パネルのBlock数にのみ反映）
        const TIME_REQ_ADJUST_LIMIT = 999;
        const lenKeyOf = (td) => (td.blockLength === '' || td.blockLength === undefined || td.blockLength === null)
            ? '-' : String(td.blockLength);
        const normalizeTimeAdjDelta = (raw) => {
            const n = Number(raw);
            if (!Number.isFinite(n)) return 0;
            const v = Math.round(n);
            if (v === 0) return 0;
            return Math.min(TIME_REQ_ADJUST_LIMIT, Math.max(-TIME_REQ_ADJUST_LIMIT, v));
        };
        const normalizeTimeReqAdjust = (src) => {
            const out = {};
            if (src && typeof src === 'object') {
                Object.keys(src).forEach(key => {
                    const v = normalizeTimeAdjDelta(src[key]);
                    if (v !== 0) out[key] = v;
                });
            }
            return out;
        };
        const getTimeReqAdjust = () => normalizeTimeReqAdjust(getStorage('dsp-time-req-adjust', {}));
        const saveTimeReqAdjust = (v) => setStorage('dsp-time-req-adjust', normalizeTimeReqAdjust(v));

        // SPR/CVP参照ファイルのBSシートから、SUIにない最長BlockをAdjust用のOpen 0行として補完する。
        const BS_CACHE_KEY = 'dsp-bs-excel-cache';
        const normalizeBsHeader = (value) => String(value || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
        const normalizeBsServiceType = (value) => String(value || '').trim().toLowerCase().replace(/[\s_]+/g, ' ');
        const parseBsDateKey = (value) => {
            if (value instanceof Date && !isNaN(value.getTime())) {
                return value.getFullYear() + '/' + String(value.getMonth() + 1).padStart(2, '0') + '/' + String(value.getDate()).padStart(2, '0');
            }
            if (typeof value === 'number' && Number.isFinite(value)) {
                const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(value) * 86400000);
                return d.getUTCFullYear() + '/' + String(d.getUTCMonth() + 1).padStart(2, '0') + '/' + String(d.getUTCDate()).padStart(2, '0');
            }
            const text = String(value || '').trim();
            const match = /^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/.exec(text);
            if (!match) return '';
            return match[1] + '/' + String(Number(match[2])).padStart(2, '0') + '/' + String(Number(match[3])).padStart(2, '0');
        };
        const parseBsTimeMinutes = (value) => {
            if (value instanceof Date && !isNaN(value.getTime())) return value.getHours() * 60 + value.getMinutes();
            if (typeof value === 'number' && Number.isFinite(value)) {
                if (value >= 0 && value < 1) return Math.round(value * 1440) % 1440;
                if (value >= 0 && value <= 24) return Math.round(value * 60) % 1440;
                return Math.round((((value % 1) + 1) % 1) * 1440) % 1440;
            }
            const text = String(value || '').trim();
            const match = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(午前|午後|am|pm)?$/i.exec(text);
            if (!match) return null;
            let hour = Number(match[1]);
            const minute = Number(match[2]);
            const period = String(match[3] || '').toLowerCase();
            if (minute > 59 || hour > 24) return null;
            if ((period === '午後' || period === 'pm') && hour !== 12) hour += 12;
            if ((period === '午前' || period === 'am') && hour === 12) hour = 0;
            return (hour * 60 + minute) % 1440;
        };
        const parseBsSheetJson = (json) => {
            if (!Array.isArray(json) || json.length < 2) return [];
            const header = json[0] || [];
            const columns = {};
            header.forEach((value, index) => { columns[normalizeBsHeader(value)] = index; });
            const requiredHeaders = ['servicetype', 'starttime', 'ofddate', 'blocklength'];
            if (requiredHeaders.some(name => columns[name] === undefined)) return [];

            const rows = [];
            for (let i = 1; i < json.length; i++) {
                const source = json[i] || [];
                const serviceType = canonicalizeServiceTypeName(source[columns.servicetype]);
                const timeMinutes = parseBsTimeMinutes(source[columns.starttime]);
                const dateKey = parseBsDateKey(source[columns.ofddate]);
                const blockLength = Number(source[columns.blocklength]);
                if (!serviceType || timeMinutes === null || !dateKey || !Number.isFinite(blockLength) || blockLength <= 0) continue;
                rows.push({
                    parent: columns.parent === undefined ? '' : String(source[columns.parent] || '').trim().toUpperCase(),
                    node: columns.node === undefined ? '' : String(source[columns.node] || '').trim().toUpperCase(),
                    serviceType,
                    serviceTypeKey: normalizeBsServiceType(serviceType),
                    cycle: columns.cycle === undefined ? '' : String(source[columns.cycle] || '').trim(),
                    timeMinutes,
                    endMinutes: columns.endtime === undefined ? null : parseBsTimeMinutes(source[columns.endtime]),
                    dateKey,
                    blockLength
                });
            }
            return rows;
        };
        const saveBsSheetRows = (rows) => {
            try {
                if (rows && rows.length) localStorage.setItem(BS_CACHE_KEY, JSON.stringify(rows));
                else localStorage.removeItem(BS_CACHE_KEY);
            } catch (error) {
                console.warn('[SchedulingUI] BSシートのキャッシュ保存に失敗しました', error);
            }
        };
        const getBsSheetRows = () => {
            try {
                const cached = localStorage.getItem(BS_CACHE_KEY);
                return cached ? JSON.parse(cached) : [];
            } catch (error) {
                return [];
            }
        };
        const getCurrentBsSheetRows = () => {
            const selectedDate = formatYMD(resolveBaseDateFromSelectedTab(getSelectedDateText()));
            const stationCode = getStationCodeFromSelectorTitle();
            return getBsSheetRows().filter(row => {
                if (!row || row.dateKey !== selectedDate) return false;
                if (!stationCode || (!row.parent && !row.node)) return true;
                return row.parent === stationCode || row.node === stationCode;
            });
        };
        const bsBlockKeyOf = (row) => normalizeBsServiceType(row.serviceType) + '|' +
            String(row.timeMinutes) + '|' + String(Number(row.blockLength));
        const buildBsAdjustRows = (suiRows) => {
            const sourceRows = getCurrentBsSheetRows();
            const groups = new Map();
            sourceRows.forEach(row => {
                const key = row.serviceTypeKey + '|' + row.timeMinutes;
                if (!groups.has(key)) groups.set(key, []);
                groups.get(key).push(row);
            });

            const out = [];
            groups.forEach(rows => {
                const sample = rows[0];
                const eligibleRows = sample.serviceTypeKey === 'amflex kei car sml'
                    ? rows.filter(row => Number(row.blockLength) <= 3)
                    : rows;
                if (eligibleRows.length === 0) return;
                const maxLength = Math.max(...eligibleRows.map(row => Number(row.blockLength)));
                const matchingSuiRows = (suiRows || []).filter(td =>
                    normalizeBsServiceType(td.serviceType) === sample.serviceTypeKey && td.timeMinutes === sample.timeMinutes);
                const maxExistsInSui = matchingSuiRows.some(td => {
                    const length = Number(td.blockLength);
                    return Number.isFinite(length) && Math.abs(length - maxLength) < 0.000001;
                });
                if (maxExistsInSui) return;

                eligibleRows.filter(row => Math.abs(Number(row.blockLength) - maxLength) < 0.000001).forEach(row => {
                    const neighbor = matchingSuiRows[0] || null;
                    const calculatedEnd = row.endMinutes === null
                        ? (row.timeMinutes + Math.round(row.blockLength * 60)) % 1440
                        : row.endMinutes;
                    const activeKeys = getActivePrimaryCycleKeys();
                    const bsCycleKey = String(row.cycle || '').trim().toUpperCase();
                    const ssdGroup = (neighbor && neighbor.ssdGroup)
                        || (activeKeys.includes(bsCycleKey) ? bsCycleKey : null)
                        || (isEightSectorMode() ? getSSDFGroup(calculatedEnd) : getSSDGroup(row.timeMinutes));
                    out.push({
                        time: minutesToHHMM(row.timeMinutes),
                        timeMinutes: row.timeMinutes,
                        deliveryWindowEndMinutes: isEightSectorMode() ? calculatedEnd : null,
                        serviceType: row.serviceType,
                        cycle: (neighbor && neighbor.cycle) || row.cycle || ssdGroup || '',
                        blockLength: row.blockLength,
                        required: 0,
                        accepted: 0,
                        ssdGroup,
                        isDSP: !!(neighbor && neighbor.isDSP),
                        isBsOnly: true
                    });
                });
            });
            return out;
        };
        const getAdjustTimeDataList = () => (currentTimeDataList || []).concat(currentBsAdjustDataList || []);
        // td のオブジェクト参照 → 行キー（Cycle | 開始時刻 | Length | サービスタイプ | 出現番号）
        const buildTimeAdjKeyMap = (list = getAdjustTimeDataList()) => {
            const keyMap = new Map();
            const seen = {};
            (list || []).forEach(td => {
                const base = String(td.ssdGroup || '-') + '|' + String(td.timeMinutes) + '|' + lenKeyOf(td) +
                    '|' + String(td.serviceType === undefined || td.serviceType === null ? '' : td.serviceType);
                const occ = seen[base] || 0;
                seen[base] = occ + 1;
                keyMap.set(td, base + '|' + occ);
            });
            return keyMap;
        };
        // 右パネル『開始時刻別』の並び（開始時刻昇順 → 同時刻はLength降順 → サービスタイプ順）
        // 画面描画とCVP出力で並びがずれないよう、1箇所に置いて両方から使う
        const sortTimeDataForPanel = (list) => {
            const lengthValue = function (v) {
                const n = parseFloat(v);
                return isNaN(n) ? -Infinity : n;
            };
            return (list || []).slice().sort(function (a, b) {
                if (a.timeMinutes !== b.timeMinutes) return a.timeMinutes - b.timeMinutes;
                // 同じ開始時刻はLengthの長い順
                const la = lengthValue(a.blockLength);
                const lb = lengthValue(b.blockLength);
                if (la !== lb) return lb - la;
                return a.serviceType.localeCompare(b.serviceType);
            });
        };
        // SPR算出パネル用のSPR（Cycle × Length ごと / Block数に掛けてVolを算出）
        // 形式: { 'SSD_1': { '5': 60.9, '4.5': 51.8, ... }, ... }
        const getSprCalcLenSpr = () => {
            const storageKey = getModeStorageKey('dsp-spr-calc-len-spr', 'dsp-ssdf-spr-calc-len-spr');
            const initial = isEightSectorMode() && localStorage.getItem(storageKey) === null ? SSDF_LENGTH_SPR_DEFAULTS : {};
            const stored = getStorage(storageKey, initial);
            const out = {};
            getActivePrimaryCycleKeys().forEach(k => {
                out[k] = {};
                const row = stored && typeof stored[k] === 'object' && stored[k] ? stored[k] : {};
                Object.keys(row).forEach(l => {
                    const v = Number(row[l]);
                    if (Number.isFinite(v) && v > 0) out[k][l] = v;
                });
            });
            return out;
        };
        const saveSprCalcLenSpr = (v) => setStorage(getModeStorageKey('dsp-spr-calc-len-spr', 'dsp-ssdf-spr-calc-len-spr'), v);
        // 参照ファイルのCVP Volは6 Sector専用。8 Sectorは分離保存し、未設定を0とする。
        const getCvpVolDefaults = () => {
            const defaults = {};
            getActivePrimaryCycleKeys().forEach(k => { defaults[k] = 0; });
            return defaults;
        };
        const getCvpVol = () => {
            const defaults = getCvpVolDefaults();
            const stored = getStorage(getModeStorageKey('dsp-cvp-vol', 'dsp-ssdf-cvp-vol'), defaults);
            const out = {};
            getActivePrimaryCycleKeys().forEach(k => {
                const v = Number(stored && stored[k]);
                out[k] = Number.isFinite(v) && v > 0 ? v : 0;
            });
            return out;
        };
        const saveCvpVol = (v) => setStorage(getModeStorageKey('dsp-cvp-vol', 'dsp-ssdf-cvp-vol'), v);
        // ActSPRシートのSPR列（J列相当）の値
        const getActSprTotal = () => {
            const defaults = {};
            getActivePrimaryCycleKeys().forEach(k => { defaults[k] = 0; });
            const stored = getStorage(getModeStorageKey('dsp-act-spr-total', 'dsp-ssdf-act-spr-total'), defaults);
            const out = {};
            getActivePrimaryCycleKeys().forEach(k => {
                const v = Number(stored && stored[k]);
                out[k] = Number.isFinite(v) && v > 0 ? v : 0;
            });
            return out;
        };
        const saveActSprTotal = (v) => setStorage(getModeStorageKey('dsp-act-spr-total', 'dsp-ssdf-act-spr-total'), v);
        // 算出SPRを左パネルのSPR（倍率）へ反映するか
        const getSprCalcApply = () => getStorage('dsp-spr-calc-apply', false);
        const saveSprCalcApply = (v) => setStorage('dsp-spr-calc-apply', !!v);
        const sprSmallBtnStyle = (on) => 'padding:2px 6px;border-radius:3px;font-size:9px;font-weight:bold;cursor:pointer;white-space:nowrap;' +
            (on ? 'background:#00897B;border:1px solid #00695C;color:#fff;' : 'background:#fff;border:1px solid #ccc;color:#999;');
        const cvpApplyBtnText = (on) => 'Core All ' + (on ? 'ON' : 'OFF');
        const cvpApplyBtnStyle = (on) => sprSmallBtnStyle(on) +
            'width:100%;padding:1px 2px;box-sizing:border-box;line-height:1.2;';
        const cvpCycleBtnStyle = (on) => sprSmallBtnStyle(on) +
            'width:28px;padding:1px 2px;font-size:8px;box-sizing:border-box;line-height:1.2;';
        // ON にする直前のSPR（OFF で復元する）
        const getSprCalcMultBackup = () => getStorage(
            getModeStorageKey('dsp-spr-calc-mult-backup', 'dsp-ssdf-spr-calc-mult-backup'),
            isEightSectorMode() ? SSDF_DEFAULTS : SSD_DEFAULTS
        );
        const saveSprCalcMultBackup = (v) => setStorage(getModeStorageKey('dsp-spr-calc-mult-backup', 'dsp-ssdf-spr-calc-mult-backup'), v);

        // === SSD表示名 ===
        const getSSDLabels = () => {
            if (isEightSectorMode()) {
                const out = {};
                SSDF_LIST.forEach(k => { out[k] = k; });
                return out;
            }
            const stored = getStorage('dsp-ssd-labels', SSD_LABEL_DEFAULTS);
            const out = {};
            SSD_TIME_RANGE_ORDER.forEach(k => {
                const v = stored && typeof stored[k] === 'string' ? stored[k].trim() : '';
                out[k] = v || k;
            });
            return out;
        };
        const saveSSDLabels = (v) => setStorage('dsp-ssd-labels', v);

        let ssdLabelCache = null;
        const ssdLabel = (key) => {
            if (!ssdLabelCache) ssdLabelCache = getSSDLabels();
            return ssdLabelCache[key] || key;
        };
        const refreshSSDLabelCache = () => { ssdLabelCache = getSSDLabels(); };

        // 内部キー / 表示名 のどちらでも Cycle を解決
        const resolveSSDKey = (name) => {
            const n = String(name === undefined || name === null ? '' : name).trim().toLowerCase();
            if (!n) return null;
            const keys = getActivePrimaryCycleKeys();
            for (let i = 0; i < keys.length; i++) {
                const k = keys[i];
                if (k.toLowerCase() === n) return k;
                if (String(ssdLabel(k)).trim().toLowerCase() === n) return k;
            }
            return null;
        };

        const escapeHtml = (s) => String(s === undefined || s === null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

        // === SSD時間帯設定 ===
        const minutesToHHMM = (m) => {
            const v = Math.max(0, Math.min(1439, Math.round(Number(m) || 0)));
            return String(Math.floor(v / 60)).padStart(2, '0') + ':' + String(v % 60).padStart(2, '0');
        };

        const hhmmToMinutes = (s) => {
            const match = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
            if (!match) return null;
            const h = +match[1];
            const mi = +match[2];
            if (h > 23 || mi > 59) return null;
            return h * 60 + mi;
        };

        const getSSDTimeRangeConfig = () => {
            const stored = getStorage('dsp-ssd-time-ranges', SSD_TIME_RANGE_DEFAULTS);
            const cfg = {};
            SSD_TIME_RANGE_ORDER.forEach(k => {
                const def = SSD_TIME_RANGE_DEFAULTS[k];
                const v = (stored && typeof stored[k] === 'object' && stored[k]) ? stored[k] : {};
                const min = Number.isFinite(Number(v.min)) ? Number(v.min) : def.min;
                const max = (v.max === null || v.max === undefined || v.max === '' || !Number.isFinite(Number(v.max)))
                    ? def.max
                    : Number(v.max);
                cfg[k] = { min, max };
            });
            return cfg;
        };

        const saveSSDTimeRangeConfig = (cfg) => setStorage('dsp-ssd-time-ranges', cfg);

        // Yard capacity（同一開始時刻の必須合計の上限。超過で右パネルをハイライト）
        const getYardCapacity = () => {
            const n = parseInt(getStorage('dsp-yard-capacity', String(YARD_CAPACITY_DEFAULT)), 10);
            if (isNaN(n)) return YARD_CAPACITY_DEFAULT;
            return Math.min(YARD_CAPACITY_MAX, Math.max(YARD_CAPACITY_MIN, n));
        };
        const saveYardCapacity = (v) => setStorage('dsp-yard-capacity', String(v));

        const applySSDTimeRanges = () => {
            const cfg = getSSDTimeRangeConfig();
            SSD_TIME_RANGES = SSD_TIME_RANGE_ORDER.map(k => ({
                key: k,
                min: cfg[k].min,
                max: cfg[k].max === null ? Infinity : cfg[k].max
            }));
        };

        applySSDTimeRanges();

        // === 日付 ===
        const getDateForFileName = () => {
            const span = document.querySelector('li.selected .dateText');
            const md = parseMonthDayFromText(span?.textContent || '');
            if (md) return String(md.month).padStart(2, '0') + String(md.day).padStart(2, '0');
            const d = new Date();
            return String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
        };

        const getDateTabs = () => Array.from(document.querySelectorAll('li[data-bind*="goToDate"]'));

        const getSelectedDateIndex = (tabs = getDateTabs()) => tabs.findIndex(li => li.classList.contains('selected'));

        const getSelectedDateText = () => document.querySelector('li.selected .dateText')?.textContent?.trim() || '';

        const formatSelectedDateLabel = () => {
            const li = document.querySelector('li.selected');
            if (!li) return '';
            const raw = li.querySelector('.dateText')?.textContent?.trim() || '';
            const match = JP_DATE_REGEX.exec(raw);
            if (!match) return raw;
            const day = match[1];
            const month = match[2];
            // 曜日は raw テキストの先頭にある（例: "木 4-6月" → "木"）
            const dowMatch = raw.match(/^([月火水木金土日])/);
            const dow = dowMatch ? '（' + dowMatch[1] + '）' : '';
            return month + '月' + day + '日' + dow;
        };

        // Date → 「9月15日（火）」
        const JP_DOW = ['日', '月', '火', '水', '木', '金', '土'];
        const formatDateLabelJP = (date) =>
            (date.getMonth() + 1) + '月' + date.getDate() + '日（' + JP_DOW[date.getDay()] + '）';

        const parseMonthDayFromText = (text) => {
            const value = String(text || '').trim();
            const jpMatch = JP_DATE_REGEX.exec(value);
            if (jpMatch) {
                return {
                    day: Number(jpMatch[1]),
                    month: Number(jpMatch[2])
                };
            }

            const enMatch = EN_DATE_REGEX.exec(value);
            if (!enMatch) return null;
            const month = EN_MONTHS[enMatch[2].toLowerCase()];
            if (!month) return null;
            return {
                day: Number(enMatch[1]),
                month
            };
        };

        const resolveBaseDateFromSelectedTab = (selectedText) => {
            const md = parseMonthDayFromText(selectedText);
            if (!md) return new Date();

            const today = new Date();
            const candidates = [
                new Date(today.getFullYear() - 1, md.month - 1, md.day),
                new Date(today.getFullYear(), md.month - 1, md.day),
                new Date(today.getFullYear() + 1, md.month - 1, md.day)
            ];

            candidates.sort((a, b) => Math.abs(a - today) - Math.abs(b - today));
            return candidates[0];
        };

        const formatYMD = (date) => {
            const y = date.getFullYear();
            const m = String(date.getMonth() + 1).padStart(2, '0');
            const d = String(date.getDate()).padStart(2, '0');
            return `${y}/${m}/${d}`;
        };

        const formatFileYMD = (date) => {
            const y = date.getFullYear();
            const m = String(date.getMonth() + 1).padStart(2, '0');
            const d = String(date.getDate()).padStart(2, '0');
            return `${y}${m}${d}`;
        };

        const formatExportServiceType = (name) => canonicalizeServiceTypeName((name || '-').replace(/_/g, ' '));

        const getTimeParts = (timeMinutes) => ({
            start: Math.floor(timeMinutes / 60),
            minute: String(timeMinutes % 60).padStart(2, '0')
        });

        const isSameMonthDay = (date, text) => {
            const md = parseMonthDayFromText(text);
            if (!md) return false;
            return date.getMonth() + 1 === md.month && date.getDate() === md.day;
        };

        const findDateTabByDate = (date) => {
            const tabs = getDateTabs();
            return tabs.find(tab => {
                const text = tab.querySelector('.dateText')?.textContent?.trim() || '';
                return isSameMonthDay(date, text);
            }) || null;
        };

        const waitFor = async (predicate, timeout = 5000, interval = 100) => {
            const start = Date.now();
            while (Date.now() - start < timeout) {
                try {
                    if (predicate()) return true;
                } catch (e) { }
                await sleep(interval);
            }
            return false;
        };

        // === テーブル検索 ===
        const findTargetTable = () => {
            if (cachedTable && document.contains(cachedTable)) return cachedTable;

            const tables = document.getElementsByTagName('table');
            for (let i = 0; i < tables.length; i++) {
                const ths = tables[i].getElementsByTagName('th');
                for (let j = 0; j < ths.length; j++) {
                    const thText = ths[j].textContent.trim();
                    const thTitle = ths[j].title || '';
                    const normalizedText = thText.toLowerCase();
                    const normalizedTitle = thTitle.toLowerCase();
                    if (
                        thText.includes('受諾済み') ||
                        thTitle.includes('承諾され') ||
                        normalizedText === 'accepted' ||
                        normalizedTitle.includes('accepted')
                    ) {
                        cachedTable = tables[i];
                        return cachedTable;
                    }
                }
            }
            return null;
        };

        const getTableDataSignature = () => {
            const table = findTargetTable();
            if (!table) return '';
            const tbody = table.querySelector('tbody');
            if (!tbody) return '';
            return `${tbody.rows.length}__${tbody.textContent.slice(0, 1000)}`;
        };

        const forceClick = (el) => {
            if (!el) return;
            el.scrollIntoView?.({ block: 'nearest', inline: 'center' });
            try { el.click(); } catch (e) { }
            try {
                el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
                el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
                el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
            } catch (e) { }
        };

        const clickDateTabAndWait = async (targetInput, retry = 0) => {
            const target = typeof targetInput === 'number'
                ? getDateTabs()[targetInput]
                : targetInput;
            if (!target) throw new Error('指定日付タブが見つかりません');

            const targetText = target.querySelector('.dateText')?.textContent?.trim() || '';
            const beforeTableSig = getTableDataSignature();

            forceClick(target.querySelector('.dateText') || target);

            const selectedChanged = await waitFor(() => getSelectedDateText() === targetText, 8000, 100);
            if (!selectedChanged) {
                if (retry < 2) return clickDateTabAndWait(targetInput, retry + 1);
                throw new Error('日付切替タイムアウト: ' + targetText);
            }

            // テーブル更新待ち
            await waitFor(() => getTableDataSignature() !== beforeTableSig, 5000, 120);
            await sleep(900);

            // 念のため2回再計算
            calculateAndDisplay();
            await sleep(250);
            calculateAndDisplay();
            await sleep(250);

            return targetText;
        };

        const clickDateTabByDateAndWait = async (date, retry = 0) => {
            const target = findDateTabByDate(date);
            if (!target) throw new Error('指定日付タブが見つかりません: ' + formatYMD(date));

            try {
                return await clickDateTabAndWait(target);
            } catch (err) {
                if (retry < 2) return clickDateTabByDateAndWait(date, retry + 1);
                throw err;
            }
        };

        // === 「元の日付に戻り中」オーバーレイ ===
        let restoreOverlayTimer = null;

        const hideRestoreOverlay = () => {
            if (restoreOverlayTimer) {
                clearInterval(restoreOverlayTimer);
                restoreOverlayTimer = null;
            }
            document.getElementById('dsp-restore-overlay')?.remove();
        };

        const showRestoreOverlay = (label) => {
            hideRestoreOverlay();

            const box = document.createElement('div');
            box.id = 'dsp-restore-overlay';
            // ダウンロード完了通知（緑・画面中央）と重ならないよう中央より下に配置
            box.style.cssText = 'position:fixed;top:calc(50% + 115px);left:50%;transform:translate(-50%,-50%);'
                + 'padding:18px 30px;background:#1E88E5;color:#fff;border-radius:8px;'
                + 'box-shadow:0 4px 20px rgba(0,0,0,0.35);z-index:2147483646;text-align:center;'
                + 'font-family:Arial,sans-serif;pointer-events:none;';
            box.innerHTML =
                '<div style="font-size:11px;opacity:0.85;">元の日付</div>' +
                '<div style="font-size:20px;font-weight:bold;white-space:nowrap;margin:6px 0;">' +
                escapeHtml(label) +
                '</div>' +
                '<div style="font-size:13px;white-space:nowrap;">に戻っています<span id="dsp-restore-dots">...</span></div>';
            document.body.appendChild(box);

            // 「…」を回して処理中であることを示す
            let step = 0;
            restoreOverlayTimer = setInterval(() => {
                const dots = document.getElementById('dsp-restore-dots');
                if (!dots) return;
                step = (step + 1) % 4;
                dots.textContent = '.'.repeat(step);
            }, 400);
        };

        // 複数日を巡回した後に元の日付タブへ戻す
        // 日付を進めるとタブリストが先送りされ、元の日付のタブがDOMから消えることがあるため
        // 段階的にフォールバックする
        const restoreDateTab = async (baseDate, originalTabEl) => {
            // 既に元の日付なら何もしない
            if (isSameMonthDay(baseDate, getSelectedDateText())) return true;

            showRestoreOverlay(formatDateLabelJP(baseDate));
            try {
                return await runRestoreDateTab(baseDate, originalTabEl);
            } finally {
                hideRestoreOverlay();
            }
        };

        const runRestoreDateTab = async (baseDate, originalTabEl) => {
            // 1) 開始時に保持したタブ要素がDOMに残っていれば直接クリック
            if (originalTabEl && document.contains(originalTabEl)) {
                try {
                    await clickDateTabAndWait(originalTabEl);
                    if (isSameMonthDay(baseDate, getSelectedDateText())) return true;
                } catch (e) {
                    console.warn('[DSP Counter] 保持タブでの復帰に失敗', e);
                }
            }

            // 2) 日付から再検索してクリック
            try {
                await clickDateTabByDateAndWait(baseDate);
                if (isSameMonthDay(baseDate, getSelectedDateText())) return true;
            } catch (e) {
                console.warn('[DSP Counter] 日付検索での復帰に失敗', e);
            }

            // 3) タブが表示範囲外の場合、リスト先頭（最も古い日付）へ移動して
            //    リストを巻き戻しながら元の日付タブの再出現を待つ
            for (let attempt = 0; attempt < 10; attempt++) {
                if (isSameMonthDay(baseDate, getSelectedDateText())) return true;

                const direct = findDateTabByDate(baseDate);
                if (direct) {
                    try {
                        await clickDateTabAndWait(direct);
                        if (isSameMonthDay(baseDate, getSelectedDateText())) return true;
                    } catch (e) {
                        console.warn('[DSP Counter] 再出現タブでの復帰に失敗', e);
                    }
                }

                const tabs = getDateTabs();
                const first = tabs[0];
                // 先頭が既に選択済み = これ以上巻き戻せない
                if (!first || first.classList.contains('selected')) break;

                try {
                    await clickDateTabAndWait(first);
                } catch (e) {
                    console.warn('[DSP Counter] タブリストの巻き戻しに失敗', e);
                    break;
                }
            }

            return isSameMonthDay(baseDate, getSelectedDateText());
        };

        // === 行データ抽出 ===
        const extractRowData = (row) => {
            let timeText = null, requiredValue = 0, acceptedValue = 0, cycleText = '', blockLength = '';
            const cells = row.cells;
            const numericCandidates = [];

            for (let i = 0; i < cells.length; i++) {
                const cell = cells[i];
                const db = cell.dataset.bind || cell.getAttribute('data-bind') || '';
                const text = cell.textContent.trim();

                if (!timeText && TIME_REGEX.test(text)) timeText = text;
                if (!requiredValue && REQUIRED_REGEX.test(db) && !db.includes('total') && DIGIT_REGEX.test(text)) requiredValue = +text;
                if (!acceptedValue && SCHEDULED_REGEX.test(db) && DIGIT_REGEX.test(text)) acceptedValue = +text;
                if (!cycleText) {
                    const cycleMatch = CYCLE_TEXT_REGEX.exec(text);
                    if (cycleMatch) cycleText = cycleMatch[1].replace(/\s+/g, '_').toUpperCase();
                }
                if (!blockLength) {
                    const durationMatch = DURATION_REGEX.exec(text);
                    if (durationMatch) blockLength = durationMatch[1];
                }
                if (DECIMAL_REGEX.test(text) && !REQUIRED_REGEX.test(db) && !SCHEDULED_REGEX.test(db)) {
                    numericCandidates.push(text);
                }
            }

            if (!requiredValue || !acceptedValue) {
                const els = row.querySelectorAll('[data-bind]');
                for (let i = 0; i < els.length; i++) {
                    const db = els[i].getAttribute('data-bind') || '';
                    const text = els[i].textContent.trim();
                    if (!requiredValue && REQUIRED_REGEX.test(db) && !db.includes('total') && DIGIT_REGEX.test(text)) requiredValue = +text;
                    if (!acceptedValue && SCHEDULED_REGEX.test(db) && DIGIT_REGEX.test(text)) acceptedValue = +text;
                }
            }

            if (!timeText) {
                for (let i = 0; i < cells.length; i++) {
                    const text = cells[i].textContent.trim();
                    if (TIME_STRICT_REGEX.test(text)) {
                        timeText = text;
                        break;
                    }
                }
            }

            if (!blockLength && numericCandidates.length > 0) {
                const filteredCandidates = numericCandidates.filter(text => text !== String(requiredValue) && text !== String(acceptedValue));
                blockLength = filteredCandidates.find(text => text.includes('.')) || filteredCandidates[0] || '';
            }

            return { timeText, requiredValue, acceptedValue, cycleText, blockLength };
        };

        // =====================================================
        // === テーブルからデータ読み取り → 全UI再構築
        // =====================================================
        // パネル内の入力中は再描画しない（入力値・フォーカスが失われるのを防ぐ）
        const isEditingPanel = () => {
            const ae = document.activeElement;
            if (!ae || !ae.closest) return false;
            const tag = ae.tagName;
            if (tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA') return false;
            return !!ae.closest('#dsp-main-box');
        };

        const calculateAndDisplay = () => {
            if (isCalculating) return;

            // ファイル選択ダイアログ中・入力中は後回し（最大20回まで）
            if ((sprFileDialogOpen || isEditingPanel()) && deferredRenderCount < 20) {
                deferredRenderCount++;
                debouncedCalculate(1000);
                return;
            }
            deferredRenderCount = 0;

            isCalculating = true;

            try {
                const targetTable = findTargetTable();
                if (!targetTable) {
                    showError('対象テーブルが見つかりません');
                    return;
                }

                const tbody = targetTable.tBodies[0];
                if (!tbody) return;

                const rows = tbody.rows;
                const rowCount = rows.length;
                const timeDataList = [];
                const blockDataList = [];
                const ssdData = {};
                getActiveCycleKeys().forEach(k => ssdData[k] = { required: 0, accepted: 0 });

                let totalAccepted = 0;
                let totalRequired = 0;
                let proDPAccepted = 0;
                let proDPRequired = 0;

                const getDspTextBindingName = (dataBind) => {
                    const source = String(dataBind || '');
                    let start = 0;
                    let braceDepth = 0;
                    let bracketDepth = 0;
                    let parenDepth = 0;
                    let quote = '';
                    let escaped = false;
                    const parsePart = part => {
                        const match = /^\s*text\s*:\s*([A-Za-z_$][\w$]*)\s*(?:\(\s*\))?\s*$/i.exec(part);
                        return match ? match[1].toLowerCase() : '';
                    };
                    for (let i = 0; i <= source.length; i++) {
                        const char = source[i];
                        if (quote) {
                            if (escaped) escaped = false;
                            else if (char === '\\') escaped = true;
                            else if (char === quote) quote = '';
                            continue;
                        }
                        if (char === '"' || char === "'") { quote = char; continue; }
                        if (char === '{') braceDepth++;
                        else if (char === '}') braceDepth = Math.max(0, braceDepth - 1);
                        else if (char === '[') bracketDepth++;
                        else if (char === ']') bracketDepth = Math.max(0, bracketDepth - 1);
                        else if (char === '(') parenDepth++;
                        else if (char === ')') parenDepth = Math.max(0, parenDepth - 1);
                        if ((char === ',' || i === source.length) && braceDepth === 0 && bracketDepth === 0 && parenDepth === 0) {
                            const name = parsePart(source.slice(start, i));
                            if (name) return name;
                            start = i + 1;
                        }
                    }
                    return '';
                };

                const readDspCellBoundNumber = (row, cellIndex, bindingNames) => {
                    const cell = row && row.cells ? row.cells[cellIndex] : null;
                    if (!cell) return { found: false, hasValue: false, value: 0 };
                    const elements = [cell];
                    const descendants = cell.querySelectorAll('[data-bind]');
                    for (let i = 0; i < descendants.length; i++) elements.push(descendants[i]);
                    let found = false;
                    for (let i = 0; i < elements.length; i++) {
                        const bindingName = getDspTextBindingName(elements[i].getAttribute('data-bind'));
                        if (!bindingNames.includes(bindingName)) continue;
                        found = true;
                        const text = elements[i].textContent.trim();
                        const valueMatch = /^\s*([\d,]+)/.exec(text);
                        if (valueMatch) return { found: true, hasValue: true, value: Number(valueMatch[1].replace(/,/g, '')) || 0 };
                    }
                    return { found, hasValue: false, value: 0 };
                };

                const extractDspQuantities = (row) => ({
                    required: readDspCellBoundNumber(row, 5, ['required', 'totalrequired']),
                    pending: readDspCellBoundNumber(row, 6, ['pending', 'printpending']),
                    accepted: readDspCellBoundNumber(row, 7, ['confirmed', 'printconfirmed'])
                });

                const extractDspProviderData = (row) => {
                    if (!row || row.querySelector('.flexWaveGroup')) return null;
                    const timeCell = row.cells && row.cells[4];
                    if (!timeCell) return null;
                    const elements = [timeCell];
                    const descendants = timeCell.querySelectorAll('[data-bind]');
                    for (let i = 0; i < descendants.length; i++) elements.push(descendants[i]);
                    for (let i = 0; i < elements.length; i++) {
                        const db = elements[i].getAttribute('data-bind') || '';
                        if (!/\bproviderStartTime\s*\(\s*\)/i.test(db)) continue;
                        const timeMatch = TIME_REGEX.exec(elements[i].textContent.trim());
                        if (!timeMatch) return null;
                        const timeText = timeMatch[0];
                        return {
                            providerName: row.cells[3] ? row.cells[3].textContent.trim() : '',
                            timeText,
                            timeMinutes: parseTime(timeText)
                        };
                    }
                    return null;
                };

                const serviceTypeIndices = [];
                for (let i = 0; i < rowCount; i++) {
                    const className = rows[i].className || '';
                    if (!className.includes('serviceTypeRow')) continue;
                    const span = rows[i].querySelector('span.expandable');
                    if (!span) continue;
                    const name = span.textContent.trim();
                    if (!name) continue;
                    serviceTypeIndices.push({
                        index: i,
                        name,
                        isFlex: false,
                        isDSP: false,
                        isProDP: name.includes('ProDP')
                    });
                }
                serviceTypeIndices.forEach((serviceType, serviceIndex) => {
                    const endIndex = serviceIndex + 1 < serviceTypeIndices.length
                        ? serviceTypeIndices[serviceIndex + 1].index
                        : rowCount;
                    for (let i = serviceType.index + 1; i < endIndex; i++) {
                        const className = rows[i].className || '';
                        if (className.includes('dspRow') && rows[i].querySelector('.dspWaveGroup')) {
                            serviceType.isDSP = true;
                            break;
                        }
                    }
                    serviceType.isFlex = !serviceType.isDSP && isServiceTypeName(serviceType.name);
                });

                // 期間（Length）は timeWindowRow に表示されるため、行位置を先に収集して継承する
                const durationIndices = [];
                for (let i = 0; i < rowCount; i++) {
                    const className = rows[i].className || '';
                    if (!className.includes('timeWindowRow')) continue;
                    const span = rows[i].querySelector('span.expandable');
                    if (!span) continue;
                    const hours = parseDurationToHours(span.textContent);
                    if (hours !== '') durationIndices.push({ index: i, hours });
                }

                const dspDemands = [];
                let currentServiceType = null;
                let serviceTypeIdx = 0;
                let currentDuration = '';
                let durationIdx = 0;
                let currentDspDemand = null;

                for (let i = 0; i < rowCount; i++) {
                    while (serviceTypeIdx < serviceTypeIndices.length && serviceTypeIndices[serviceTypeIdx].index <= i) {
                        currentServiceType = serviceTypeIndices[serviceTypeIdx++];
                        currentDuration = '';
                        currentDspDemand = null;
                    }
                    while (durationIdx < durationIndices.length && durationIndices[durationIdx].index <= i) {
                        currentDuration = durationIndices[durationIdx++].hours;
                        currentDspDemand = null;
                    }

                    const row = rows[i];
                    const rowClassName = row.className || '';

                    if (currentServiceType?.isDSP) {
                        const waveGroupEl = row.querySelector('.dspWaveGroup');
                        if (waveGroupEl) {
                            currentDspDemand = null;
                            continue;
                        }

                        if (rowClassName.includes('providerRow')) {
                            if (!currentDspDemand || row.querySelector('.flexWaveGroup')) continue;
                            const providerData = extractDspProviderData(row);
                            if (!providerData) continue;
                            const quantities = extractDspQuantities(row);
                            currentDspDemand.providers.push({
                                providerName: providerData.providerName,
                                timeText: providerData.timeText,
                                timeMinutes: providerData.timeMinutes,
                                deliveryWindowEndMinutes: isEightSectorMode() ? getDeliveryWindowEndMinutes(row) : null,
                                required: quantities.required,
                                pending: quantities.pending.value,
                                accepted: quantities.accepted.value
                            });
                            continue;
                        }

                        if (rowClassName.includes('dspRow')) {
                            currentDspDemand = null;
                            const quantities = extractDspQuantities(row);
                            if (!quantities.required.found) continue;
                            currentDspDemand = {
                                serviceType: currentServiceType,
                                blockLength: currentDuration,
                                required: quantities.required.value,
                                accepted: quantities.accepted.value,
                                acceptedFound: quantities.accepted.hasValue,
                                providers: []
                            };
                            dspDemands.push(currentDspDemand);
                        }
                        continue;
                    }

                    if (currentServiceType && !currentServiceType.isFlex && !currentServiceType.isProDP) continue;

                    // 6 Sectorは開始時刻、8 Sectorは行のKnockoutモデル上のdeliveryWindowEndで分類する。
                    const { timeText, requiredValue, acceptedValue, cycleText, blockLength } = extractRowData(row);
                    if (!timeText) continue;

                    if (currentServiceType?.isProDP) {
                        proDPAccepted += acceptedValue;
                        proDPRequired += requiredValue;
                        continue;
                    }

                    const serviceTypeName = currentServiceType?.name || '-';
                    const timeMinutes = parseTime(timeText);
                    const effectiveBlockLength = currentDuration !== '' ? currentDuration : blockLength;
                    let deliveryWindowEndMinutes = isEightSectorMode() ? getDeliveryWindowEndMinutes(row) : null;
                    if (isEightSectorMode() && deliveryWindowEndMinutes === null) {
                        deliveryWindowEndMinutes = calculateDeliveryWindowEndMinutes(timeMinutes, effectiveBlockLength);
                    }
                    const ssdGroup = isEightSectorMode() ? getSSDFGroup(deliveryWindowEndMinutes) : getSSDGroup(timeMinutes);

                    const rowData = {
                        time: timeText,
                        timeMinutes,
                        deliveryWindowEndMinutes,
                        serviceType: serviceTypeName,
                        cycle: isEightSectorMode() ? (ssdGroup || '') : (cycleText || ssdGroup || ''),
                        blockLength: effectiveBlockLength,
                        required: requiredValue,
                        accepted: acceptedValue,
                        ssdGroup
                    };
                    timeDataList.push(rowData);
                    blockDataList.push(rowData);

                    if (ssdGroup) {
                        ssdData[ssdGroup].required += requiredValue;
                        ssdData[ssdGroup].accepted += acceptedValue;
                    }

                    totalAccepted += acceptedValue;
                    totalRequired += requiredValue;
                }

                // DSPは需要上限でcapしたprovider明細をCycle・Block・開始時刻別の共通正本とする。
                // 親Wave、子需要、未割当残数はCycleやBlockへ追加しない。
                dspDemands.forEach(demand => {
                    const providerAccepted = demand.providers.reduce((sum, provider) => sum + Math.max(0, provider.accepted), 0);
                    const demandAccepted = demand.acceptedFound ? Math.max(0, demand.accepted) : providerAccepted;

                    if (demand.serviceType.isProDP) {
                        proDPRequired += demand.required;
                        proDPAccepted += demandAccepted;
                        return;
                    }

                    totalRequired += demand.required;
                    totalAccepted += demandAccepted;

                    let remainingRequired = Math.max(0, demand.required);
                    let remainingAccepted = demandAccepted;
                    demand.providers.forEach(provider => {
                        const providerRequiredBase = provider.required.hasValue
                            ? provider.required.value
                            : provider.pending + provider.accepted;
                        const providerRequired = Math.min(remainingRequired, Math.max(0, providerRequiredBase));
                        const providerAcceptedValue = Math.min(remainingAccepted, Math.max(0, provider.accepted));
                        const directDeliveryWindowEndMinutes = provider.deliveryWindowEndMinutes;
                        const deliveryWindowEndMinutes = isEightSectorMode()
                            ? (directDeliveryWindowEndMinutes !== null
                                ? directDeliveryWindowEndMinutes
                                : calculateDeliveryWindowEndMinutes(provider.timeMinutes, demand.blockLength))
                            : null;
                        const ssdGroup = isEightSectorMode()
                            ? getSSDFGroup(deliveryWindowEndMinutes)
                            : getSSDGroup(provider.timeMinutes);
                        const rowData = {
                            time: provider.timeText,
                            timeMinutes: provider.timeMinutes,
                            deliveryWindowEndMinutes,
                            providerDeliveryWindowEndMinutes: directDeliveryWindowEndMinutes,
                            providerName: provider.providerName,
                            serviceType: demand.serviceType.name,
                            cycle: ssdGroup || '',
                            blockLength: demand.blockLength,
                            required: providerRequired,
                            accepted: providerAcceptedValue,
                            ssdGroup,
                            isDSP: true
                        };
                        timeDataList.push(rowData);
                        blockDataList.push(rowData);

                        if (ssdGroup) {
                            ssdData[ssdGroup].required += providerRequired;
                            ssdData[ssdGroup].accepted += providerAcceptedValue;
                        }

                        remainingRequired -= providerRequired;
                        remainingAccepted -= providerAcceptedValue;
                    });
                });

                currentSSDData = ssdData;
                currentTimeDataList = timeDataList;
                currentBlockDataList = blockDataList;
                currentBsAdjustDataList = buildBsAdjustRows(timeDataList);
                currentTotals = { accepted: totalAccepted, required: totalRequired, proDPAccepted, proDPRequired };

                const now = new Date();
                lastCalculatedTime = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0') + ':' + String(now.getSeconds()).padStart(2, '0');

                // 内容が前回と同じなら再描画しない（クリックやフォーカスが失われるのを防ぐ）
                const signature = JSON.stringify({
                    m: getCycleMode(),
                    d: getSelectedDateText(),
                    s: ssdData,
                    t: timeDataList.map(td => [td.timeMinutes, td.deliveryWindowEndMinutes, td.providerDeliveryWindowEndMinutes, td.ssdGroup, td.cycle, td.serviceType, td.providerName, td.blockLength, td.required, td.accepted, td.isDSP]),
                    bs: currentBsAdjustDataList.map(td => [td.timeMinutes, td.ssdGroup, td.cycle, td.serviceType, td.blockLength]),
                    b: blockDataList.map(td => [td.ssdGroup, td.serviceType, td.blockLength, td.required, td.accepted, td.isDSP]),
                    o: currentTotals
                });

                if (signature === lastRenderSignature && document.getElementById('dsp-main-box')) {
                    const timeEl = document.getElementById('dsp-last-calc-time');
                    if (timeEl) timeEl.textContent = lastCalculatedTime;
                    return;
                }

                lastRenderSignature = signature;
                renderUI();
            } finally {
                isCalculating = false;
            }
        };

        // =====================================================
        // === 設定変更時：Cycleセルだけ in-place 更新
        // =====================================================
        const refreshCycleValues = () => {
            if (!currentSSDData) return;
            if (!document.getElementById('dsp-main-box')) {
                renderUI();
                return;
            }

            const multipliers = getSSDMultipliers();
            const adjustments = getSSDAdjustments();
            const softAdjustments = getSSDSoftAdjustments();
            const overrides = getEffectiveC1C3Overrides();
            const pct = getSoftPct();
            const hardPct = getHardPct();
            const subtract = true;

            let totalReq = 0, totalAcc = 0, totalSoft = 0, totalHard = 0;

            for (let ci = 0; ci < getActiveCycleKeys().length; ci++) {
                const sk = getActiveCycleKeys()[ci];
                const d = currentSSDData[sk];
                const m = getCycleMultiplier(sk, multipliers);
                const adj = adjustments[sk] || 0;
                const softAdj = softAdjustments[sk] || 0;
                const baseAcc = getBaseAccepted(sk, d, overrides);
                const soft = calculateCycleSoft(sk, baseAcc, adj, m, pct, overrides, subtract, softAdj, currentSSDData, multipliers);
                const hard = Math.round(soft * (1 + hardPct / 100));

                const accEl = document.getElementById('cell-acc-' + sk);
                const softEl = document.getElementById('cell-soft-' + sk);
                const hardEl = document.getElementById('cell-hard-' + sk);

                if (accEl) accEl.innerHTML = (sk === 'SSD_C1' || sk === 'SSD_C3') ? '-' : d.accepted + formatAdjustment(adj);
                if (softEl) softEl.textContent = soft;
                if (hardEl) hardEl.textContent = hard;

                totalReq += d.required;
                totalAcc += d.accepted;
                totalSoft += soft;
                totalHard += hard;
            }

            const totalReqEl = document.getElementById('total-req');
            const totalAccEl = document.getElementById('total-acc');
            const totalSoftEl = document.getElementById('total-soft');
            const totalHardEl = document.getElementById('total-hard');

            if (totalReqEl) totalReqEl.textContent = totalReq;
            if (totalAccEl) totalAccEl.textContent = totalAcc;
            if (totalSoftEl) totalSoftEl.textContent = totalSoft;
            if (totalHardEl) totalHardEl.textContent = totalHard;

            const softTotals = calcSoftTotals();
            const softReqEl = document.getElementById('summary-soft-req');
            const softAccEl = document.getElementById('summary-soft-acc');

            if (softReqEl) softReqEl.textContent = softTotals.fromRequired;
            if (softAccEl) softAccEl.textContent = softTotals.fromAccepted;

            const softGapEl = document.getElementById('summary-soft-gap');
            if (softGapEl) {
                const softGap = softTotals.fromAccepted - softTotals.fromRequired;
                softGapEl.textContent = (softGap >= 0 ? '+' : '') + softGap;
                softGapEl.style.color = softGap >= 0 ? '#4CAF50' : '#f44336';
            }

            const pctEl = document.getElementById('pct-label');
            if (pctEl) {
                pctEl.textContent = pct === 0 ? '' : ' ' + (pct > 0 ? '+' : '') + pct + '%';
                pctEl.style.color = pct > 0 ? '#2196F3' : '#f44336';
            }

            const input1B = document.getElementById('c1c3-SSD_C1');
            const input3B = document.getElementById('c1c3-SSD_C3');
            if (input1B) {
                const max1B = getFixedInputMax('SSD_1_B', currentSSDData, multipliers);
                input1B.max = String(max1B);
            }
            if (input3B) {
                const max3B = getFixedInputMax('SSD_3_B', currentSSDData, multipliers);
                input3B.max = String(max3B);
            }
        };

        // === SPR/CVP参照用のファイル入力（パネル再描画で消えないよう body 直下に1つだけ保持）===
        const getSprFileInput = () => {
            let input = document.getElementById('dsp-spr-file-input');
            if (input) return input;

            input = document.createElement('input');
            input.type = 'file';
            input.id = 'dsp-spr-file-input';
            input.accept = '.xlsx,.xls';
            input.style.display = 'none';

            input.addEventListener('change', function () {
                const file = this.files && this.files[0];
                this.value = '';
                sprFileDialogOpen = false;
                if (!file) return;
                const reader = new FileReader();
                reader.onload = function (ev) {
                    if (typeof sprFileProcessor === 'function') sprFileProcessor(ev.target.result, true);
                };
                reader.readAsArrayBuffer(file);
            });
            // ダイアログをキャンセルした場合
            input.addEventListener('cancel', function () { sprFileDialogOpen = false; });

            document.body.appendChild(input);
            return input;
        };

        // === debounce ===
        const debouncedCalculate = (delay = 200) => {
            clearTimeout(debounceTimer);
            debounceTimer = setTimeout(calculateAndDisplay, delay);
        };

        // === Observer ===
        const startObserver = () => {
            observer?.disconnect();
            observer = new MutationObserver((mutations) => {
                if (isFutureRequiredDownloading) return;

                for (let i = 0; i < mutations.length; i++) {
                    const m = mutations[i];
                    const target = m.target;

                    if (m.type === 'childList') {
                        if (target.tagName === 'TBODY' || target.tagName === 'TABLE' || target.closest?.('table')) {
                            debouncedCalculate(300);
                            return;
                        }
                    }

                    if (m.type === 'attributes' && m.attributeName === 'class' && target.tagName === 'LI') {
                        debouncedCalculate(400);
                        return;
                    }
                }
            });

            observer.observe(document.body, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['class']
            });
        };

        // === Excel ===
        const downloadExcel = async () => {
            if (!currentSSDData) {
                alert('データがありません');
                return;
            }
            if (typeof ExcelJS === 'undefined') {
                alert('Cap Set File作成ライブラリを読み込めませんでした。ページを再読み込みしてください。');
                return;
            }

            const multipliers = getSSDMultipliers();
            const adjustments = getSSDAdjustments();
            const softAdjustments = getSSDSoftAdjustments();
            const overrides = getEffectiveC1C3Overrides();
            const pct = getSoftPct();
            const hardPct = getHardPct();
            const subtract = true;

            try {
                const workbook = new ExcelJS.Workbook();
                workbook.creator = 'SchedulingUI';
                workbook.subject = CAP_SET_TEMPLATE_URL;

                const worksheet = workbook.addWorksheet('Sheet1');
                worksheet.addRow(['Station', 'Cycle', 'Soft Caps', 'Hard Caps', 'reason']);
                const templateFont = { name: '游ゴシック', size: 11, color: { argb: 'FF000000' } };
                const stationCode = getStationCodeFromSelectorTitle();

                // SSD_C1 / SSD_C3 は出力しない
                for (const ssd of getActivePrimaryCycleKeys()) {
                    const d = currentSSDData[ssd];
                    const m = getCycleMultiplier(ssd, multipliers);
                    const adj = adjustments[ssd] || 0;
                    const softAdj = softAdjustments[ssd] || 0;
                    const baseAcc = getBaseAccepted(ssd, d, overrides);
                    const soft = calculateCycleSoft(ssd, baseAcc, adj, m, pct, overrides, subtract, softAdj, currentSSDData, multipliers);

                    const row = worksheet.addRow([
                        stationCode,
                        ssdLabel(ssd),
                        soft,
                        Math.round(soft * (1 + hardPct / 100)),
                        ''
                    ]);
                    for (let column = 1; column <= 5; column++) {
                        row.getCell(column).font = { ...templateFont };
                    }
                }

                // ヘッダーはテンプレートと同じ黄色背景・黒太字
                for (let column = 1; column <= 5; column++) {
                    const cell = worksheet.getCell(1, column);
                    cell.font = { ...templateFont, bold: true };
                    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
                }

                // テンプレートの入力上の注意事項をF列へ保持
                CAP_SET_NOTES.forEach((note, index) => {
                    const cell = worksheet.getCell(index + 1, 6);
                    cell.value = note;
                    cell.font = {
                        ...templateFont,
                        bold: true,
                        color: { argb: index >= 4 ? 'FFFF0000' : 'FF000000' }
                    };
                });

                // プルダウン候補はテンプレートと同じ非表示Sheet2へ保持
                const listSheet = workbook.addWorksheet('Sheet2');
                CAP_SET_CYCLE_OPTIONS.forEach((value, index) => {
                    const cell = listSheet.getCell(index + 1, 1);
                    cell.value = value;
                    cell.font = { ...templateFont };
                });
                CAP_SET_REASON_OPTIONS.forEach((value, index) => {
                    const cell = listSheet.getCell(index + 1, 2);
                    cell.value = value;
                    cell.font = { ...templateFont };
                });
                listSheet.state = 'hidden';

                const allCycleFormula = `Sheet2!$A$1:$A$${CAP_SET_CYCLE_OPTIONS.length}`;
                const tierCycleFormula = 'Sheet2!$A$1:$A$12';
                const reasonFormula = `Sheet2!$B$1:$B$${CAP_SET_REASON_OPTIONS.length}`;
                for (let rowNumber = 2; rowNumber <= 101; rowNumber++) {
                    const cycleFormula = rowNumber <= 30
                        ? allCycleFormula
                        : rowNumber <= 99
                            ? tierCycleFormula
                            : '"SSD_1"';
                    worksheet.getCell(rowNumber, 2).dataValidation = {
                        type: 'list',
                        allowBlank: true,
                        formulae: [cycleFormula],
                        showInputMessage: true,
                        showErrorMessage: true
                    };
                    worksheet.getCell(rowNumber, 5).dataValidation = {
                        type: 'list',
                        allowBlank: true,
                        formulae: [reasonFormula],
                        showInputMessage: true,
                        showErrorMessage: false
                    };
                }

                worksheet.columns = [
                    { width: 8.43 },
                    { width: 8.43 },
                    { width: 9.75 },
                    { width: 10.83203125 },
                    { width: 42 },
                    { width: 8.43 }
                ];
                worksheet.getColumn(3).numFmt = '0';
                worksheet.getColumn(4).numFmt = '0';

                const buffer = await workbook.xlsx.writeBuffer();
                const blob = new Blob(
                    [buffer],
                    { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }
                );
                const fileName = 'SSD_caps_' + getDateForFileName() + '.xlsx';
                const url = URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.href = url;
                link.download = fileName;
                link.style.display = 'none';
                document.body.appendChild(link);
                link.click();
                link.remove();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
                showDownloadNotification(fileName);
            } catch (error) {
                console.error('[DSP Counter] Cap Set File作成エラー', error);
                alert('Cap Set Fileの作成に失敗しました: ' + error.message);
            }
        };

        // isRunning: 取得中かどうか / source: 取得を開始したボタン ('week' | 'fill')
        // 「取得中」のラベルは起動元のボタンにのみ表示し、他は無効化のみ
        const setFutureDownloadButtonState = (isRunning, source = futureDownloadSource) => {
            const apply = (btn, label, runningLabel) => {
                if (!btn) return;
                btn.disabled = isRunning;
                btn.textContent = isRunning && runningLabel ? runningLabel : label;
                btn.style.opacity = isRunning ? '0.7' : '1';
                btn.style.cursor = isRunning ? 'default' : 'pointer';
            };

            apply(document.getElementById('dl-future-req-btn'), '1W', source === 'week' ? '取得中' : null);
            apply(document.getElementById('dl-fill-btn'), 'Fill', source === 'fill' ? (fillProgressLabel || '取得中') : null);
            apply(document.getElementById('dl-1d-btn'), '1D', null);
        };

        // Fill取得の進捗をボタンに表示（例: 3/14）
        const setFillProgress = (current, total) => {
            fillProgressLabel = current && total ? current + '/' + total : '';
            setFutureDownloadButtonState(true, 'fill');
        };

        const downloadOneDayExcel = () => {
            if (!currentSSDData || !currentTimeDataList.length) {
                alert('データがありません');
                return;
            }

            const selectedText = getSelectedDateText();
            const baseDate = resolveBaseDateFromSelectedTab(selectedText);

            const exportRows = [];
            currentTimeDataList.forEach(td => {
                const timeParts = getTimeParts(td.timeMinutes);
                exportRows.push([
                    formatYMD(baseDate),
                    formatExportServiceType(td.serviceType),
                    td.blockLength === '' || td.blockLength === undefined ? '' : Number(td.blockLength),
                    timeParts.start,
                    timeParts.minute,
                    td.required,
                    td.accepted
                ]);
            });

            if (exportRows.length === 0) {
                alert('データが取得できませんでした');
                return;
            }

            exportRows.sort((a, b) => {
                if (a[3] !== b[3]) return Number(a[3]) - Number(b[3]);
                return Number(a[4]) - Number(b[4]);
            });

            const wsData = [
                ['Target Date', 'Service Type', 'Length', 'Start', 'Time', '必須', '受諾済み'],
                ...exportRows
            ];

            const wb = XLSX.utils.book_new();
            const ws = XLSX.utils.aoa_to_sheet(wsData);
            ws['!cols'] = [
                { wch: 14 },
                { wch: 28 },
                { wch: 8 },
                { wch: 8 },
                { wch: 8 },
                { wch: 10 },
                { wch: 10 }
            ];
            XLSX.utils.book_append_sheet(wb, ws, '1D_Required_Detail');

            const fileName = 'SSD_required_1D_' + formatFileYMD(baseDate) + '.xlsx';
            XLSX.writeFile(wb, fileName);
            showDownloadNotification(fileName);
        };

        // === CVP(Adjust) 出力 ===
        // Adjust（dsp-time-req-adjust の delta≠0）が入っている Block だけを CVP 形式で出力する。
        // 必須台数は adjust 後の値（buildBlockMatrix と同じ Math.max(0, 必須+delta)）。
        const downloadCvpAdjustCsv = () => {
            // 1W / Fill の日付タブ巡回中は別日のデータを掴むので出力しない
            if (isFutureRequiredDownloading) return;
            if (!currentSSDData || !currentTimeDataList.length) {
                alert('データがありません');
                return;
            }

            const adjust = getTimeReqAdjust();        // delta=0 は normalize で落ちている
            const adjustRows = getAdjustTimeDataList();
            const adjKeyMap = buildTimeAdjKeyMap(adjustRows);   // td 参照 → 行キー
            const rows = sortTimeDataForPanel(adjustRows); // 画面『開始時刻別』と同じ並び

            const selectedText = getSelectedDateText();
            const baseDate = resolveBaseDateFromSelectedTab(selectedText);
            const targetDate = formatYMD(baseDate);
            const nodeCode = getStationCodeFromSelectorTitle();

            const exportRows = [];
            const suspect = []; // Cycle / Block Length が CVP 形式として不完全な行
            rows.forEach(td => {
                const delta = adjust[adjKeyMap.get(td)] || 0;
                if (delta === 0) return; // 行の除外条件はこれだけ（Adjust 後が 0 台の行も出力する）
                const req = Math.max(0, (td.required || 0) + delta);
                const timeParts = getTimeParts(td.timeMinutes);
                const cycle = 'CYCLE_1';
                const len = (td.blockLength === '' || td.blockLength === undefined || td.blockLength === null)
                    ? '' : Number(td.blockLength);
                exportRows.push([
                    targetDate,
                    nodeCode,
                    formatExportServiceType(td.serviceType),
                    cycle,
                    timeParts.start,
                    timeParts.minute,
                    len,
                    req
                ]);
                const validCycle = cycle === 'CYCLE_1';
                if (!validCycle || len === '') {
                    suspect.push(minutesToHHMM(td.timeMinutes) + ' / Cycle ' + (cycle || '(空)') +
                        ' / Length ' + (len === '' ? '(空)' : len));
                }
            });

            if (exportRows.length === 0) {
                alert('Adjust された Block がありません。\n右パネルの Adjust に±台数を入力してから押してください。');
                return;
            }
            if (suspect.length) {
                alert('次の行は Cycle または Block Length が CVP 形式として不完全です。\n出力後にExcelを確認してください。\n\n' + suspect.join('\n'));
            }

            const wsData = [
                ['Target Date', 'Node', 'Service Type', 'Cycle', 'Start', 'Time', 'Block Length', 'Required Number of Drivers'],
                ...exportRows
            ];

            const wb = XLSX.utils.book_new();
            const ws = XLSX.utils.aoa_to_sheet(wsData);
            ws['!cols'] = [
                { wch: 14 },
                { wch: 10 },
                { wch: 28 },
                { wch: 12 },
                { wch: 8 },
                { wch: 8 },
                { wch: 14 },
                { wch: 28 }
            ];
            XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');

            const fileName = 'SSD_cvp_adjust_' + formatFileYMD(baseDate) + '.csv';
            XLSX.writeFile(wb, fileName, { bookType: 'csv' });
            showDownloadNotification(fileName);
        };

        // Adjustの正の追加分だけをCVP形式で出力する
        const downloadCvpAdditionalCsv = () => {
            if (isFutureRequiredDownloading) return;
            if (!currentSSDData || !currentTimeDataList.length) {
                alert('データがありません');
                return;
            }

            const adjust = getTimeReqAdjust();
            const adjustRows = getAdjustTimeDataList();
            const adjKeyMap = buildTimeAdjKeyMap(adjustRows);
            const rows = sortTimeDataForPanel(adjustRows);
            const baseDate = resolveBaseDateFromSelectedTab(getSelectedDateText());
            const targetDate = formatYMD(baseDate);
            const nodeCode = getStationCodeFromSelectorTitle();
            const exportRows = [];
            const suspect = [];

            rows.forEach(td => {
                const delta = normalizeTimeAdjDelta(adjust[adjKeyMap.get(td)]);
                if (delta <= 0) return;

                const timeParts = getTimeParts(td.timeMinutes);
                const cycle = 'CYCLE_1';
                const len = (td.blockLength === '' || td.blockLength === undefined || td.blockLength === null)
                    ? '' : Number(td.blockLength);
                exportRows.push([
                    targetDate,
                    nodeCode,
                    formatExportServiceType(td.serviceType),
                    cycle,
                    timeParts.start,
                    timeParts.minute,
                    len,
                    delta
                ]);

                const validCycle = cycle === 'CYCLE_1';
                if (!validCycle || len === '') {
                    suspect.push(minutesToHHMM(td.timeMinutes) + ' / Cycle ' + (cycle || '(空)') +
                        ' / Length ' + (len === '' ? '(空)' : len));
                }
            });

            if (exportRows.length === 0) {
                alert('正の追加分がありません。\n右パネルのAdjustに1以上の値を入力してから押してください。');
                return;
            }
            if (suspect.length) {
                alert('次の行はCycleまたはBlock LengthがCVP形式として不完全です。\n出力後にExcelを確認してください。\n\n' + suspect.join('\n'));
            }

            const wsData = [
                ['Target Date', 'Node', 'Service Type', 'Cycle', 'Start', 'Time', 'Block Length', 'Required Number of Drivers'],
                ...exportRows
            ];
            const wb = XLSX.utils.book_new();
            const ws = XLSX.utils.aoa_to_sheet(wsData);
            ws['!cols'] = [
                { wch: 14 }, { wch: 10 }, { wch: 28 }, { wch: 12 },
                { wch: 8 }, { wch: 8 }, { wch: 14 }, { wch: 28 }
            ];
            XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');

            const fileName = 'SSD_cvp_additional_' + formatFileYMD(baseDate) + '.csv';
            XLSX.writeFile(wb, fileName, { bookType: 'csv' });
            showDownloadNotification(fileName);
        };
        // === /CVP(Adjust) 出力 ===

        const downloadFutureRequiredExcel = async () => {
            if (isFutureRequiredDownloading) return;
            if (!currentSSDData) {
                alert('データがありません');
                return;
            }

            const initialTabs = getDateTabs();
            const originalIndex = getSelectedDateIndex(initialTabs);

            if (originalIndex < 0) {
                alert('選択中の日付タブが見つかりません');
                return;
            }

            const originalTabEl = initialTabs[originalIndex] || null;
            const originalSelectedText = originalTabEl?.querySelector('.dateText')?.textContent?.trim() || '';

            const baseDate = resolveBaseDateFromSelectedTab(originalSelectedText);

                const exportRows = [];

            isFutureRequiredDownloading = true;
            futureDownloadSource = 'week';
            setFutureDownloadButtonState(true);

            try {
                for (let offset = FUTURE_REQUIRED_START_OFFSET; offset < FUTURE_REQUIRED_START_OFFSET + FUTURE_REQUIRED_DAYS; offset++) {
                    const targetDate = new Date(baseDate);
                    targetDate.setDate(baseDate.getDate() + offset);

                    const targetTab = findDateTabByDate(targetDate);
                    if (!targetTab) break;

                    const displayText = await clickDateTabByDateAndWait(targetDate);

                    currentTimeDataList.forEach(td => {
                        const timeParts = getTimeParts(td.timeMinutes);
                        exportRows.push([
                            formatYMD(targetDate),
                            formatExportServiceType(td.serviceType),
                            td.blockLength === '' || td.blockLength === undefined ? '' : Number(td.blockLength),
                            timeParts.start,
                            timeParts.minute,
                            td.required,
                            td.accepted
                        ]);
                    });
                }

                if (exportRows.length === 0) {
                    alert('未来日付のタブが取得できませんでした');
                    return;
                }

                exportRows.sort((a, b) => {
                    if (a[0] !== b[0]) return a[0].localeCompare(b[0]);
                    if (a[3] !== b[3]) return Number(a[3]) - Number(b[3]);
                    return Number(a[4]) - Number(b[4]);
                });

                const wsData = [
                    ['Target Date', 'Service Type', 'Length', 'Start', 'Time', '必須', '受諾済み'],
                    ...exportRows
                ];

                const wb = XLSX.utils.book_new();
                const ws = XLSX.utils.aoa_to_sheet(wsData);

                ws['!cols'] = [
                    { wch: 14 },
                    { wch: 28 },
                    { wch: 8 },
                    { wch: 8 },
                    { wch: 8 },
                    { wch: 10 },
                    { wch: 10 }
                ];

                XLSX.utils.book_append_sheet(wb, ws, '1W_Required_Detail');

                const firstDate = new Date(baseDate);
                firstDate.setDate(baseDate.getDate() + FUTURE_REQUIRED_START_OFFSET);

                const fileName = 'SSD_required_matrix_' + formatFileYMD(firstDate) + '.xlsx';
                XLSX.writeFile(wb, fileName);
                showDownloadNotification(fileName);

            } catch (err) {
                console.error('[DSP Counter] future required export error', err);
                alert('未来1週間ダウンロードでエラー: ' + err.message);
            } finally {
                try {
                    const restored = await restoreDateTab(baseDate, originalTabEl);
                    if (!restored) {
                        alert('元の日付（' + formatYMD(baseDate) + '）に戻せませんでした。\n'
                            + 'お手数ですが手動で日付タブを選択してください。');
                    }
                } catch (restoreErr) {
                    console.warn('[DSP Counter] 元の日付への復帰に失敗', restoreErr);
                }

                isFutureRequiredDownloading = false;
                futureDownloadSource = null;
                setFutureDownloadButtonState(false);
            }
        };

        // Fillダウンロードの日数入力ダイアログ
        // 取得日数を resolve / キャンセル時は null を resolve
        const askFillDays = () => new Promise(resolve => {
            document.getElementById('dsp-filldays-modal')?.remove();

            const overlay = document.createElement('div');
            overlay.id = 'dsp-filldays-modal';
            overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:2147483647;display:flex;align-items:center;justify-content:center;font-family:Arial,sans-serif;';

            const panel = document.createElement('div');
            panel.style.cssText = 'background:#fff;border-radius:8px;padding:16px 18px;min-width:320px;box-shadow:0 6px 24px rgba(0,0,0,0.3);box-sizing:border-box;';

            const current = getFillDays();
            const presets = [3, 7, 14, 21, 28];

            panel.innerHTML =
                '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px;">' +
                '<div style="font-size:14px;font-weight:bold;color:#F57C00;">Fillサマリー 取得日数</div>' +
                '<button id="fd-close" style="background:none;border:none;font-size:18px;color:#999;cursor:pointer;line-height:1;">×</button>' +
                '</div>' +
                '<div style="font-size:10px;color:#777;margin-bottom:12px;">選択中の日付を1日目として、指定した日数分を取得します（' + FILL_DAYS_MIN + '〜' + FILL_DAYS_MAX + '日）。</div>' +
                '<div style="display:flex;align-items:center;gap:8px;">' +
                '<input type="number" id="fd-days" value="' + current + '" min="' + FILL_DAYS_MIN + '" max="' + FILL_DAYS_MAX + '" step="1"' +
                ' style="width:90px;padding:7px;border:2px solid #FF9800;border-radius:4px;text-align:center;font-size:16px;font-weight:bold;box-sizing:border-box;" />' +
                '<span style="font-size:13px;font-weight:bold;color:#555;">日分</span>' +
                '</div>' +
                '<div style="display:flex;gap:4px;margin-top:8px;">' +
                presets.map(p => '<button class="fd-preset" data-days="' + p + '" style="flex:1;padding:5px 4px;background:#fff;color:#F57C00;border:1px solid #FFCC80;border-radius:4px;cursor:pointer;font-size:11px;font-weight:bold;white-space:nowrap;">' + p + '日</button>').join('') +
                '</div>' +
                '<div id="fd-msg" style="font-size:10px;color:#f44336;margin-top:8px;min-height:14px;"></div>' +
                '<div style="display:flex;gap:6px;margin-top:6px;padding-top:10px;border-top:1px solid #eee;">' +
                '<button id="fd-ok" style="flex:3;padding:7px;background:#FF9800;color:#fff;border:none;border-radius:5px;cursor:pointer;font-size:12px;font-weight:bold;">取得開始</button>' +
                '<button id="fd-cancel" style="flex:2;padding:7px;background:#fff;color:#666;border:1px solid #ccc;border-radius:5px;cursor:pointer;font-size:12px;">キャンセル</button>' +
                '</div>';

            overlay.appendChild(panel);
            document.body.appendChild(overlay);

            const inputEl = panel.querySelector('#fd-days');
            const msgEl = panel.querySelector('#fd-msg');

            let settled = false;
            const finish = (value) => {
                if (settled) return;
                settled = true;
                document.removeEventListener('keydown', onKeyDown, true);
                overlay.remove();
                resolve(value);
            };

            const submit = () => {
                const n = parseInt(inputEl.value, 10);
                if (isNaN(n) || n < FILL_DAYS_MIN || n > FILL_DAYS_MAX) {
                    msgEl.textContent = FILL_DAYS_MIN + '〜' + FILL_DAYS_MAX + ' の範囲で入力してください。';
                    inputEl.focus();
                    inputEl.select();
                    return;
                }
                saveFillDays(n);
                finish(n);
            };

            const onKeyDown = (e) => {
                if (e.key === 'Escape') {
                    e.stopPropagation();
                    finish(null);
                } else if (e.key === 'Enter') {
                    e.stopPropagation();
                    submit();
                }
            };
            document.addEventListener('keydown', onKeyDown, true);

            panel.querySelectorAll('.fd-preset').forEach(btn => {
                btn.addEventListener('click', () => {
                    inputEl.value = btn.dataset.days;
                    msgEl.textContent = '';
                    inputEl.focus();
                });
            });

            panel.querySelector('#fd-ok')?.addEventListener('click', submit);
            panel.querySelector('#fd-cancel')?.addEventListener('click', () => finish(null));
            panel.querySelector('#fd-close')?.addEventListener('click', () => finish(null));
            // 背景クリックで閉じる（パネル内クリックは無視）
            overlay.addEventListener('click', (e) => { if (e.target === overlay) finish(null); });

            inputEl.focus();
            inputEl.select();
        });

        // 選択中の日付を起点に days 日分のサマリー（必須合計 / 受諾済み / Gap / Fill Rate / Van・Car比率）を
        // 日付を列に並べたマトリクス形式で出力
        const downloadFillSummaryExcel = async (dayCount) => {
            if (isFutureRequiredDownloading) return;
            if (!currentSSDData) {
                alert('データがありません');
                return;
            }

            const totalDays = Math.min(FILL_DAYS_MAX, Math.max(FILL_DAYS_MIN, parseInt(dayCount, 10) || FILL_DAYS_DEFAULT));

            const initialTabs = getDateTabs();
            const originalIndex = getSelectedDateIndex(initialTabs);
            if (originalIndex < 0) {
                alert('選択中の日付タブが見つかりません');
                return;
            }

            const originalTabEl = initialTabs[originalIndex] || null;
            const originalSelectedText = originalTabEl?.querySelector('.dateText')?.textContent?.trim() || '';
            const baseDate = resolveBaseDateFromSelectedTab(originalSelectedText);

            const days = [];

            isFutureRequiredDownloading = true;
            futureDownloadSource = 'fill';
            setFutureDownloadButtonState(true);

            try {
                for (let offset = 0; offset < totalDays; offset++) {
                    const targetDate = new Date(baseDate);
                    targetDate.setDate(baseDate.getDate() + offset);

                    // タブが無い日（表示範囲外）に到達したらそこで打ち切る
                    if (!findDateTabByDate(targetDate)) break;

                    setFillProgress(days.length + 1, totalDays);
                    await clickDateTabByDateAndWait(targetDate);

                    const vc = calcVanCarCounts(currentTimeDataList);
                    const req = currentTotals.required || 0;
                    const acc = currentTotals.accepted || 0;

                    // Van / Car は比率（分母は Van + Car の合計。パネル表示と同じ）
                    const vcReq = vc.vanReq + vc.carReq;
                    const vcAcc = vc.vanAcc + vc.carAcc;

                    days.push({
                        label: (targetDate.getMonth() + 1) + '/' + targetDate.getDate(),
                        required: req,
                        accepted: acc,
                        gap: acc - req,
                        fillRate: req > 0 ? acc / req : null,
                        vanReqRatio: vcReq > 0 ? vc.vanReq / vcReq : null,
                        carReqRatio: vcReq > 0 ? vc.carReq / vcReq : null,
                        vanAccRatio: vcAcc > 0 ? vc.vanAcc / vcAcc : null,
                        carAccRatio: vcAcc > 0 ? vc.carAcc / vcAcc : null
                    });
                }

                if (days.length === 0) {
                    alert('日付タブが取得できませんでした');
                    return;
                }

                const row = (label, pick) => [label, ...days.map(d => {
                    const v = pick(d);
                    return v === null || v === undefined ? '' : v;
                })];
                const wsData = [
                    ['', ...days.map(d => d.label)],
                    row('必須合計', d => d.required),
                    row('受諾済み', d => d.accepted),
                    row('Gap', d => d.gap),
                    row('Fill Rate', d => d.fillRate),
                    row('必須 Van', d => d.vanReqRatio),
                    row('必須 Car', d => d.carReqRatio),
                    row('受諾 Van', d => d.vanAccRatio),
                    row('受諾 Car', d => d.carAccRatio)
                ];

                const wb = XLSX.utils.book_new();
                const ws = XLSX.utils.aoa_to_sheet(wsData);

                ws['!cols'] = [{ wch: 12 }, ...days.map(() => ({ wch: 10 }))];

                // Fill Rate（5行目）と Van / Car 比率（6〜9行目）をパーセント表示にする
                [4, 5, 6, 7, 8].forEach(r => {
                    for (let c = 1; c <= days.length; c++) {
                        const addr = XLSX.utils.encode_cell({ r, c });
                        if (ws[addr] && typeof ws[addr].v === 'number') ws[addr].z = '0.0%';
                    }
                });

                XLSX.utils.book_append_sheet(wb, ws, 'Fill_Summary');

                const fileName = 'SSD_fill_summary_' + formatFileYMD(baseDate) + '_' + days.length + 'd.xlsx';
                XLSX.writeFile(wb, fileName);
                showDownloadNotification(fileName);

                if (days.length < totalDays) {
                    alert(totalDays + '日分を指定しましたが、日付タブが ' + days.length + '日分しか見つかりませんでした。\n'
                        + days.length + '日分で出力しています。');
                }

            } catch (err) {
                console.error('[DSP Counter] fill summary export error', err);
                alert('Fillダウンロードでエラー: ' + err.message);
            } finally {
                try {
                    fillProgressLabel = '復帰中';
                    setFutureDownloadButtonState(true, 'fill');
                    const restored = await restoreDateTab(baseDate, originalTabEl);
                    if (!restored) {
                        alert('元の日付（' + formatYMD(baseDate) + '）に戻せませんでした。\n'
                            + 'お手数ですが手動で日付タブを選択してください。');
                    }
                } catch (restoreErr) {
                    console.warn('[DSP Counter] 元の日付への復帰に失敗', restoreErr);
                }

                isFutureRequiredDownloading = false;
                futureDownloadSource = null;
                fillProgressLabel = '';
                setFutureDownloadButtonState(false);
            }
        };

        // ボタン押下 → 日数入力ポップアップ → 取得開始
        const startFillSummaryDownload = async () => {
            if (isFutureRequiredDownloading) return;
            const dayCount = await askFillDays();
            if (dayCount === null) return;
            await downloadFillSummaryExcel(dayCount);
        };

        // 画面中央に表示。復帰中オーバーレイ（青）は重ならないよう下にずらしてある
        const showDownloadNotification = (fileName) => {
            const n = document.createElement('div');
            n.style.cssText = 'position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);padding:20px 30px;background:#4CAF50;color:white;border-radius:8px;box-shadow:0 4px 20px rgba(0,0,0,0.3);z-index:10001;font-size:16px;text-align:center;';
            n.innerHTML = '<div style="font-size:24px;margin-bottom:10px;">&#10003;</div><div style="font-weight:bold;">' + fileName + '</div>';
            document.body.appendChild(n);
            setTimeout(() => {
                n.style.opacity = '0';
                n.style.transition = 'opacity 0.3s';
                setTimeout(() => n.remove(), 300);
            }, 1500);
        };

        const showError = (message) => {
            document.getElementById('dsp-main-box')?.remove();
            const box = document.createElement('div');
            box.id = 'dsp-main-box';
            box.style.cssText = 'position:fixed;bottom:20px;right:5px;padding:15px 20px;background:#fff;border:2px solid #f44336;border-radius:8px;box-shadow:0 2px 10px rgba(0,0,0,0.1);z-index:9999;font-size:14px;width:400px;';
            box.innerHTML = '<div style="font-weight:bold;color:#f44336;">エラー</div><div style="margin-top:5px;">' + message + '</div>';
            document.body.appendChild(box);
        };

        const formatAdjustment = (adj) => {
            if (adj === 0) return '';
            return '<span style="color:#f44336;font-weight:bold;margin-left:2px;">' + (adj > 0 ? '+' : '') + adj + '</span>';
        };

        const sectionTitle = (text, color) => '<div style="display:flex;align-items:center;font-weight:bold;color:' + color + ';padding:4px 2px;margin-bottom:6px;font-size:13px;border-bottom:1px solid #eee;">' + text + '</div>';

        // Soft合計を2種類計算
        const calcSoftTotals = () => {
            if (!currentSSDData) return { fromRequired: 0, fromAccepted: 0 };

            const multipliers = getSSDMultipliers();
            const adjustments = getSSDAdjustments();
            const softAdjustments = getSSDSoftAdjustments();
            const overrides = getEffectiveC1C3Overrides();
            const pct = getSoftPct();
            const subtract = true;

            let fromRequired = 0;
            let fromAccepted = 0;

            for (let i = 0; i < getActiveCycleKeys().length; i++) {
                const sk = getActiveCycleKeys()[i];
                const d = currentSSDData[sk];
                const m = getCycleMultiplier(sk, multipliers);
                const adj = adjustments[sk] || 0;
                const softAdj = softAdjustments[sk] || 0;
                const baseAcc = getBaseAccepted(sk, d, overrides);
                // fromRequired: 必須 × SPR（SSD_C1/C3は除外）
                if (sk !== 'SSD_C1' && sk !== 'SSD_C3') {
                    fromRequired += Math.round(d.required * m);
                }
                fromAccepted += calculateCycleSoft(sk, baseAcc, adj, m, pct, overrides, subtract, softAdj, currentSSDData, multipliers);
            }

            return { fromRequired, fromAccepted };
        };

        // =====================================================
        // === SSD時間帯設定モーダル
        // =====================================================
        const openTimeRangeSettings = () => {
            document.getElementById('dsp-timerange-modal')?.remove();

            const mode = getCycleMode();
            const isEight = mode === '8';
            const order = isEight ? SSDF_LIST : SSD_TIME_RANGE_ORDER;
            const defaults = isEight
                ? Object.fromEntries(SSDF_TIME_RANGES.map(r => [r.key, { min: r.min, max: r.max }]))
                : SSD_TIME_RANGE_DEFAULTS;
            const cfg = isEight ? defaults : getSSDTimeRangeConfig();
            const labels = getSSDLabels();
            const boundaryGroups = isEight
                ? SSDF_TIME_RANGES.slice(0, -1).map((r, i) => [r.key + '.max', SSDF_TIME_RANGES[i + 1].key + '.min'])
                : SSD_TIME_BOUNDARY_GROUPS;

            // fieldId → 境界グループ番号
            const groupOf = {};
            boundaryGroups.forEach((g, gi) => g.forEach(fid => { groupOf[fid] = gi; }));

            const overlay = document.createElement('div');
            overlay.id = 'dsp-timerange-modal';
            overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:2147483647;display:flex;align-items:center;justify-content:center;font-family:Arial,sans-serif;';

            const GRID_COLS = 'display:grid;grid-template-columns:130px 96px 12px 96px;gap:8px;align-items:center;';

            let rowsHtml = '';
            order.forEach(k => {
                const r = cfg[k];
                const isC = !isEight && (k === 'SSD_C1' || k === 'SSD_C3');
                const isLast = isEight ? r.max === 1440 : r.max === null;
                const fieldDisabled = isEight ? ' disabled' : '';
                rowsHtml +=
                    '<div style="' + GRID_COLS + 'padding:3px 0;' + (isC ? 'background:#fafafa;' : '') + '">' +
                    '<input type="text" id="tr-' + k + '-name" value="' + escapeHtml(labels[k]) + '" maxlength="40" placeholder="' + k + '"' + fieldDisabled +
                    ' style="width:100%;padding:3px;border:1px solid ' + (isC ? '#ddd' : '#90CAF9') + ';border-radius:4px;text-align:center;font-size:11px;font-weight:bold;box-sizing:border-box;color:' + (isC ? '#888' : '#1565C0') + ';" />' +
                    '<input type="time" id="tr-' + k + '-min" value="' + minutesToHHMM(r.min) + '"' + fieldDisabled +
                    ' style="width:100%;padding:3px;border:1px solid #ccc;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;" />' +
                    '<span style="font-size:11px;color:#888;text-align:center;">～</span>' +
                    (isLast
                        ? '<input type="text" id="tr-' + k + '-max" value="' + (isEight ? '24:00' : '以降') + '" disabled' +
                        ' style="width:100%;padding:3px;border:1px solid #eee;border-radius:4px;text-align:center;font-size:12px;color:#999;background:#f5f5f5;box-sizing:border-box;" />'
                        : '<input type="time" id="tr-' + k + '-max" value="' + minutesToHHMM(r.max) + '"' + fieldDisabled +
                        ' style="width:100%;padding:3px;border:1px solid #ccc;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;" />') +
                    '</div>';
            });

            const panel = document.createElement('div');
            panel.style.cssText = 'background:#fff;border-radius:8px;padding:16px 18px;min-width:440px;max-height:88vh;overflow-y:auto;box-shadow:0 6px 24px rgba(0,0,0,0.3);box-sizing:border-box;';
            panel.innerHTML =
                '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px;">' +
                '<div style="font-size:14px;font-weight:bold;color:#2e7d32;">Cycle設定（名称・時間帯）</div>' +
                '<button id="tr-close" style="background:none;border:none;font-size:18px;color:#999;cursor:pointer;line-height:1;">×</button>' +
                '</div>' +
                '<div style="display:flex;align-items:center;gap:8px;margin:8px 0 10px;padding:8px;background:#f1f8e9;border-radius:5px;">' +
                '<span style="font-size:11px;font-weight:bold;color:#2e7d32;">Sector</span>' +
                '<select id="tr-cycle-mode" style="flex:1;padding:5px;border:1px solid #a5d6a7;border-radius:4px;font-size:12px;background:#fff;">' +
                '<option value="6"' + (mode === '6' ? ' selected' : '') + '>6 Sector</option>' +
                '<option value="8"' + (mode === '8' ? ' selected' : '') + '>8 Sector</option>' +
                '</select></div>' +
                '<div style="font-size:10px;color:#777;margin-bottom:10px;">' +
                (isEight
                    ? 'Knockoutモデルの <strong>deliveryWindowEnd</strong> が <strong>開始 ≦ 時刻 &lt; 終了</strong> の範囲に入るSSDFへ集計されます。'
                    : '開始時刻が <strong>開始 ≦ 時刻 &lt; 終了</strong> の範囲に入るSSDへ集計されます。名称は画面表示とExcelのCycle列に反映されます。') +
                '</div>' +
                '<div style="' + GRID_COLS + 'font-size:10px;font-weight:bold;color:#666;padding-bottom:4px;border-bottom:1px solid #eee;">' +
                '<span style="text-align:center;">名称</span><span style="text-align:center;">' + (isEight ? '配達Window終了' : '開始') + '</span><span></span><span style="text-align:center;">終了</span>' +
                '</div>' +
                rowsHtml +
                '<label style="display:' + (isEight ? 'none' : 'flex') + ';align-items:center;gap:6px;margin-top:10px;font-size:11px;color:#555;cursor:pointer;">' +
                '<input type="checkbox" id="tr-link" checked />隣接する境界を連動させる（推奨）' +
                '</label>' +
                '<div style="margin-top:12px;padding-top:10px;border-top:1px solid #eee;">' +
                '<div style="display:flex;align-items:center;gap:8px;">' +
                '<span style="font-size:12px;font-weight:bold;color:#c62828;white-space:nowrap;">Yard capacity</span>' +
                '<input type="number" id="tr-yard-cap" value="' + getYardCapacity() + '" min="' + YARD_CAPACITY_MIN + '" max="' + YARD_CAPACITY_MAX + '" step="1"' +
                ' style="width:80px;padding:5px;border:2px solid #ef9a9a;border-radius:4px;text-align:center;font-size:14px;font-weight:bold;box-sizing:border-box;color:#c62828;" />' +
                '</div>' +
                '<div style="font-size:10px;color:#777;margin-top:5px;">右パネルの開始時刻別で、同一開始時刻の必須合計がこの値を<strong>超えた</strong>行を赤くハイライトします。</div>' +
                '</div>' +
                '<div id="tr-msg" style="font-size:10px;color:#f44336;margin-top:8px;min-height:14px;"></div>' +
                '<div style="display:flex;gap:6px;margin-top:10px;padding-top:10px;border-top:1px solid #eee;">' +
                '<button id="tr-save" style="flex:3;padding:7px;background:#4CAF50;color:#fff;border:none;border-radius:5px;cursor:pointer;font-size:12px;font-weight:bold;">保存して再計算</button>' +
                '<button id="tr-reset" style="flex:2;padding:7px;background:#fff;color:#666;border:1px solid #ccc;border-radius:5px;cursor:pointer;font-size:12px;">初期値に戻す</button>' +
                '</div>' +
                '<div style="margin-top:12px;padding-top:10px;border-top:1px solid #eee;">' +
                '<a href="' + escapeHtml(isEight ? SPR_TEMPLATE_8_URL : SPR_TEMPLATE_URL) + '" target="_blank" rel="noopener noreferrer"' +
                ' style="display:flex;align-items:center;justify-content:center;gap:6px;padding:7px;' +
                'background:#fff;color:#00897B;border:1px solid #80CBC4;border-radius:5px;' +
                'text-decoration:none;font-size:12px;font-weight:bold;box-sizing:border-box;">' +
                '<span style="font-size:13px;">&#11015;</span>' +
                '<span>' + escapeHtml(isEight ? SPR_TEMPLATE_8_NAME : SPR_TEMPLATE_NAME) + ' テンプレート</span>' +
                '</a>' +
                '<div style="font-size:10px;color:#777;margin-top:5px;">SPR/CVP参照で読み込むファイルのテンプレートです。クリックするとダウンロードが始まります。</div>' +
                '</div>';

            overlay.appendChild(panel);
            document.body.appendChild(overlay);

            const msgEl = panel.querySelector('#tr-msg');
            const linkEl = panel.querySelector('#tr-link');
            panel.querySelector('#tr-download-ssdf-template')?.addEventListener('click', downloadSSDFTemplate);

            const readNames = () => {
                const out = {};
                order.forEach(k => {
                    const el = panel.querySelector('#tr-' + k + '-name');
                    const v = el ? String(el.value || '').trim() : '';
                    out[k] = v || k;
                });
                return out;
            };

            const readForm = () => {
                if (isEight) return { cfg: defaults, error: '' };
                const out = {};
                let error = '';
                order.forEach(k => {
                    const def = defaults[k];
                    const minEl = panel.querySelector('#tr-' + k + '-min');
                    const min = hhmmToMinutes(minEl.value);
                    if (min === null) error = k + ' の開始時刻が不正です';
                    let max = def.max === null ? null : hhmmToMinutes(panel.querySelector('#tr-' + k + '-max').value);
                    if (def.max !== null && max === null) error = k + ' の終了時刻が不正です';
                    out[k] = { min: min === null ? def.min : min, max: (def.max === null) ? null : (max === null ? def.max : max) };
                });
                return { cfg: out, error };
            };

            const readYardCapacity = () => {
                const el = panel.querySelector('#tr-yard-cap');
                const n = parseInt(el ? el.value : '', 10);
                if (isNaN(n) || n < YARD_CAPACITY_MIN || n > YARD_CAPACITY_MAX) return null;
                return n;
            };

            const validate = () => {
                const { cfg: c, error } = readForm();
                if (error) { msgEl.style.color = '#f44336'; msgEl.textContent = error; return null; }

                const yardCap = readYardCapacity();
                if (yardCap === null) {
                    msgEl.style.color = '#f44336';
                    msgEl.textContent = 'Yard capacity は ' + YARD_CAPACITY_MIN + '〜' + YARD_CAPACITY_MAX + ' の範囲で入力してください';
                    return null;
                }

                const names = readNames();

                // 名称の重複チェック
                const seen = {};
                for (const k of order) {
                    const n = names[k];
                    if (seen[n]) {
                        msgEl.style.color = '#f44336';
                        msgEl.textContent = '名称が重複しています: ' + n + '（' + seen[n] + ' / ' + k + '）';
                        return null;
                    }
                    seen[n] = k;
                }

                // 主要SSD（C1/C3以外）は 開始 < 終了 が必須
                for (const k of order) {
                    if (k === 'SSD_C1' || k === 'SSD_C3') continue;
                    if (c[k].max !== null && c[k].min >= c[k].max) {
                        msgEl.style.color = '#f44336';
                        msgEl.textContent = names[k] + ' の開始時刻が終了時刻以上になっています';
                        return null;
                    }
                }

                // 連続性チェック（警告のみ）
                const chain = isEight ? SSDF_LIST : ['SSD_1', 'SSD_1_B', 'SSD_2', 'SSD_3', 'SSD_3_B', 'SSD_4'];
                const gaps = [];
                for (let i = 0; i < chain.length - 1; i++) {
                    if (c[chain[i]].max !== c[chain[i + 1]].min) gaps.push(names[chain[i]] + '→' + names[chain[i + 1]]);
                }
                if (gaps.length) {
                    msgEl.style.color = '#F57C00';
                    msgEl.textContent = '注意: 境界が繋がっていません（' + gaps.join(', ') + '）。集計されない時刻が発生します。';
                } else {
                    msgEl.textContent = '';
                }
                return { cfg: c, labels: names, yardCapacity: yardCap };
            };

            // 境界連動
            order.forEach(k => {
                ['min', 'max'].forEach(side => {
                    const el = panel.querySelector('#tr-' + k + '-' + side);
                    if (!el || el.disabled) return;
                    el.addEventListener('change', function () {
                        if (linkEl.checked) {
                            const gi = groupOf[k + '.' + side];
                            if (gi !== undefined) {
                                boundaryGroups[gi].forEach(fid => {
                                    const target = panel.querySelector('#tr-' + fid.replace('.', '-'));
                                    if (target && target !== el && !target.disabled) target.value = el.value;
                                });
                            }
                        }
                        validate();
                    });
                });
            });

            const close = () => overlay.remove();
            panel.querySelector('#tr-close').addEventListener('click', close);
            overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });

            // 名称入力の検証
            order.forEach(k => {
                const el = panel.querySelector('#tr-' + k + '-name');
                if (el) el.addEventListener('input', validate);
            });

            // Yard capacity の検証
            panel.querySelector('#tr-yard-cap')?.addEventListener('input', validate);

            panel.querySelector('#tr-reset').addEventListener('click', function () {
                order.forEach(k => {
                    const def = defaults[k];
                    panel.querySelector('#tr-' + k + '-min').value = minutesToHHMM(def.min);
                    if (isEight) {
                        panel.querySelector('#tr-' + k + '-max').value = def.max === 1440 ? '24:00' : minutesToHHMM(def.max);
                        panel.querySelector('#tr-' + k + '-name').value = k;
                    } else {
                        if (def.max !== null) panel.querySelector('#tr-' + k + '-max').value = minutesToHHMM(def.max);
                        panel.querySelector('#tr-' + k + '-name').value = SSD_LABEL_DEFAULTS[k];
                    }
                });
                const capEl = panel.querySelector('#tr-yard-cap');
                if (capEl) capEl.value = YARD_CAPACITY_DEFAULT;
                validate();
            });

            panel.querySelector('#tr-cycle-mode').addEventListener('change', function () {
                saveCycleMode(this.value);
                refreshSSDLabelCache();
                currentSSDData = null;
                currentTimeDataList = [];
                currentBlockDataList = [];
                currentBsAdjustDataList = [];
                lastRenderSignature = '';
                calculateAndDisplay();
                openTimeRangeSettings();
            });

            panel.querySelector('#tr-save').addEventListener('click', function () {
                const result = validate();
                if (!result) return;
                if (!isEight) {
                    saveSSDTimeRangeConfig(result.cfg);
                    saveSSDLabels(result.labels);
                    applySSDTimeRanges();
                }
                saveYardCapacity(result.yardCapacity);
                refreshSSDLabelCache();
                lastRenderSignature = '';
                close();
                calculateAndDisplay();
            });

            validate();
        };

        // =====================================================
        // === SPR算出パネル：Cycle × Length のBlock数
        // =====================================================
        // useAdjust が真のときだけ 開始時刻別の必須 adjust を加算する（基準=必須のときのみ有効）
        const buildBlockMatrix = (basis, useAdjust) => {
            const keys = getActivePrimaryCycleKeys();
            const map = {};
            keys.forEach(k => { map[k] = {}; });

            const lenSet = {};
            const matrixRows = (currentBlockDataList || []).concat(currentBsAdjustDataList || []);
            matrixRows.forEach(td => {
                const k = td.ssdGroup;
                if (!k || !map[k]) return;
                const lenKey = lenKeyOf(td);
                lenSet[lenKey] = true;
                const v = basis === 'accepted' ? (td.accepted || 0) : (td.required || 0);
                map[k][lenKey] = (map[k][lenKey] || 0) + v;
            });

            const applyAdjust = !!useAdjust && basis === 'required';
            if (applyAdjust) {
                const adjust = getTimeReqAdjust();
                const adjustRows = getAdjustTimeDataList();
                const adjKeyMap = buildTimeAdjKeyMap(adjustRows);
                adjustRows.forEach(td => {
                    const k = td.ssdGroup;
                    if (!k || !map[k]) return;
                    const lenKey = lenKeyOf(td);
                    const required = td.required || 0;
                    const adjusted = Math.max(0, required + (adjust[adjKeyMap.get(td)] || 0));
                    map[k][lenKey] = (map[k][lenKey] || 0) + adjusted - required;
                });
            }

            const lengths = Object.keys(lenSet).sort((a, b) => {
                if (a === '-') return 1;
                if (b === '-') return -1;
                return Number(b) - Number(a);
            });

            return { keys, lengths, map };
        };

        // === adjust Vol Gap 計算（純関数 / 検証用に自己完結）===
        const computeAdjGapRow = (blocksByLen, sprByLen, lengths, cvp) => {
            let blocks = 0, vol = 0;
            lengths.forEach(l => {
                const b = blocksByLen[l] || 0;
                blocks += b;
                vol += b * (sprByLen[l] || 0);
            });
            const spr = blocks > 0 ? Math.round((vol / blocks) * 10) / 10 : 0;
            const volume = Math.round(spr * blocks);
            return { blocks: blocks, spr: spr, volume: volume, gap: volume - (cvp || 0) };
        };
        // === /adjust Vol Gap 計算 ===

        let isApplyingDerivedSpr = false;

        // bodyEl を渡すと未アタッチ状態でも描画できる
        const renderSprCalcBody = (bodyEl) => {
            const body = bodyEl || document.getElementById('spr-calc-body');
            if (!body) return;

            const NAME_W = 72, SUM_W = 54, LEN_W = 54, GAP_W = 70, ADJ_W = 78;
            const panelEl = body.parentElement && body.parentElement.id === 'dsp-spr-calc-panel'
                ? body.parentElement
                : document.getElementById('dsp-spr-calc-panel');

            const basis = getSprCalcBasis();
            const { keys, lengths, map } = buildBlockMatrix(basis);
            // adjust 反映後のBlock数（lengths は base と同じ構成になる）
            const adjMatrix = buildBlockMatrix(basis, true);

            if (lengths.length === 0) {
                body.innerHTML = '<div style="font-size:11px;color:#999;padding:10px 2px;">データなし</div>';
                if (panelEl) { panelEl.style.width = '300px'; panelEl.style.minWidth = '300px'; }
                return;
            }

            const sprMap = getSprCalcLenSpr();

            const cols = 'display:grid;grid-template-columns:' + NAME_W + 'px ' + SUM_W + 'px repeat(' + lengths.length + ',' + LEN_W + 'px);gap:1px;';
            const cellBase = 'padding:3px 3px;font-size:10px;text-align:right;box-sizing:border-box;';
            const nameCell = cellBase + 'text-align:left;background:#e3f2fd;font-weight:bold;color:#1565C0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
            const gridWidth = Math.max(
                NAME_W + SUM_W + lengths.length * (LEN_W + 1) + 1,
                NAME_W + SUM_W + 4 * GAP_W + ADJ_W + 6);
            const actSprCols = 'display:grid;width:' + gridWidth + 'px;grid-template-columns:' + NAME_W + 'px repeat(' + lengths.length + ',minmax(' + LEN_W + 'px,1fr));gap:1px;';
            const lengthHeader = (bg) => lengths.map(l => '<span style="' + cellBase + 'background:' + bg + ';color:#555;text-align:center;">' + (l === '-' ? '-' : l + 'h') + '</span>').join('');
            const totalRow = (label, sumText, cellTexts) => '<div style="' + cols + 'margin-top:2px;border-top:2px solid #eee;">' +
                '<span style="' + cellBase + 'text-align:left;font-weight:bold;color:#333;">' + label + '</span>' +
                '<span style="' + cellBase + 'font-weight:bold;color:#333;background:#fffde7;">' + sumText + '</span>' +
                cellTexts.map(t => '<span style="' + cellBase + 'font-weight:bold;color:#666;background:#fffde7;">' + t + '</span>').join('') +
                '</div>';
            const formatSigned1 = (v) => (v > 0 ? '+' : '') + v.toFixed(1);
            const sectionHeader = (title, rightHtml, first) => '<div style="' +
                (first ? '' : 'margin-top:12px;padding-top:6px;border-top:2px solid #e0f2f1;') +
                'display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px;">' +
                '<span style="font-size:11px;font-weight:bold;color:#00897B;">' + title + '</span>' +
                '<span style="display:flex;align-items:center;gap:4px;">' + (rightHtml || '') + '</span>' +
                '</div>';

            // ---- 集計（描画前にまとめて計算）----
            const blockColTotals = {};
            const blockRowTotals = {};
            let blockGrandTotal = 0;

            keys.forEach(k => {
                const row = map[k] || {};
                let rowTotal = 0;
                lengths.forEach(l => {
                    const v = row[l] || 0;
                    rowTotal += v;
                    blockColTotals[l] = (blockColTotals[l] || 0) + v;
                });
                blockRowTotals[k] = rowTotal;
                blockGrandTotal += rowTotal;
            });

            const volMap = {};
            const volRowTotals = {};
            const volColTotals = {};
            let volGrandTotal = 0;

            keys.forEach(k => {
                const row = map[k] || {};
                const sprRow = sprMap[k] || {};
                volMap[k] = {};
                let rowVol = 0;
                lengths.forEach(l => {
                    const vol = (row[l] || 0) * (sprRow[l] || 0);
                    volMap[k][l] = vol;
                    rowVol += vol;
                    volColTotals[l] = (volColTotals[l] || 0) + vol;
                });
                volRowTotals[k] = rowVol;
                volGrandTotal += rowVol;
            });

            const derivedSprOf = (k) => {
                const blocks = blockRowTotals[k] || 0;
                return blocks > 0 ? (volRowTotals[k] || 0) / blocks : 0;
            };

            let html = '<div style="width:' + gridWidth + 'px;">';

            // ---- SPR設定（Cycle × Length）----
            html += sectionHeader('Act SPR',
                    '<button id="sprcalc-clear" style="padding:1px 6px;box-sizing:border-box;line-height:1.2;background:#fff;border:1px solid #ccc;border-radius:3px;font-size:9px;font-weight:bold;color:#666;cursor:pointer;white-space:nowrap;">クリア</button>',
                    true);
                html += '<div style="' + actSprCols + 'font-weight:bold;">' +
                    '<span></span>' +
                    lengthHeader('#fbe9e7') +
                    '</div>';

                keys.forEach(k => {
                    const sprRow = sprMap[k] || {};
                    html += '<div style="' + actSprCols + 'align-items:center;">' +
                        '<span style="' + nameCell + '">' + escapeHtml(ssdLabel(k)) + '</span>' +
                        lengths.map(l => '<input type="number" class="sprcalc-spr-cell" data-k="' + k + '" data-l="' + escapeHtml(l) + '"' +
                        ' value="' + (sprRow[l] !== undefined ? sprRow[l] : '') + '" step="0.1" min="0" max="9999" placeholder="-"' +
                        ' style="display:block;width:100%;min-width:0;max-width:100%;height:20px;margin:0;padding:1px 3px;border:none;border-radius:0;box-shadow:none;background:#fffaf7;text-align:right;font-size:10px;font-weight:bold;color:#E64A19;box-sizing:border-box;vertical-align:top;" />').join('') +
                        '</div>';
                });

            // ---- Volume / CVP Vol / Vol Gap ----
            const cvpVol = getCvpVol();
            const applyOn = getSprCalcApply();
            const offCycleSpr = getSSDMultipliers();
            const getVolumeSprRow = (cycleKey) => {
                if (applyOn) return sprMap[cycleKey] || {};
                const cycleSpr = Number(offCycleSpr[cycleKey]) || 0;
                const row = {};
                lengths.forEach(length => { row[length] = cycleSpr; });
                return row;
            };
            const gapCols = 'display:grid;width:' + gridWidth + 'px;grid-template-columns:' + NAME_W + 'px minmax(' + SUM_W + 'px,1fr) repeat(4,minmax(' + GAP_W + 'px,1fr)) minmax(' + ADJ_W + 'px,1fr);gap:1px;';

            html += sectionHeader('Volume / CVP Vol',
                '<button id="sprcalc-apply-toggle" style="' + sprSmallBtnStyle(applyOn) + 'padding:2px 6px;box-sizing:border-box;line-height:1.2;">Adjust SPR反映 ' + (applyOn ? 'ON' : 'OFF') + '</button>',
                false);
            html += '<div style="' + gapCols + 'font-weight:bold;">' +
                '<span></span>' +
                '<span style="' + cellBase + 'background:#fff59d;color:#333;">' + (applyOn ? 'Adjust SPR' : 'SPR') + '</span>' +
                '<span style="' + cellBase + 'background:#fbe9e7;color:#555;">Volume</span>' +
                '<span style="' + cellBase + 'background:#fbe9e7;color:#555;">CVP Vol</span>' +
                '<span style="' + cellBase + 'background:#fbe9e7;color:#555;">Vol Gap</span>' +
                '<span style="' + cellBase + 'background:#fbe9e7;color:#555;">Gap/SPR</span>' +
                '<span style="' + cellBase + 'display:flex;align-items:center;justify-content:flex-end;text-align:right;background:#fbe9e7;color:#555;white-space:normal;line-height:1.1;">adjust Vol Gap</span>' +
                '</div>';

            let volumeGrand = 0, cvpVolGrand = 0, adjVolumeGrand = 0;

            keys.forEach(k => {
                const cvp = cvpVol[k] || 0;
                const volumeSprRow = getVolumeSprRow(k);
                const base = computeAdjGapRow(map[k] || {}, volumeSprRow, lengths, cvp);
                const spr = base.spr;
                const volume = base.volume;
                const gap = base.gap;
                const adj = computeAdjGapRow(adjMatrix.map[k] || {}, volumeSprRow, lengths, cvp);
                volumeGrand += volume;
                cvpVolGrand += cvp;
                adjVolumeGrand += adj.volume;

                html += '<div style="' + gapCols + '">' +
                    '<span style="' + nameCell + '">' + escapeHtml(ssdLabel(k)) + '</span>' +
                    '<span style="' + cellBase + 'font-weight:bold;background:#fffde7;color:' + (spr > 0 ? '#E64A19' : '#bbb') + ';">' + (spr > 0 ? spr.toFixed(1) : '-') + '</span>' +
                    '<span style="' + cellBase + 'font-weight:bold;color:#333;border:1px solid #eee;">' + volume + '</span>' +
                    '<span style="' + cellBase + 'color:#333;border:1px solid #eee;">' + (cvp > 0 ? cvp : '-') + '</span>' +
                    '<span style="' + cellBase + 'font-weight:bold;background:' + (cvp > 0 ? (gap < 0 ? '#ffebee' : '#e8f5e9') : '#fafafa') + ';color:' + (cvp > 0 ? (gap < 0 ? '#c62828' : '#2e7d32') : '#bbb') + ';">' + (cvp > 0 ? (gap > 0 ? '+' + gap : gap) : '-') + '</span>' +
                    '<span style="' + cellBase + 'background:' + (cvp > 0 && spr > 0 ? (gap < 0 ? '#ffebee' : '#e8f5e9') : '#fafafa') + ';color:' + (cvp > 0 && spr > 0 ? (gap < 0 ? '#c62828' : '#2e7d32') : '#bbb') + ';">' + (cvp > 0 && spr > 0 ? formatSigned1(gap / spr) : '-') + '</span>' +
                    '<span style="' + cellBase + 'font-weight:bold;background:' + (cvp > 0 ? (adj.gap < 0 ? '#ffebee' : '#e8f5e9') : '#fafafa') + ';color:' + (cvp > 0 ? (adj.gap < 0 ? '#c62828' : '#2e7d32') : '#bbb') + ';">' + (cvp > 0 ? (adj.gap > 0 ? '+' + adj.gap : adj.gap) : '-') + '</span>' +
                    '</div>';
            });

            const gapGrand = volumeGrand - cvpVolGrand;
            const adjGapGrand = adjVolumeGrand - cvpVolGrand;
            html += '<div style="' + gapCols + 'margin-top:2px;border-top:2px solid #eee;">' +
                '<span style="' + cellBase + 'text-align:left;font-weight:bold;color:#333;">合計</span>' +
                '<span style="' + cellBase + 'background:#fffde7;">' + (blockGrandTotal > 0 ? (volumeGrand / blockGrandTotal).toFixed(1) : '-') + '</span>' +
                '<span style="' + cellBase + 'font-weight:bold;color:#333;background:#fffde7;">' + volumeGrand + '</span>' +
                '<span style="' + cellBase + 'font-weight:bold;color:#333;background:#fffde7;">' + (cvpVolGrand > 0 ? cvpVolGrand : '-') + '</span>' +
                '<span style="' + cellBase + 'font-weight:bold;background:#fffde7;color:' + (cvpVolGrand > 0 ? (gapGrand < 0 ? '#c62828' : '#2e7d32') : '#bbb') + ';">' + (cvpVolGrand > 0 ? (gapGrand > 0 ? '+' + gapGrand : gapGrand) : '-') + '</span>' +
                '<span style="' + cellBase + 'background:#fffde7;color:' + (cvpVolGrand > 0 ? (gapGrand < 0 ? '#c62828' : '#2e7d32') : '#bbb') + ';">' + (cvpVolGrand > 0 && volumeGrand > 0 && blockGrandTotal > 0 ? formatSigned1(gapGrand / (volumeGrand / blockGrandTotal)) : '-') + '</span>' +
                '<span style="' + cellBase + 'font-weight:bold;background:#fffde7;color:' + (cvpVolGrand > 0 ? (adjGapGrand < 0 ? '#c62828' : '#2e7d32') : '#bbb') + ';">' + (cvpVolGrand > 0 ? (adjGapGrand > 0 ? '+' + adjGapGrand : adjGapGrand) : '-') + '</span>' +
                '</div>';

            // ---- Block数 ----
            html += sectionHeader('Block数');
            html += '<div style="' + cols + 'font-weight:bold;">' +
                '<span></span>' +
                '<span style="' + cellBase + 'background:#f5f5f5;color:#333;">計</span>' +
                lengthHeader('#f5f5f5') +
                '</div>';

            keys.forEach(k => {
                const row = map[k] || {};

                html += '<div style="' + cols + '">' +
                    '<span style="' + nameCell + '">' + escapeHtml(ssdLabel(k)) + '</span>' +
                    '<span style="' + cellBase + 'font-weight:bold;color:#333;border:1px solid #eee;">' + (blockRowTotals[k] || 0) + '</span>' +
                    lengths.map(l => {
                        const v = row[l] || 0;
                        return '<span style="' + cellBase + 'background:' + (v > 0 ? '#e8f5e9' : '#fafafa') + ';color:' + (v > 0 ? '#2e7d32' : '#bbb') + ';">' + v + '</span>';
                    }).join('') +
                    '</div>';
            });

            html += totalRow('合計', String(blockGrandTotal), lengths.map(l => String(blockColTotals[l] || 0)));

            // Length別の構成比
            html += '<div style="' + cols + '">' +
                '<span style="' + cellBase + 'text-align:left;font-weight:bold;color:#666;">Ratio</span>' +
                '<span style="' + cellBase + 'color:#666;background:#f5f5f5;">' + (blockGrandTotal > 0 ? '100.0%' : '-') + '</span>' +
                lengths.map(l => {
                    const v = blockColTotals[l] || 0;
                    const ratio = blockGrandTotal > 0 ? (v / blockGrandTotal * 100) : 0;
                    return '<span style="' + cellBase + 'background:#f5f5f5;color:' + (v > 0 ? '#666' : '#bbb') + ';">' + (blockGrandTotal > 0 ? ratio.toFixed(1) + '%' : '-') + '</span>';
                }).join('') +
                '</div>';

            // ---- Vol（Block数 × SPR）----
            html += sectionHeader('Vol（Block数 × SPR）');
            html += '<div style="' + cols + 'font-weight:bold;">' +
                '<span></span>' +
                '<span style="' + cellBase + 'background:#e8eaf6;color:#333;">Vol計</span>' +
                lengthHeader('#e8eaf6') +
                '</div>';

            keys.forEach(k => {
                const volRow = volMap[k] || {};

                html += '<div style="' + cols + '">' +
                    '<span style="' + nameCell + '">' + escapeHtml(ssdLabel(k)) + '</span>' +
                    '<span style="' + cellBase + 'font-weight:bold;color:#333;border:1px solid #eee;">' + Math.round(volRowTotals[k] || 0) + '</span>' +
                    lengths.map(l => {
                        const vol = volRow[l] || 0;
                        return '<span style="' + cellBase + 'background:' + (vol > 0 ? '#fff3e0' : '#fafafa') + ';color:' + (vol > 0 ? '#E64A19' : '#bbb') + ';">' + vol.toFixed(1) + '</span>';
                    }).join('') +
                    '</div>';
            });

            html += totalRow('合計', String(Math.round(volGrandTotal)), lengths.map(l => (volColTotals[l] || 0).toFixed(1)));

            html += '</div>';

            body.innerHTML = html;

            // パネル幅を表の幅に合わせる（ヘッダー分の最小幅は確保）
            if (panelEl) {
                const w = Math.max(300, gridWidth + 18);
                panelEl.style.width = w + 'px';
                panelEl.style.minWidth = w + 'px';
            }

            // Excelから複数セル貼り付け（TSV）
            const applyPastedTsv = (text, startKey, startLen) => {
                const rows = String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
                while (rows.length && rows[rows.length - 1].trim() === '') rows.pop();
                if (!rows.length) return false;

                const startKi = keys.indexOf(startKey);
                const startLi = lengths.indexOf(startLen);
                if (startKi < 0 || startLi < 0) return false;

                const values = getSprCalcLenSpr();
                rows.forEach((rowText, ri) => {
                    const ki = startKi + ri;
                    if (ki >= keys.length) return;
                    const k = keys[ki];
                    if (!values[k]) values[k] = {};
                    rowText.split('\t').forEach((cellRaw, ci) => {
                        const li = startLi + ci;
                        if (li >= lengths.length) return;
                        const l = lengths[li];
                        const cleaned = String(cellRaw).replace(/[,\s%]/g, '');
                        if (cleaned === '' || cleaned === '-') { delete values[k][l]; return; }
                        const v = Math.max(0, Math.round((Number(cleaned) || 0) * 10) / 10);
                        if (v > 0) values[k][l] = v; else delete values[k][l];
                    });
                });
                saveSprCalcLenSpr(values);
                renderSprCalcBody(body);
                return true;
            };

            // SPR入力
            body.querySelectorAll('.sprcalc-spr-cell').forEach(function (el) {
                el.addEventListener('paste', function (e) {
                    const cb = e.clipboardData || window.clipboardData;
                    const text = cb ? cb.getData('text') : '';
                    if (!text) return;
                    e.preventDefault();
                    applyPastedTsv(text, this.getAttribute('data-k'), this.getAttribute('data-l'));
                });

                el.addEventListener('change', function () {
                    const k = this.getAttribute('data-k');
                    const l = this.getAttribute('data-l');
                    const values = getSprCalcLenSpr();
                    if (!values[k]) values[k] = {};
                    const raw = String(this.value).trim();
                    if (raw === '') {
                        delete values[k][l];
                    } else {
                        const v = Math.max(0, Math.round((Number(raw) || 0) * 10) / 10);
                        if (v > 0) values[k][l] = v; else delete values[k][l];
                    }
                    saveSprCalcLenSpr(values);
                    renderSprCalcBody(body);
                });
            });

            body.querySelector('#sprcalc-clear')?.addEventListener('click', function () {
                saveSprCalcLenSpr({});
                renderSprCalcBody(body);
            });

            body.querySelector('#sprcalc-apply-toggle')?.addEventListener('click', function () {
                if (getSprCalcApply()) {
                    // OFF：ON直前の値へ戻す
                    saveSprCalcApply(false);
                    restoreMultipliersFromBackup();
                } else {
                    // ON：現在値を退避してから反映
                    saveSprCalcMultBackup(getSSDMultipliers());
                    saveSprCalcApply(true);
                }
                renderSprCalcBody(body);
            });

            applyDerivedSprToMultipliers();
        };

        // 算出SPR（Vol合計 ÷ Block数合計）を左パネルのSPRへ反映（0の行は変更しない）
        const applyDerivedSprToMultipliers = () => {
            if (!getSprCalcApply() || isApplyingDerivedSpr) return;
            isApplyingDerivedSpr = true;
            try {
                const { keys, lengths, map } = buildBlockMatrix(getSprCalcBasis());
                const sprMap = getSprCalcLenSpr();
                const mv = getSSDMultipliers();
                let changed = false;

                keys.forEach(k => {
                    const row = map[k] || {};
                    const sprRow = sprMap[k] || {};
                    let vol = 0, blocks = 0;
                    lengths.forEach(l => {
                        const b = row[l] || 0;
                        blocks += b;
                        vol += b * (sprRow[l] || 0);
                    });
                    if (blocks <= 0 || vol <= 0) return;

                    const v = Math.round((vol / blocks) * 10) / 10;
                    if (mv[k] !== v) { mv[k] = v; changed = true; }
                    const el = document.getElementById('mult-' + k);
                    if (el) el.value = v.toFixed(1);
                });

                if (changed) {
                    saveSSDMultipliers(mv);
                    refreshCycleValues();
                }
            } finally {
                isApplyingDerivedSpr = false;
            }
        };

        const restoreMultipliersFromBackup = () => {
            const backup = getSprCalcMultBackup();
            const mv = getSSDMultipliers();
            getActivePrimaryCycleKeys().forEach(k => {
                const v = Number(backup[k]);
                mv[k] = Number.isFinite(v) ? v : (mv[k] || 1);
                const el = document.getElementById('mult-' + k);
                if (el) el.value = (mv[k] || 0).toFixed(1);
            });
            saveSSDMultipliers(mv);
            refreshCycleValues();
        };

        // ActSPRシート（1行目: Length見出し / A列: Cycle名）を SPR設定に反映
        // 戻り値: 反映できたCycle数
        const applyActSprFromSheetJson = (json) => {
            if (!json || json.length < 2) return 0;

            const header = json[0] || [];
            const lenCols = [];
            let sprCol = -1;
            for (let c = 1; c < header.length; c++) {
                const raw = header[c];
                if (raw === undefined || raw === null || String(raw).trim() === '') continue;
                const label = String(raw).trim();
                if (label.toLowerCase() === 'spr') { sprCol = c; continue; }
                const n = Number(label.replace(/[hH時間]+$/, ''));
                if (Number.isFinite(n) && n > 0) lenCols.push({ col: c, len: String(n) });
            }
            if (!lenCols.length) return 0;
            if (sprCol < 0) sprCol = 9; // J列

            const values = getSprCalcLenSpr();
            const totals = getActSprTotal();
            let applied = 0;

            for (let r = 1; r < json.length; r++) {
                const row = json[r] || [];
                const key = resolveSSDKey(row[0]);
                if (!key) continue;

                values[key] = {};
                lenCols.forEach(lc => {
                    const raw = row[lc.col];
                    if (raw === undefined || raw === null) return;
                    const s = String(raw).replace(/[,\s%]/g, '');
                    if (s === '' || s === '-') return;
                    const v = Math.round((Number(s) || 0) * 10) / 10;
                    if (v > 0) values[key][lc.len] = v;
                });

                // SPR列（J列相当）
                const totalRaw = row[sprCol];
                const totalStr = (totalRaw === undefined || totalRaw === null) ? '' : String(totalRaw).replace(/[,\s%]/g, '');
                const totalNum = (totalStr === '' || totalStr === '-') ? 0 : Math.round((Number(totalStr) || 0) * 10) / 10;
                totals[key] = totalNum > 0 ? totalNum : 0;

                applied++;
            }

            if (!applied) return 0;
            saveSprCalcLenSpr(values);
            saveActSprTotal(totals);
            return applied;
        };

        // =====================================================
        // === 全UI描画
        // =====================================================
        const renderUIInternal = () => {
            // 同じidの要素が複数残っていても全て消す（二重表示防止）
            document.querySelectorAll('#dsp-main-box').forEach(el => el.remove());
            document.querySelectorAll('#dsp-spinner-style').forEach(el => el.remove());

            if (!document.getElementById('dsp-spinner-style')) {
                const style = document.createElement('style');
                style.id = 'dsp-spinner-style';
                style.textContent = 'input[id^="mult-"]::-webkit-inner-spin-button,input[id^="mult-"]::-webkit-outer-spin-button,input[id^="bogyo-spr-"]::-webkit-inner-spin-button,input[id^="bogyo-spr-"]::-webkit-outer-spin-button,input[id^="cvp-SSD_"]::-webkit-inner-spin-button,input[id^="cvp-SSD_"]::-webkit-outer-spin-button,.sprcalc-spr-cell::-webkit-inner-spin-button,.sprcalc-spr-cell::-webkit-outer-spin-button{-webkit-appearance:none;margin:0;}input[id^="soft-adj-"]::-webkit-inner-spin-button{margin:0 0 0 -4px;width:8px;transform:scaleX(.5);transform-origin:right center;}input[id^="mult-"],input[id^="bogyo-spr-"],input[id^="cvp-SSD_"],.sprcalc-spr-cell{-moz-appearance:textfield;}.sprcalc-spr-cell{margin:0!important;box-sizing:border-box!important;min-height:0!important;border:none!important;box-shadow:none!important;}.sprcalc-spr-cell:focus{outline:1px solid #FF8A65;outline-offset:-1px;}';
                document.head.appendChild(style);
            }

            const multipliers = getSSDMultipliers();
            const adjustments = getSSDAdjustments();
            const softAdjustments = getSSDSoftAdjustments();
            const overrides = getEffectiveC1C3Overrides();
            const pct = getSoftPct();
            const hardPct = getHardPct();
            const bogyoSprApplyOn = getBogyoSprApplyEnabled();
            const subtract = true;
            const { accepted: totalAccepted, required: totalRequired } = currentTotals;
            const bogyoSprDate = formatYMD(resolveBaseDateFromSelectedTab(getSelectedDateText()));
            const bogyoSprNode = getStationCodeFromSelectorTitle();
            const currentBogyoSprValues = getBogyoSprValues(bogyoSprDate, bogyoSprNode);
            const hasStandardParcel = currentTimeDataList.some(td =>
                String(td.serviceType || '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase() === 'standard parcel'
            );
            const sprInputGridColumns = hasStandardParcel
                ? '54px repeat(5,minmax(0,1fr)) 56px'
                : '54px repeat(4,minmax(0,1fr)) 56px';
            let sprInputRows = '';
            for (let si = 0; si < getActivePrimaryCycleKeys().length; si++) {
                const sk2 = getActivePrimaryCycleKeys()[si];
                sprInputRows +=
                    '<div style="display:grid;grid-template-columns:' + sprInputGridColumns + ';gap:4px;align-items:center;margin:4px 0;">' +
                    '<label style="font-size:11px;color:#555;font-weight:bold;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(ssdLabel(sk2)) + '</label>' +
                    '<input type="number" id="mult-' + sk2 + '" value="' + (multipliers[sk2] || 1).toFixed(1) + '" step="0.1" min="0" max="100"' +
                    ' style="width:100%;padding:4px;border:1px solid #ccc;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;" />' +
                    '<input type="number" id="bogyo-spr-van-' + sk2 + '" value="' + formatBogyoSprValue(currentBogyoSprValues[sk2]?.van) + '" step="0.01" min="0" max="100" placeholder="-"' +
                    ' style="width:100%;padding:4px;border:1px solid #90CAF9;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#1565C0;font-weight:bold;" />' +
                    '<input type="number" id="bogyo-spr-car-' + sk2 + '" value="' + formatBogyoSprValue(currentBogyoSprValues[sk2]?.car) + '" step="0.01" min="0" max="100" placeholder="-"' +
                    ' style="width:100%;padding:4px;border:1px solid #FFCC80;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#EF6C00;font-weight:bold;" />' +
                    (hasStandardParcel
                        ? '<input type="number" id="bogyo-spr-dsp-' + sk2 + '" value="' + formatBogyoSprValue(currentBogyoSprValues[sk2]?.dsp) + '" step="0.01" min="0" max="100" placeholder="-"' +
                        ' style="width:100%;padding:4px;border:1px solid #A5D6A7;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#2E7D32;font-weight:bold;" />'
                        : '') +
                    '<input type="number" id="adj-' + sk2 + '" value="' + (adjustments[sk2] || 0) + '" step="1" min="-999" max="999"' +
                    ' style="width:100%;padding:4px;border:2px solid #ffcdd2;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#f44336;font-weight:bold;" />' +
                    '<input type="number" id="soft-adj-' + sk2 + '" value="' + (softAdjustments[sk2] || 0) + '" step="1" min="-999" max="999"' +
                    ' style="width:100%;padding:4px 1px;border:1px solid #90CAF9;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#2196F3;font-weight:bold;" />' +
                    '</div>';
            }

            // ---- 中パネル：Cycle別行 ----
            let ssdRowsHtml = '';
            let totalReq = 0, totalAcc = 0, totalSoft = 0, totalHard = 0;

            for (let ci = 0; ci < getActiveCycleKeys().length; ci++) {
                const sk = getActiveCycleKeys()[ci];
                const d = currentSSDData[sk];
                const m = getCycleMultiplier(sk, multipliers);
                const adj = adjustments[sk] || 0;
                const softAdj = softAdjustments[sk] || 0;
                const baseAcc = getBaseAccepted(sk, d, overrides);
                const soft = calculateCycleSoft(sk, baseAcc, adj, m, pct, overrides, subtract, softAdj, currentSSDData, multipliers);
                const hard = Math.round(soft * (1 + hardPct / 100));

                totalReq += d.required;
                totalAcc += d.accepted;
                totalSoft += soft;
                totalHard += hard;

                ssdRowsHtml +=
                    '<div style="display:grid;grid-template-columns:80px 60px 70px 70px 70px;gap:6px;margin:3px 0;padding:8px;background:' + (sk === 'SSD_C1' || sk === 'SSD_C3' ? '#f0f8ff' : '#e3f2fd') + ';border-radius:3px;align-items:center;">' +
                    '<span style="font-weight:bold;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(ssdLabel(sk)) + '</span>' +
                    '<span style="color:#FF9800;font-weight:bold;text-align:center;">' + (sk === 'SSD_C1' || sk === 'SSD_C3' ? '-' : d.required) + '</span>' +
                    '<span id="cell-acc-' + sk + '" style="color:#4CAF50;font-weight:bold;text-align:center;">' + (sk === 'SSD_C1' || sk === 'SSD_C3' ? '-' : d.accepted + formatAdjustment(adj)) + '</span>' +
                    '<span id="cell-soft-' + sk + '" style="color:#2196F3;font-weight:bold;text-align:center;">' + soft + '</span>' +
                    '<span id="cell-hard-' + sk + '" style="color:#9C27B0;font-weight:bold;text-align:center;">' + hard + '</span>' +
                    '</div>';
            }

            ssdRowsHtml +=
                '<div style="display:grid;grid-template-columns:80px 60px 70px 70px 70px;gap:6px;margin:4px 0 3px;padding:8px;background:#fffde7;border-radius:3px;align-items:center;border-top:2px solid #fff176;">' +
                '<span style="font-weight:bold;font-size:11px;color:#333;">合計</span>' +
                '<span id="total-req" style="color:#FF9800;font-weight:bold;text-align:center;">' + totalReq + '</span>' +
                '<span id="total-acc" style="color:#4CAF50;font-weight:bold;text-align:center;">' + totalAcc + '</span>' +
                '<span id="total-soft" style="color:#2196F3;font-weight:bold;text-align:center;">' + totalSoft + '</span>' +
                '<span id="total-hard" style="color:#9C27B0;font-weight:bold;text-align:center;">' + totalHard + '</span>' +
                '</div>';

            // ---- 右パネル：開始時刻別 ----
            const adjustTimeData = getAdjustTimeDataList();
            const sortedTimeData = sortTimeDataForPanel(adjustTimeData);
            const allBsSheetRows = getBsSheetRows();
            const hasBsSheetData = allBsSheetRows.length > 0;
            // 赤色判定はBS全体の service_type × start_time × blocklength だけで照合する。
            const currentBsBlockKeys = new Set(allBsSheetRows.map(bsBlockKeyOf));

            const yardCapacity = getYardCapacity();
            // Yard capacity 超過判定でも使用する必須adjust（行ごと）
            const timeAdjKeyMap = buildTimeAdjKeyMap(adjustTimeData);

            // === 開始時刻別パネル描画 ===
            const buildTimePanelHtml = (showAdjust) => {
                // 再描画のたびに最新値を読む（トグルで入力値が消えないように）
                const timeAdjValues = getTimeReqAdjust();
                const adjustedRequiredByTime = {};
                const acceptedByTime = {};
                for (let ri = 0; ri < sortedTimeData.length; ri++) {
                    const td = sortedTimeData[ri];
                    const delta = normalizeTimeAdjDelta(timeAdjValues[timeAdjKeyMap.get(td)]);
                    const adjustedRequired = Math.max(0, Number(td.required || 0) + delta);
                    const key = td.timeMinutes;
                    adjustedRequiredByTime[key] = (adjustedRequiredByTime[key] || 0) + adjustedRequired;
                    acceptedByTime[key] = (acceptedByTime[key] || 0) + Number(td.accepted || 0);
                }
                const timeGridCols = showAdjust
                    ? '60px 44px 132px 40px 38px 38px 42px'
                    : '60px 44px 132px 40px 38px 38px';
                let timeRowsHtml = sortedTimeData.length === 0 ? '<div style="color:#666;padding:10px;">データなし</div>' : '';
                for (let ti = 0; ti < sortedTimeData.length; ti++) {
                    const td = sortedTimeData[ti];
                    const lengthText = (td.blockLength === '' || td.blockLength === undefined || td.blockLength === null) ? '-' : td.blockLength;
                    const requiredTotal = adjustedRequiredByTime[td.timeMinutes] || 0;
                    const acceptedTotal = acceptedByTime[td.timeMinutes] || 0;
                    const isOver = requiredTotal > yardCapacity || acceptedTotal > yardCapacity;
                    const rowStyle = isOver
                        ? 'background:#ffebee;border-left:3px solid #f44336;'
                        : 'background:#f5f5f5;';
                    const cycleLabel = td.ssdGroup ? ssdLabel(td.ssdGroup) : '-';
                    const timeText24 = minutesToHHMM(td.timeMinutes);
                    const adjRowKey = timeAdjKeyMap.get(td) || '';
                    const adjRowVal = timeAdjValues[adjRowKey] || 0;
                    const isMissingFromBs = hasBsSheetData && !td.isBsOnly && !currentBsBlockKeys.has(bsBlockKeyOf(td));
                    const adjInputBg = isMissingFromBs ? '#ffebee' : (adjRowVal !== 0 ? '#fffde7' : '#fff');
                    const adjInputBorder = isMissingFromBs ? '#ef9a9a' : '#90CAF9';
                    timeRowsHtml +=
                        '<div style="display:grid;grid-template-columns:' + timeGridCols + ';gap:6px;margin:3px 0;padding:6px 8px;' + rowStyle + 'border-radius:3px;align-items:center;">' +
                        '<span style="font-size:10px;font-weight:bold;color:#1565C0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(cycleLabel) + '</span>' +
                        '<span style="font-weight:bold;font-size:11px;white-space:nowrap;">' + timeText24 + '</span>' +
                        '<span style="font-size:10px;color:#666;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + getShortServiceType(td.serviceType) + '</span>' +
                        '<span style="color:#795548;font-weight:bold;text-align:center;font-size:11px;">' + lengthText + '</span>' +
                        '<span style="color:#FF9800;font-weight:bold;text-align:center;">' + td.required + '</span>' +
                        '<span style="color:#4CAF50;font-weight:bold;text-align:center;">' + td.accepted + '</span>' +
                        (showAdjust
                            ? '<input type="number" class="dsp-time-adj" data-key="' + escapeHtml(adjRowKey) + '" data-missing-bs="' + (isMissingFromBs ? '1' : '0') + '"' +
                            ' value="' + (adjRowVal ? adjRowVal : '') + '" step="1" min="-999" max="999" placeholder="±0"' +
                            ' style="width:100%;padding:2px;border:1px solid ' + adjInputBorder + ';background:' + adjInputBg + ';border-radius:3px;text-align:center;font-size:10px;box-sizing:border-box;color:#2196F3;font-weight:bold;" />'
                            : '') +
                        '</div>';
                }

                const clearBtnHtml = showAdjust
                    ? '<button id="time-adj-clear" style="margin-left:8px;padding:1px 6px;background:#fff;border:1px solid #ccc;border-radius:3px;font-size:9px;font-weight:bold;color:#666;cursor:pointer;line-height:normal;vertical-align:middle;white-space:nowrap;">Adjustクリア</button>'
                    : '';
                const csvBtnHtml = showAdjust
                    ? '<button id="time-adj-csv" title="必須とAdjustの合計値をCSV出力" style="margin-left:8px;padding:1px 6px;background:#fff3e0;border:1px solid #ffb74d;border-radius:3px;font-size:9px;font-weight:bold;color:#ef6c00;cursor:pointer;line-height:normal;vertical-align:middle;white-space:nowrap;">必須+Adjust分CSV</button>'
                    : '';
                const additionalCsvBtnHtml = showAdjust
                    ? '<button id="time-adj-add-csv" title="正のAdjust分だけをCSV出力" style="margin-left:4px;padding:1px 6px;background:#e3f2fd;border:1px solid #90caf9;border-radius:3px;font-size:9px;font-weight:bold;color:#1565c0;cursor:pointer;line-height:normal;vertical-align:middle;white-space:nowrap;">Adjust分CSV</button>'
                    : '';
                const settingsBtnHtml = '<button id="dsp-settings-btn" style="margin-left:auto;margin-right:64px;padding:1px 6px;background:#f1f8e9;border:1px solid #a5d6a7;border-radius:4px;font-size:9px;font-weight:bold;cursor:pointer;color:#2e7d32;line-height:normal;vertical-align:middle;white-space:nowrap;">Cycle設定</button>';

                // 見出し行とヘッダ行は sticky で固定（データ行だけがスクロールする）
                return '<div style="position:sticky;top:0;z-index:1;background:#fff;padding-top:6px;padding-bottom:2px;">' +
                    sectionTitle('<span style="white-space:nowrap;">開始時刻別</span>' + clearBtnHtml + csvBtnHtml + additionalCsvBtnHtml + settingsBtnHtml, '#4CAF50') +
                    '<div style="display:grid;grid-template-columns:' + timeGridCols + ';gap:6px;padding:3px 8px;font-weight:bold;color:#666;font-size:10px;">' +
                    '<span>Cycle</span><span>開始時刻</span><span>サービスタイプ</span><span style="text-align:center;">Length</span><span style="text-align:center;">必須</span><span style="text-align:center;">受諾</span>' +
                    (showAdjust ? '<span style="text-align:center;">Adjust</span>' : '') +
                    '</div>' +
                    '</div>' +
                    timeRowsHtml;
            };
            // === /開始時刻別パネル描画 ===

            // ---- サマリー ----
            const diff = totalAccepted - totalRequired;
            const diffColor = diff >= 0 ? '#4CAF50' : '#f44336';

            // Fill Rate = 受諾済み / 必須合計
            const fillRate = totalRequired > 0 ? (totalAccepted / totalRequired) * 100 : null;
            const fillRateText = fillRate === null ? '-' : fillRate.toFixed(1) + '%';
            const fillRateColor = fillRate === null ? '#9e9e9e' : (fillRate >= 100 ? '#4CAF50' : (fillRate >= 90 ? '#F57C00' : '#f44336'));

            // ---- Van / Car 比率（AmFlex Kei Van : AmFlex Kei Car Sml）----
            const { vanReq, vanAcc, carReq, carAcc } = calcVanCarCounts(currentTimeDataList);
            const vcReqTotal = vanReq + carReq;
            const vcAccTotal = vanAcc + carAcc;
            const ratioText = (v, t) => (t > 0 ? (v / t * 100).toFixed(1) + '%' : '-');
            const vanCarHtml =
                '<div style="display:grid;grid-template-columns:1fr auto;align-items:center;margin:4px 0;">' +
                '<span style="font-size:11px;color:#666;">必須 Van <strong style="color:#1565C0;">' + ratioText(vanReq, vcReqTotal) + '</strong> / Car <strong style="color:#EF6C00;">' + ratioText(carReq, vcReqTotal) + '</strong></span>' +
                '<span style="font-size:11px;color:#666;">受諾 Van <strong style="color:#1565C0;">' + ratioText(vanAcc, vcAccTotal) + '</strong> / Car <strong style="color:#EF6C00;">' + ratioText(carAcc, vcAccTotal) + '</strong></span>' +
                '</div>';

            const softTotals = calcSoftTotals();
            const pctLabelText = pct === 0 ? '' : ' ' + (pct > 0 ? '+' : '') + pct + '%';
            const pctLabelColor = pct > 0 ? '#2196F3' : '#f44336';

            // ---- 左パネル：CVP入力フィールド (4項目) ----
            const cvpApplyOn = getCvpApplyEnabled();
            const cvpCycleEnabled = getCvpCycleEnabled();
            const cvpCycleCellHtml = (key) => {
                const on = cvpCycleEnabled[key] !== false;
                return '<div style="display:grid;grid-template-columns:28px 1fr;gap:8px;align-items:center;">' +
                    '<button type="button" class="cvp-cycle-toggle" data-cycle="' + key + '" style="' + cvpCycleBtnStyle(on) + '">' + (on ? 'ON' : 'OFF') + '</button>' +
                    '<label style="font-size:9px;color:#555;font-weight:bold;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(ssdLabel(key)) + '</label>' +
                    '</div>';
            };
            const storedOv = getC1C3Overrides();
            const valC1_1 = storedOv['SSD_C1_1'] || 0;
            const valC1_1B = storedOv['SSD_C1_1B'] || 0;
            const valC3_3B = storedOv['SSD_C3_3B'] || 0;
            const valC3_4 = storedOv['SSD_C3_4'] || 0;
            const cvpBuf1 = storedOv['CVP_BUF_1'] || 0;
            const cvpBuf1B = storedOv['CVP_BUF_1B'] || 0;
            const cvpBuf3B = storedOv['CVP_BUF_3B'] || 0;
            const cvpBuf4 = storedOv['CVP_BUF_4'] || 0;
            // 合算値をoverridesに反映
            overrides['SSD_C1'] = valC1_1 + valC1_1B;
            overrides['SSD_C3'] = valC3_3B + valC3_4;
            const c1c3InputHtml =
                '<div style="display:grid;grid-template-columns:76px 1fr 1fr;gap:2px 4px;align-items:center;">' +
                '<button id="cvp-apply-toggle" style="' + cvpApplyBtnStyle(cvpApplyOn) + '">' + cvpApplyBtnText(cvpApplyOn) + '</button>' +
                '<span style="text-align:center;font-size:9px;color:#9C27B0;font-weight:bold;">CVP</span>' +
                '<span style="text-align:center;font-size:9px;color:#f44336;font-weight:bold;">Buffer</span>' +
                cvpCycleCellHtml('SSD_1') +
                '<input type="number" id="cvp-SSD_C1_1" value="' + valC1_1 + '" step="1" min="0" max="9999"' +
                ' style="width:100%;padding:4px;border:2px solid #CE93D8;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#9C27B0;font-weight:bold;" />' +
                '<input type="number" id="cvp-buf-1" value="' + cvpBuf1 + '" step="1" min="-999" max="999"' +
                ' style="width:100%;padding:4px;border:2px solid #ffcdd2;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#f44336;font-weight:bold;" />' +
                cvpCycleCellHtml('SSD_1_B') +
                '<input type="number" id="cvp-SSD_C1_1B" value="' + valC1_1B + '" step="1" min="0" max="9999"' +
                ' style="width:100%;padding:4px;border:2px solid #CE93D8;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#9C27B0;font-weight:bold;" />' +
                '<input type="number" id="cvp-buf-1b" value="' + cvpBuf1B + '" step="1" min="-999" max="999"' +
                ' style="width:100%;padding:4px;border:2px solid #ffcdd2;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#f44336;font-weight:bold;" />' +
                cvpCycleCellHtml('SSD_3_B') +
                '<input type="number" id="cvp-SSD_C3_3B" value="' + valC3_3B + '" step="1" min="0" max="9999"' +
                ' style="width:100%;padding:4px;border:2px solid #CE93D8;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#9C27B0;font-weight:bold;" />' +
                '<input type="number" id="cvp-buf-3b" value="' + cvpBuf3B + '" step="1" min="-999" max="999"' +
                ' style="width:100%;padding:4px;border:2px solid #ffcdd2;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#f44336;font-weight:bold;" />' +
                cvpCycleCellHtml('SSD_4') +
                '<input type="number" id="cvp-SSD_C3_4" value="' + valC3_4 + '" step="1" min="0" max="9999"' +
                ' style="width:100%;padding:4px;border:2px solid #CE93D8;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#9C27B0;font-weight:bold;" />' +
                '<input type="number" id="cvp-buf-4" value="' + cvpBuf4 + '" step="1" min="-999" max="999"' +
                ' style="width:100%;padding:4px;border:2px solid #ffcdd2;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#f44336;font-weight:bold;" />' +
                '</div>';

            // ---- DOM組み立て ----
            const box = document.createElement('div');
            box.id = 'dsp-main-box';
            // align-items:stretch で各パネルの高さを最も高いパネルに揃える（境界線も揃う）
            box.style.cssText = 'position:fixed;bottom:20px;right:5px;display:flex;align-items:stretch;background:#fff;border:2px solid #4CAF50;border-radius:8px;box-shadow:0 2px 10px rgba(0,0,0,0.1);z-index:9999;font-size:12px;';

            // 左パネル
            const leftPanel = document.createElement('div');
            leftPanel.style.cssText = 'width:' + (hasStandardParcel ? 398 : 343) + 'px;min-width:' + (hasStandardParcel ? 398 : 343) + 'px;padding:6px 8px;border-right:2px solid #e3f2fd;max-height:600px;overflow-y:auto;overflow-x:hidden;box-sizing:border-box;';
            leftPanel.innerHTML =
                '<div style="display:flex;align-items:baseline;justify-content:center;gap:8px;margin-bottom:8px;padding:12px 0 14px;border-bottom:2px solid #e3f2fd;">' +
                '<span style="font-size:22px;font-weight:bold;color:#333;">' + formatSelectedDateLabel() + '</span>' +
                '<span id="dsp-last-calc-time" style="font-size:11px;color:#999;">' + lastCalculatedTime + '</span>' +
                '</div>' +
                '<div style="display:grid;grid-template-columns:' + sprInputGridColumns + ';gap:4px;margin-bottom:6px;padding:0 2px;font-size:11px;color:#999;font-weight:bold;">' +
                '<span></span><span style="text-align:center;">SPR</span><span style="text-align:center;color:#1565C0;">Van</span><span style="text-align:center;color:#EF6C00;">Car</span>' +
                (hasStandardParcel ? '<span style="text-align:center;color:#2E7D32;">DSP</span>' : '') +
                '<span style="text-align:center;color:#f44336;">Buffer</span><span style="text-align:center;color:#2196F3;">Adjust</span>' +
                '</div>' +
                sprInputRows +
                '<div style="margin-top:8px;display:grid;grid-template-columns:' + sprInputGridColumns + ';gap:4px;align-items:center;">' +
                '<button id="spr-file-btn" style="grid-column:1/3;width:100%;height:24px;padding:0 2px;background:#9e9e9e;color:white;border:none;border-radius:4px;cursor:pointer;font-size:9px;font-weight:bold;box-sizing:border-box;line-height:24px;">SPR/CVP参照</button>' +
                '<button id="bogyo-spr-btn" type="button" style="grid-column:3/' + (hasStandardParcel ? 6 : 5) + ';width:100%;height:24px;padding:0 2px;transform:translateX(4px);background:#4CAF50;color:white;border:none;border-radius:4px;cursor:pointer;font-size:9px;font-weight:bold;box-sizing:border-box;line-height:24px;">BOGYO参照</button>' +
                '<button id="adj-reset-btn" style="width:100%;height:24px;padding:0 2px;transform:translateX(4px);background:#ff8a80;color:white;border:none;border-radius:4px;cursor:pointer;font-size:8px;font-weight:bold;box-sizing:border-box;line-height:11px;display:flex;align-items:center;justify-content:center;text-align:center;">Buffer<br>リセット</button>' +
                '<button id="soft-adj-reset-btn" style="width:100%;height:24px;padding:0 2px;transform:translateX(4px);background:#64b5f6;color:white;border:none;border-radius:4px;cursor:pointer;font-size:8px;font-weight:bold;box-sizing:border-box;line-height:11px;display:flex;align-items:center;justify-content:center;text-align:center;">Adjust<br>リセット</button>' +
                '</div>' +

                (isEightSectorMode() ? '' : '<div style="margin-top:8px;padding-top:4px;border-top:2px solid #e3f2fd;">' + c1c3InputHtml + '</div>') +
                '<div style="margin-top:8px;padding-top:4px;border-top:2px solid #e3f2fd;">' +
                '<div style="display:grid;grid-template-columns:1fr 64px auto auto;gap:8px;align-items:end;">' +
                '<button id="spr-calc-btn" style="height:31px;padding:0 4px;background:#00897B;color:white;border:none;border-radius:4px;cursor:pointer;font-size:11px;font-weight:bold;box-sizing:border-box;line-height:1;white-space:nowrap;">SPR算出</button>' +
                '<button id="bogyo-spr-apply-toggle" type="button" aria-pressed="' + (bogyoSprApplyOn ? 'true' : 'false') + '"' +
                ' style="width:64px;height:31px;padding:0 3px;background:' + (bogyoSprApplyOn ? '#43A047' : '#EF5350') + ';color:white;border:none;border-radius:4px;cursor:pointer;font-size:8px;font-weight:bold;box-sizing:border-box;line-height:11px;text-align:center;">BOGYO SPR<br>' + (bogyoSprApplyOn ? 'ON' : 'OFF') + '</button>' +
                '<div style="text-align:left;">' +
                '<div style="font-weight:bold;color:#2196F3;font-size:13px;margin-bottom:6px;">全Soft調整</div>' +
                '<div style="display:flex;align-items:center;gap:6px;">' +
                '<input type="number" id="soft-pct-input" value="' + pct + '" step="1" min="-100" max="200"' +
                ' style="width:60px;padding:5px;border:2px solid #2196F3;border-radius:4px;text-align:center;font-size:14px;font-weight:bold;box-sizing:border-box;" />' +
                '<span style="font-size:14px;font-weight:bold;color:#555;">%</span>' +
                '</div>' +
                '</div>' +
                '<div style="text-align:left;">' +
                '<div style="font-weight:bold;color:#9C27B0;font-size:13px;margin-bottom:6px;">Hard調整</div>' +
                '<div style="display:flex;align-items:center;gap:6px;">' +
                '<input type="number" id="hard-pct-input" value="' + getHardPct() + '" step="1" min="0" max="500"' +
                ' style="width:60px;padding:5px;border:2px solid #9C27B0;border-radius:4px;text-align:center;font-size:14px;font-weight:bold;box-sizing:border-box;" />' +
                '<span style="font-size:14px;font-weight:bold;color:#9C27B0;">%</span>' +
                '</div>' +
                '</div>' +
                '</div>' +
                '</div>';

            // 中パネル
            const midPanel = document.createElement('div');
            midPanel.style.cssText = 'width:390px;min-width:390px;padding:6px 8px;border-right:2px solid #e3f2fd;max-height:600px;overflow-y:auto;overflow-x:hidden;box-sizing:border-box;';
            midPanel.innerHTML =
                '<div style="background:#e8f5e9;padding:8px 10px;border-radius:5px;margin-bottom:10px;">' +
                '<div style="display:grid;grid-template-columns:1fr auto;align-items:center;margin:4px 0;">' +
                '<span>必須合計: <strong style="color:#F57C00;">' + totalRequired + '</strong></span>' +
                '<span style="font-size:11px;color:#666;">Soft: <strong id="summary-soft-req" style="color:#2196F3;">' + softTotals.fromRequired + '</strong></span>' +
                '</div>' +
                '<div style="display:grid;grid-template-columns:1fr auto;align-items:center;margin:4px 0;">' +
                '<span>受諾済み: <strong style="color:#2e7d32;">' + totalAccepted + '</strong>' +
                '<span style="margin-left:8px;font-size:11px;color:#666;">Fill Rate: <strong style="color:' + fillRateColor + ';">' + fillRateText + '</strong></span>' +
                '</span>' +
                '<span style="font-size:11px;color:#666;">Soft: <strong id="summary-soft-acc" style="color:#2196F3;">' + softTotals.fromAccepted + '</strong></span>' +
                '</div>' +
                vanCarHtml +
                '<div style="display:grid;grid-template-columns:1fr auto;align-items:center;margin:4px 0;padding-top:5px;border-top:1px solid #c8e6c9;">' +
                '<span>Gap: <strong style="color:' + diffColor + ';">' + (diff >= 0 ? '+' : '') + diff + '</strong></span>' +
                '<span style="font-size:11px;color:#666;">Soft Gap: <strong id="summary-soft-gap" style="color:' + (softTotals.fromAccepted - softTotals.fromRequired >= 0 ? '#4CAF50' : '#f44336') + ';">' + (softTotals.fromAccepted - softTotals.fromRequired >= 0 ? '+' : '') + (softTotals.fromAccepted - softTotals.fromRequired) + '</strong></span>' +
                '</div>' +
                '</div>' +
                '<div style="display:grid;grid-template-columns:80px 60px 70px 70px 70px;gap:6px;margin-bottom:5px;padding:3px 5px;font-weight:bold;color:#666;font-size:10px;">' +
                '<span>Cycle</span><span style="text-align:center;">必須</span>' +
                '<span style="text-align:center;">受諾</span>' +
                '<span style="text-align:center;">Soft<span id="pct-label" style="font-size:9px;color:' + pctLabelColor + ';">' + pctLabelText + '</span></span>' +
                '<span style="text-align:center;">Hard</span>' +
                '</div>' +
                ssdRowsHtml +
                '<div style="padding-top:10px;border-top:1px solid #ddd;display:flex;gap:6px;">' +
                '<button id="dl-btn" style="flex:5;padding:5px;background:#4CAF50;color:white;border:none;border-radius:5px;cursor:pointer;font-size:12px;font-weight:bold;">BOGYO CapSet</button>' +
                '<button id="dl-fill-btn" style="flex:1;padding:5px;background:#FF9800;color:white;border:none;border-radius:5px;cursor:pointer;font-size:11px;font-weight:bold;white-space:nowrap;">Fill</button>' +
                '<button id="dl-1d-btn" style="flex:1;padding:5px;background:#1E88E5;color:white;border:none;border-radius:5px;cursor:pointer;font-size:11px;font-weight:bold;white-space:nowrap;">1D</button>' +
                '<button id="dl-future-req-btn" style="flex:1;padding:5px;background:#1E88E5;color:white;border:none;border-radius:5px;cursor:pointer;font-size:11px;font-weight:bold;white-space:nowrap;">1W</button>' +
                '</div>';

            // 右パネル
            const rightPanel = document.createElement('div');
            // 上部 6px の padding は sticky ラッパー側に持たせる（固定部の上に行が透けないようにする）
            // width は renderTimePanel() が Adjust 列の有無に合わせて設定する
            // rightPanel を独立したスタッキングコンテキストにし、sticky ヘッダの z-index を右パネル内に閉じ込める
            rightPanel.style.cssText = 'position:relative;z-index:0;padding:0 8px 6px;overflow-y:auto;overflow-x:hidden;box-sizing:border-box;';

            // 開始時刻別の必須 adjust
            const bindTimePanelEvents = function () {
                rightPanel.querySelectorAll('.dsp-time-adj').forEach(function (el) {
                    el.addEventListener('input', function () {
                        if (this.getAttribute('data-missing-bs') === '1') {
                            this.style.background = '#ffebee';
                            return;
                        }
                        const raw = String(this.value).trim();
                        const value = raw === '' ? 0 : Number(raw);
                        this.style.background = Number.isFinite(value) && value !== 0 ? '#fffde7' : '#fff';
                    });
                    el.addEventListener('change', function () {
                        const key = this.getAttribute('data-key');
                        if (!key) return;
                        const scrollTop = rightPanel.scrollTop;
                        const values = getTimeReqAdjust();
                        const raw = String(this.value).trim();
                        const v = raw === '' ? 0 : normalizeTimeAdjDelta(raw);
                        if (v === 0) {
                            delete values[key];
                            this.value = '';
                        } else {
                            values[key] = v;
                            this.value = String(v);
                        }
                        saveTimeReqAdjust(values);
                        renderTimePanel(scrollTop);
                        renderSprCalcBody();
                    });
                });

                rightPanel.querySelector('#time-adj-clear')?.addEventListener('click', function () {
                    const scrollTop = rightPanel.scrollTop;
                    saveTimeReqAdjust({});
                    renderTimePanel(scrollTop);
                    renderSprCalcBody();
                });

                rightPanel.querySelector('#time-adj-csv')?.addEventListener('click', downloadCvpAdjustCsv);
                rightPanel.querySelector('#time-adj-add-csv')?.addEventListener('click', downloadCvpAdditionalCsv);

                rightPanel.querySelector('#dsp-settings-btn')?.addEventListener('click', function (e) {
                    e.stopPropagation();
                    openTimeRangeSettings();
                });
            };

            // Adjust 列（+ Adjustクリア）は SPR算出パネルが開いているときだけ出力する
            const renderTimePanel = function (scrollTop) {
                const showAdjust = getSprCalcPanelOpen();
                rightPanel.innerHTML = buildTimePanelHtml(showAdjust);
                const w = showAdjust ? 470 : 420;
                rightPanel.style.width = w + 'px';
                rightPanel.style.minWidth = w + 'px';
                bindTimePanelEvents();
                if (Number.isFinite(scrollTop)) rightPanel.scrollTop = scrollTop;
            };
            renderTimePanel();

            // SPR算出パネル（左パネルの左側 / 算出ロジックは今後実装）
            const sprCalcPanel = document.createElement('div');
            sprCalcPanel.id = 'dsp-spr-calc-panel';
            const sprBasis = getSprCalcBasis();
            // width は renderSprCalcBody() が表の幅に合わせて上書きする
            sprCalcPanel.style.cssText = 'width:600px;min-width:600px;padding:6px 8px;border-right:2px solid #e3f2fd;max-height:600px;overflow-y:auto;overflow-x:hidden;box-sizing:border-box;';
            sprCalcPanel.innerHTML =
                '<div style="position:sticky;top:-6px;z-index:3;display:flex;align-items:center;justify-content:space-between;margin:0 -8px 6px;padding:6px 8px 4px;background:#fff;border-bottom:2px solid #e0f2f1;">' +
                '<span style="font-weight:bold;color:#00897B;font-size:13px;">SPR算出</span>' +
                '<div style="display:flex;align-items:center;gap:8px;">' +
                '<label style="font-size:10px;color:#555;cursor:pointer;white-space:nowrap;"><input type="radio" name="spr-calc-basis" value="required"' + (sprBasis === 'required' ? ' checked' : '') + ' style="vertical-align:middle;margin:0 2px 0 0;" />必須</label>' +
                '<label style="font-size:10px;color:#555;cursor:pointer;white-space:nowrap;"><input type="radio" name="spr-calc-basis" value="accepted"' + (sprBasis === 'accepted' ? ' checked' : '') + ' style="vertical-align:middle;margin:0 2px 0 0;" />受諾</label>' +
                '<button id="spr-calc-close" style="background:none;border:none;font-size:16px;color:#999;cursor:pointer;line-height:1;padding:0 2px;">×</button>' +
                '</div>' +
                '</div>' +
                '<div id="spr-calc-body"></div>';

            box.appendChild(sprCalcPanel);
            box.appendChild(leftPanel);
            box.appendChild(midPanel);
            box.appendChild(rightPanel);

            const sprCalcBody = sprCalcPanel.querySelector('#spr-calc-body');

            let sprCalcOpen = getSprCalcPanelOpen();
            const applySprCalcVisibility = () => { sprCalcPanel.style.display = sprCalcOpen ? '' : 'none'; };
            applySprCalcVisibility();

            const setSprCalcOpen = (open) => {
                sprCalcOpen = !!open;
                saveSprCalcPanelOpen(sprCalcOpen);
                applySprCalcVisibility();
                renderTimePanel();
            };

            leftPanel.querySelector('#spr-calc-btn')?.addEventListener('click', function () {
                setSprCalcOpen(!sprCalcOpen);
            });
            leftPanel.querySelector('#bogyo-spr-apply-toggle')?.addEventListener('click', function () {
                const next = !getBogyoSprApplyEnabled();
                saveBogyoSprApplyEnabled(next);
                this.setAttribute('aria-pressed', next ? 'true' : 'false');
                this.innerHTML = 'BOGYO SPR<br>' + (next ? 'ON' : 'OFF');
                this.style.background = next ? '#43A047' : '#EF5350';
                refreshCycleValues();
            });
            sprCalcPanel.querySelector('#spr-calc-close')?.addEventListener('click', function () {
                setSprCalcOpen(false);
            });
            sprCalcPanel.querySelectorAll('input[name="spr-calc-basis"]').forEach(function (radio) {
                radio.addEventListener('change', function () {
                    if (!this.checked) return;
                    saveSprCalcBasis(this.value);
                    renderSprCalcBody(sprCalcBody);
                });
            });

            renderSprCalcBody(sprCalcBody);

            leftPanel.querySelector('#cvp-apply-toggle')?.addEventListener('click', function () {
                const next = !getCvpApplyEnabled();
                saveCvpApplyEnabled(next);
                this.textContent = cvpApplyBtnText(next);
                this.style.cssText = cvpApplyBtnStyle(next);
                refreshCycleValues();
            });
            leftPanel.querySelectorAll('.cvp-cycle-toggle').forEach(function (button) {
                button.addEventListener('click', function () {
                    const cycle = this.dataset.cycle;
                    if (!CVP_CYCLE_KEYS.includes(cycle)) return;
                    const enabled = getCvpCycleEnabled();
                    enabled[cycle] = !enabled[cycle];
                    saveCvpCycleEnabled(enabled);
                    this.textContent = enabled[cycle] ? 'ON' : 'OFF';
                    this.style.cssText = cvpCycleBtnStyle(enabled[cycle]);
                    refreshCycleValues();
                });
            });

            // 右上に全体表示/非表示ボタン
            const toggleBtn = document.createElement('button');
            toggleBtn.id = 'dsp-toggle-btn';
            toggleBtn.textContent = '×';
            toggleBtn.style.cssText = 'position:absolute;top:8px;right:8px;display:flex;align-items:center;justify-content:center;min-width:24px;height:20px;padding:0;background:none;border:none;font-size:14px;cursor:pointer;color:#999;font-weight:bold;line-height:20px;box-sizing:border-box;z-index:1;';
            box.style.position = 'fixed';
            box.appendChild(toggleBtn);

            // ×ボタンの左隣にバージョン表示
            const versionLabel = document.createElement('span');
            versionLabel.id = 'dsp-version-label';
            versionLabel.textContent = 'v' + SCRIPT_VERSION;
            versionLabel.style.cssText = 'position:absolute;top:8px;right:36px;display:flex;align-items:center;height:20px;font-size:12px;color:#999;font-weight:bold;line-height:20px;z-index:1;pointer-events:none;';
            box.appendChild(versionLabel);

            document.body.appendChild(box);

            var isHidden = false;
            var hideUI = function () {
                sprCalcPanel.style.display = 'none';
                leftPanel.style.display = 'none';
                midPanel.style.display = 'none';
                rightPanel.style.display = 'none';
                box.style.border = 'none';
                box.style.boxShadow = 'none';
                box.style.background = 'transparent';
                box.style.bottom = 'auto';
                box.style.top = '10px';
                toggleBtn.textContent = 'Cap計算';
                toggleBtn.style.fontSize = '12px';
                toggleBtn.style.height = 'auto';
                toggleBtn.style.lineHeight = 'normal';
                toggleBtn.style.color = '#4CAF50';
                toggleBtn.style.padding = '6px 30px';
                toggleBtn.style.background = '#e8f5e9';
                toggleBtn.style.borderRadius = '4px';
                toggleBtn.style.border = '1px solid #4CAF50';
                toggleBtn.style.whiteSpace = 'nowrap';
                versionLabel.style.display = 'none';
                isHidden = true;
            };
            var showUI = function () {
                applySprCalcVisibility();
                leftPanel.style.display = '';
                midPanel.style.display = '';
                rightPanel.style.display = '';
                box.style.border = '2px solid #4CAF50';
                box.style.boxShadow = '0 2px 10px rgba(0,0,0,0.1)';
                box.style.background = '#fff';
                box.style.top = 'auto';
                box.style.bottom = '20px';
                toggleBtn.textContent = '×';
                toggleBtn.style.fontSize = '14px';
                toggleBtn.style.height = '20px';
                toggleBtn.style.lineHeight = '20px';
                toggleBtn.style.color = '#999';
                toggleBtn.style.padding = '0';
                toggleBtn.style.background = 'none';
                toggleBtn.style.borderRadius = '0';
                toggleBtn.style.border = 'none';
                toggleBtn.style.whiteSpace = '';
                versionLabel.style.display = '';
                isHidden = false;
            };
            toggleBtn.addEventListener('click', function () {
                if (isHidden) { showUI(); } else { hideUI(); }
            });

            // 左パネル・中パネルの「本来の高さ」を基準に、右パネル / SPR算出パネルの高さを合わせる。
            // box は align-items:stretch なので、そのまま offsetHeight を測ると
            // 一番高いパネル（＝右パネル）に引き伸ばされた値になり、左・中パネルの下に余白ができる。
            // いったん align-items:flex-start にして、引き伸ばされる前の高さを測ってから適用する。
            var syncPanelHeights = function () {
                if (isHidden) return;

                // 前回適用した高さを解除してから素の高さを測る
                rightPanel.style.height = '';
                rightPanel.style.maxHeight = '';
                sprCalcPanel.style.height = '';
                sprCalcPanel.style.maxHeight = '';

                const prevAlign = box.style.alignItems;
                box.style.alignItems = 'flex-start';
                // leftPanel / midPanel は max-height:600px なので、ここでは min(内容, 600) が取れる
                const base = Math.max(leftPanel.offsetHeight, midPanel.offsetHeight);
                box.style.alignItems = prevAlign || 'stretch';

                if (base > 0) {
                    rightPanel.style.height = base + 'px';
                    rightPanel.style.maxHeight = base + 'px';
                    sprCalcPanel.style.height = base + 'px';
                    sprCalcPanel.style.maxHeight = base + 'px';
                }
            };

            setTimeout(syncPanelHeights, 0);

            // ---- イベント登録 ----
            getActivePrimaryCycleKeys().forEach(function (ssd) {
                const multEl = document.getElementById('mult-' + ssd);
                const adjEl = document.getElementById('adj-' + ssd);
                const softAdjEl = document.getElementById('soft-adj-' + ssd);

                if (multEl) {
                    multEl.addEventListener('change', function () {
                        const mv = getSSDMultipliers();
                        mv[ssd] = Math.round((+this.value || 1) * 10) / 10;
                        this.value = mv[ssd].toFixed(1);
                        saveSSDMultipliers(mv);
                        refreshCycleValues();
                        if (!getSprCalcApply()) renderSprCalcBody();
                    });
                }

                if (adjEl) {
                    adjEl.addEventListener('change', function () {
                        const av = getSSDAdjustments();
                        av[ssd] = +this.value || 0;
                        saveSSDAdjustments(av);
                        refreshCycleValues();
                    });
                }

                if (softAdjEl) {
                    softAdjEl.addEventListener('change', function () {
                        const av = getSSDSoftAdjustments();
                        av[ssd] = +this.value || 0;
                        saveSSDSoftAdjustments(av);
                        refreshCycleValues();
                    });
                }
            });

            var actSprMessage = '';
            var bsSheetMessage = '';

            var processSPRExcelData = function (data, showAlert) {
                try {
                    var arr = new Uint8Array(data);
                    var wb = XLSX.read(arr, { type: 'array' });
                    var ws = wb.Sheets[wb.SheetNames[0]];
                    var json = XLSX.utils.sheet_to_json(ws, { header: 1 });
                    if (!json || json.length < 7) {
                        if (showAlert) alert('Excelの行数が不足しています（7行以上必要）');
                        return;
                    }
                    // キャッシュに保存
                    try { localStorage.setItem('dsp-spr-excel-cache', JSON.stringify(json)); } catch (e2) { }

                    // ActSPRシート → SPR設定（Lengthごと）
                    actSprMessage = '';
                    var actName = null;
                    for (var si = 0; si < wb.SheetNames.length; si++) {
                        if (String(wb.SheetNames[si]).trim().toLowerCase() === 'actspr') { actName = wb.SheetNames[si]; break; }
                    }
                    if (actName) {
                        var actJson = XLSX.utils.sheet_to_json(wb.Sheets[actName], { header: 1 });
                        var applied = applyActSprFromSheetJson(actJson);
                        actSprMessage = applied > 0
                            ? '\nActSPR: ' + applied + ' Cycle分のSPRを反映しました。'
                            : '\nActSPRシートから値を読み取れませんでした。';
                        renderSprCalcBody();
                    } else {
                        actSprMessage = '\nActSPRシートが見つかりませんでした。';
                    }

                    // BSシート → SUIに存在しない最長BlockのAdjust用候補
                    bsSheetMessage = '';
                    var bsName = null;
                    for (var bi = 0; bi < wb.SheetNames.length; bi++) {
                        if (String(wb.SheetNames[bi]).trim().toLowerCase() === 'bs') { bsName = wb.SheetNames[bi]; break; }
                    }
                    if (bsName) {
                        var bsJson = XLSX.utils.sheet_to_json(wb.Sheets[bsName], { header: 1, defval: '' });
                        var bsRows = parseBsSheetJson(bsJson);
                        saveBsSheetRows(bsRows);
                        bsSheetMessage = bsRows.length > 0
                            ? '\nBS: ' + bsRows.length + '行をAdjust候補として読み込みました。'
                            : '\nBSシートから必要な列または値を読み取れませんでした。';
                    } else {
                        saveBsSheetRows([]);
                    }

                    applySPRFromJson(json, showAlert);
                    lastRenderSignature = '';
                    calculateAndDisplay();
                } catch (err) {
                    if (showAlert) alert('Excel読み込みエラー: ' + err.message);
                }
            };

            var applySPRFromJson = function (json, showAlert) {
                if (!json || json.length < 7) return;
                if (isEightSectorMode()) {
                    // 既存6 Sector形式のSPR/CVP値はSSDFへ推測マッピングしない。
                    saveCvpVol(getCvpVolDefaults());
                    renderSprCalcBody();
                    applyDerivedSprToMultipliers();
                    if (showAlert) alert('8 Sectorでは既存6 Sector形式のSPR/CVP値を割り当てません。\nSSDF名のActSPRシートだけを反映します。' + actSprMessage + bsSheetMessage);
                    return;
                }
                var headerRow = json[0];
                var selectedText = getSelectedDateText();
                var md = parseMonthDayFromText(selectedText);
                if (!md) {
                    if (showAlert) alert('現在の日付が取得できません');
                    return;
                }
                var colIdx = -1;
                for (var c = 0; c < headerRow.length; c++) {
                    var cell = headerRow[c];
                    if (!cell) continue;
                    var cellDate = null;
                    if (typeof cell === 'number') {
                        cellDate = new Date((cell - 25569) * 86400 * 1000);
                    } else if (typeof cell === 'string') {
                        cellDate = new Date(cell);
                    }
                    if (cellDate && !isNaN(cellDate.getTime())) {
                        if (cellDate.getMonth() + 1 === md.month && cellDate.getDate() === md.day) {
                            colIdx = c;
                            break;
                        }
                    }
                }
                if (colIdx < 0) {
                    // 該当日付なし：SPR/CVP全て0にする
                    var mv = getSSDMultipliers();
                    for (var ri = 0; ri < getActivePrimaryCycleKeys().length; ri++) {
                        mv[getActivePrimaryCycleKeys()[ri]] = 0;
                        var eli = document.getElementById('mult-' + getActivePrimaryCycleKeys()[ri]);
                        if (eli) eli.value = '0.0';
                    }
                    saveSSDMultipliers(mv);
                    var ov0 = getC1C3Overrides();
                    var cvpKeys0 = ['SSD_C1_1', 'SSD_C1_1B', 'SSD_C3_3B', 'SSD_C3_4'];
                    var cvpIds0 = ['cvp-SSD_C1_1', 'cvp-SSD_C1_1B', 'cvp-SSD_C3_3B', 'cvp-SSD_C3_4'];
                    for (var zi = 0; zi < cvpKeys0.length; zi++) {
                        ov0[cvpKeys0[zi]] = 0;
                        var ze = document.getElementById(cvpIds0[zi]);
                        if (ze) ze.value = 0;
                    }
                    ov0['SSD_C1'] = 0;
                    ov0['SSD_C3'] = 0;
                    saveC1C3Overrides(ov0);
                    saveCvpVol(getCvpVolDefaults());
                    refreshCycleValues();
                    renderSprCalcBody();
                    if (showAlert) alert('該当日付の列が見つかりません（' + md.month + '月' + md.day + '日）。SPR/CVPを0に設定しました。');
                    return;
                }
                var mv = getSSDMultipliers();
                for (var r = 1; r <= 6 && r < json.length; r++) {
                    var val = json[r][colIdx];
                    var ssd = getActivePrimaryCycleKeys()[r - 1];
                    if (ssd) {
                        mv[ssd] = (val !== undefined && val !== null && val !== '') ? Math.round(Number(val) * 10) / 10 || 0 : 0;
                        var el = document.getElementById('mult-' + ssd);
                        if (el) el.value = mv[ssd].toFixed(1);
                    }
                }
                saveSSDMultipliers(mv);
                // 反映ONのときは「ファイルの値」を復元用として保持し、その上で算出SPRを反映
                if (getSprCalcApply()) saveSprCalcMultBackup(mv);

                // 11〜16行目: CVP値をc1c3 overridesに反映
                // 行11=SSD_1→SSD_C1_1, 行12=SSD_1_B→SSD_C1_1B, 行15=SSD_3_B→SSD_C3_3B, 行16=SSD_4→SSD_C3_4
                var cvpMapping = [
                    { row: 10, key: 'SSD_C1_1', inputId: 'cvp-SSD_C1_1' },
                    { row: 11, key: 'SSD_C1_1B', inputId: 'cvp-SSD_C1_1B' },
                    { row: 14, key: 'SSD_C3_3B', inputId: 'cvp-SSD_C3_3B' },
                    { row: 15, key: 'SSD_C3_4', inputId: 'cvp-SSD_C3_4' }
                ];
                var ov = getC1C3Overrides();
                for (var ci = 0; ci < cvpMapping.length; ci++) {
                    var map = cvpMapping[ci];
                    if (map.row < json.length) {
                        var cvpVal = json[map.row][colIdx];
                        var numVal = (cvpVal !== undefined && cvpVal !== null && cvpVal !== '') ? Math.floor(Number(cvpVal)) || 0 : 0;
                        ov[map.key] = numVal;
                        var cvpEl = document.getElementById(map.inputId);
                        if (cvpEl) cvpEl.value = numVal;
                    }
                }
                ov['SSD_C1'] = (ov['SSD_C1_1'] || 0) + (ov['SSD_C1_1B'] || 0);
                ov['SSD_C3'] = (ov['SSD_C3_3B'] || 0) + (ov['SSD_C3_4'] || 0);
                saveC1C3Overrides(ov);

                // 19〜24行目: CVP Vol（SPR算出パネルのVol Gap用）
                var cv = {};
                for (var vi = 0; vi < getActivePrimaryCycleKeys().length; vi++) {
                    var vrow = json[18 + vi];
                    var vval = vrow ? vrow[colIdx] : null;
                    var vnum = (vval !== undefined && vval !== null && vval !== '') ? Math.round(Number(vval)) : 0;
                    cv[getActivePrimaryCycleKeys()[vi]] = Number.isFinite(vnum) && vnum > 0 ? vnum : 0;
                }
                saveCvpVol(cv);

                refreshCycleValues();
                renderSprCalcBody();
                applyDerivedSprToMultipliers();
                if (showAlert) alert('SPR/CVPを反映しました。' + actSprMessage + bsSheetMessage);
            };

            // 日付変更時にキャッシュからSPR自動反映
            var applySPRFromCache = function () {
                try {
                    var cached = localStorage.getItem('dsp-spr-excel-cache');
                    if (!cached) return;
                    var json = JSON.parse(cached);
                    applySPRFromJson(json, false);
                } catch (e3) { }
            };
            applySPRFromCache();
            applyDerivedSprToMultipliers();

            // 最新の処理関数を永続ファイル入力へ渡す
            sprFileProcessor = processSPRExcelData;

            document.getElementById('spr-file-btn')?.addEventListener('click', function () {
                sprFileDialogOpen = true;
                getSprFileInput().click();
            });

            document.getElementById('adj-reset-btn')?.addEventListener('click', function () {
                const reset = Object.assign({}, isEightSectorMode() ? SSDF_ADJUSTMENT_DEFAULTS : SSD_ADJUSTMENT_DEFAULTS);
                saveSSDAdjustments(reset);

                getActivePrimaryCycleKeys().forEach(function (ssd) {
                    const el = document.getElementById('adj-' + ssd);
                    if (el) el.value = 0;
                });

                // 6 SectorのCVP Buffer（下段の赤枠4項目）も保存値ごと0へ戻す
                if (!isEightSectorMode()) {
                    const ov = getC1C3Overrides();
                    CVP_BUFFER_OVERRIDE_KEYS.forEach(function (key) {
                        ov[key] = 0;
                    });
                    saveC1C3Overrides(ov);

                    ['cvp-buf-1', 'cvp-buf-1b', 'cvp-buf-3b', 'cvp-buf-4'].forEach(function (id) {
                        const el = document.getElementById(id);
                        if (el) el.value = 0;
                    });
                }

                refreshCycleValues();
            });

            document.getElementById('soft-adj-reset-btn')?.addEventListener('click', function () {
                const reset = Object.assign({}, isEightSectorMode() ? SSDF_ADJUSTMENT_DEFAULTS : SSD_SOFT_ADJUSTMENT_DEFAULTS);
                saveSSDSoftAdjustments(reset);

                getActivePrimaryCycleKeys().forEach(function (ssd) {
                    const el = document.getElementById('soft-adj-' + ssd);
                    if (el) el.value = 0;
                });

                refreshCycleValues();
            });

            ['SSD_C1_1', 'SSD_C1_1B', 'SSD_C3_3B', 'SSD_C3_4'].forEach(function (key) {
                var el = document.getElementById('cvp-' + key);
                if (el) {
                    el.addEventListener('change', function () {
                        var ov = getC1C3Overrides();
                        ov[key] = +this.value || 0;
                        ov['SSD_C1'] = (ov['SSD_C1_1'] || 0) + (ov['SSD_C1_1B'] || 0);
                        ov['SSD_C3'] = (ov['SSD_C3_3B'] || 0) + (ov['SSD_C3_4'] || 0);
                        saveC1C3Overrides(ov);
                        refreshCycleValues();
                    });
                }
            });

            // CVP Buffer イベントリスナー
            var cvpBufMap = [
                { id: 'cvp-buf-1', key: 'CVP_BUF_1' },
                { id: 'cvp-buf-1b', key: 'CVP_BUF_1B' },
                { id: 'cvp-buf-3b', key: 'CVP_BUF_3B' },
                { id: 'cvp-buf-4', key: 'CVP_BUF_4' }
            ];
            cvpBufMap.forEach(function (item) {
                var el = document.getElementById(item.id);
                if (el) {
                    el.addEventListener('change', function () {
                        var ov = getC1C3Overrides();
                        ov[item.key] = +this.value || 0;
                        saveC1C3Overrides(ov);
                        refreshCycleValues();
                    });
                }
            });

            document.getElementById('soft-pct-input')?.addEventListener('change', function () {
                saveSoftPct(Number(this.value) || 0);
                refreshCycleValues();
            });

            document.getElementById('hard-pct-input')?.addEventListener('change', function () {
                saveHardPct(Number(this.value) || 0);
                refreshCycleValues();
            });

            document.getElementById('bogyo-spr-btn')?.addEventListener('click', async function () {
                const button = this;
                const selectedDateText = getSelectedDateText();
                if (!parseMonthDayFromText(selectedDateText)) {
                    alert('SUIで選択中の日付を取得できませんでした。');
                    return;
                }

                const nodeCode = getStationCodeFromSelectorTitle();
                if (!nodeCode) {
                    alert('SUIで選択中のNodeを取得できませんでした。');
                    return;
                }

                const dateValue = formatYMD(resolveBaseDateFromSelectedTab(selectedDateText));
                const requestId = Date.now() + '-' + Math.random().toString(36).slice(2);
                button.disabled = true;
                button.textContent = '参照中…';
                button.style.opacity = '0.7';
                let bogyoTabHandle = null;

                try {
                    GM_deleteValue('schedulingui-bogyo-spr-result');
                    GM_setValue('schedulingui-bogyo-spr-request', JSON.stringify({
                        requestId,
                        date: dateValue,
                        node: nodeCode,
                        requestedAt: Date.now()
                    }));

                    const bogyoUrl = new URL(BOGYO_CAP_SET_URL);
                    bogyoUrl.searchParams.set('suiSpr', '1');
                    bogyoUrl.searchParams.set('suiDate', dateValue);
                    bogyoUrl.searchParams.set('suiNode', nodeCode);
                    bogyoUrl.searchParams.set('suiRequest', requestId);
                    if (typeof GM_openInTab === 'function') {
                        bogyoTabHandle = GM_openInTab(bogyoUrl.toString(), { active: false, insert: true, setParent: true });
                    } else {
                        bogyoTabHandle = window.open(bogyoUrl.toString(), '_blank');
                    }

                    const startedAt = Date.now();
                    let result = null;
                    while (Date.now() - startedAt < 150000) {
                        await new Promise(resolve => setTimeout(resolve, 250));
                        const raw = GM_getValue('schedulingui-bogyo-spr-result', '');
                        if (!raw) continue;
                        try {
                            const candidate = JSON.parse(raw);
                            if (candidate && candidate.requestId === requestId) {
                                result = candidate;
                                break;
                            }
                        } catch (error) { }
                    }

                    if (!result) throw new Error('BOGYOからのSPR応答がタイムアウトしました');
                    if (result.error) throw new Error(result.error);
                    if (!result.values || typeof result.values !== 'object') throw new Error('BOGYOのSPRデータを取得できませんでした');

                    saveBogyoSprValues(dateValue, nodeCode, result.values);
                    getActivePrimaryCycleKeys().forEach(cycle => {
                        const cycleValues = result.values[cycle] || {};
                        ['van', 'car', 'dsp'].forEach(type => {
                            const input = document.getElementById('bogyo-spr-' + type + '-' + cycle);
                            if (input) input.value = formatBogyoSprValue(cycleValues[type]);
                        });
                    });
                    refreshCycleValues();
                    button.textContent = '反映完了';
                    console.info('[SchedulingUI] BOGYO SPRを反映しました:', dateValue, nodeCode, result.values);
                    try {
                        if (bogyoTabHandle && typeof bogyoTabHandle.close === 'function') bogyoTabHandle.close();
                    } catch (closeError) {
                        console.warn('[SchedulingUI] BOGYOタブを閉じられませんでした', closeError);
                    }
                } catch (error) {
                    console.error('[SchedulingUI] BOGYO SPR参照に失敗しました', error);
                    alert('BOGYOのSPR参照に失敗しました。\n' + error.message);
                    button.textContent = '参照失敗';
                } finally {
                    try { GM_deleteValue('schedulingui-bogyo-spr-result'); } catch (error) { }
                    button.disabled = false;
                    button.style.opacity = '1';
                    window.setTimeout(() => {
                        if (button.isConnected) button.textContent = 'BOGYO参照';
                    }, 1500);
                }
            });

            document.getElementById('dl-btn')?.addEventListener('click', function () {
                const selectedDateText = getSelectedDateText();
                if (!parseMonthDayFromText(selectedDateText)) {
                    alert('SUIで選択中の日付を取得できませんでした。');
                    return;
                }

                const nodeCode = getStationCodeFromSelectorTitle();
                if (!nodeCode) {
                    alert('SUIで選択中のNodeを取得できませんでした。');
                    return;
                }

                const selectedDate = resolveBaseDateFromSelectedTab(selectedDateText);
                const dateValue = selectedDate.getFullYear() + '-'
                    + String(selectedDate.getMonth() + 1).padStart(2, '0') + '-'
                    + String(selectedDate.getDate()).padStart(2, '0');
                const bogyoCaps = buildBogyoCycleCaps();
                if (Object.keys(bogyoCaps).length === 0) {
                    alert('BOGYOへ連携するCycle別Soft/Hard値を取得できませんでした。');
                    return;
                }
                try {
                    GM_setValue('schedulingui-bogyo-capset-request', JSON.stringify({
                        date: dateValue,
                        node: nodeCode,
                        caps: bogyoCaps,
                        requestedAt: Date.now()
                    }));
                } catch (error) {
                    console.warn('[SchedulingUI] BOGYO連携データを保存できませんでした', error);
                }

                const bogyoUrl = new URL(BOGYO_CAP_SET_URL);
                bogyoUrl.searchParams.set('suiAuto', '1');
                bogyoUrl.searchParams.set('suiDate', dateValue);
                bogyoUrl.searchParams.set('suiNode', nodeCode);
                window.open(bogyoUrl.toString(), '_blank', 'noopener,noreferrer');
            });
            document.getElementById('dl-fill-btn')?.addEventListener('click', startFillSummaryDownload);
            document.getElementById('dl-1d-btn')?.addEventListener('click', downloadOneDayExcel);
            document.getElementById('dl-future-req-btn')?.addEventListener('click', downloadFutureRequiredExcel);

            setFutureDownloadButtonState(isFutureRequiredDownloading);

            // 日付変更時にキャッシュからSPR自動反映
            try {
                var cached = localStorage.getItem('dsp-spr-excel-cache');
                if (cached && !isEightSectorMode()) {
                    var json = JSON.parse(cached);
                    if (json && json.length >= 7) {
                        var headerRow = json[0];
                        var selectedText = getSelectedDateText();
                        var md = parseMonthDayFromText(selectedText);
                        if (md) {
                            var colIdx = -1;
                            for (var c = 0; c < headerRow.length; c++) {
                                var cell = headerRow[c];
                                if (!cell) continue;
                                var cellDate = null;
                                if (typeof cell === 'number') {
                                    cellDate = new Date((cell - 25569) * 86400 * 1000);
                                } else if (typeof cell === 'string') {
                                    cellDate = new Date(cell);
                                }
                                if (cellDate && !isNaN(cellDate.getTime())) {
                                    if (cellDate.getMonth() + 1 === md.month && cellDate.getDate() === md.day) {
                                        colIdx = c;
                                        break;
                                    }
                                }
                            }
                            if (colIdx >= 0) {
                                var mv = getSSDMultipliers();
                                for (var r = 1; r <= 6 && r < json.length; r++) {
                                    var val = json[r][colIdx];
                                    var ssd = getActivePrimaryCycleKeys()[r - 1];
                                    if (ssd) {
                                        mv[ssd] = (val !== undefined && val !== null && val !== '') ? Math.round(Number(val) * 10) / 10 || 0 : 0;
                                        var el = document.getElementById('mult-' + ssd);
                                        if (el) el.value = mv[ssd].toFixed(1);
                                    }
                                }
                                saveSSDMultipliers(mv);
                                // 反映ONのときはファイルの値を復元用に保持
                                if (getSprCalcApply()) saveSprCalcMultBackup(mv);

                                // CVP値も反映 (行11,12,15,16 → 0-indexed: 10,11,14,15)
                                var cvpMap = [
                                    { row: 10, key: 'SSD_C1_1', inputId: 'cvp-SSD_C1_1' },
                                    { row: 11, key: 'SSD_C1_1B', inputId: 'cvp-SSD_C1_1B' },
                                    { row: 14, key: 'SSD_C3_3B', inputId: 'cvp-SSD_C3_3B' },
                                    { row: 15, key: 'SSD_C3_4', inputId: 'cvp-SSD_C3_4' }
                                ];
                                var ov2 = getC1C3Overrides();
                                for (var ci2 = 0; ci2 < cvpMap.length; ci2++) {
                                    var m2 = cvpMap[ci2];
                                    if (m2.row < json.length) {
                                        var cv = json[m2.row][colIdx];
                                        var nv = (cv !== undefined && cv !== null && cv !== '') ? Math.floor(Number(cv)) || 0 : 0;
                                        ov2[m2.key] = nv;
                                        var ce = document.getElementById(m2.inputId);
                                        if (ce) ce.value = nv;
                                    }
                                }
                                ov2['SSD_C1'] = (ov2['SSD_C1_1'] || 0) + (ov2['SSD_C1_1B'] || 0);
                                ov2['SSD_C3'] = (ov2['SSD_C3_3B'] || 0) + (ov2['SSD_C3_4'] || 0);
                                saveC1C3Overrides(ov2);

                                refreshCycleValues();
                            }
                        }
                    }
                }
            } catch (e_cache) { }

            // キャッシュ反映で上書きされた後に、算出SPRの反映（ON時）を最後に適用する
            applyDerivedSprToMultipliers();
        };

        // 描画中の再入を防ぐ（描画途中の refreshCycleValues → renderUI で二重表示になるのを防止）
        const renderUI = () => {
            if (isRenderingUI) return;
            isRenderingUI = true;
            try {
                renderUIInternal();
            } finally {
                isRenderingUI = false;
            }
        };

        // === 初期化 ===
        const init = () => {
            // ファイルダイアログのフラグが残らないようにする保険
            window.addEventListener('focus', function () {
                setTimeout(function () { sprFileDialogOpen = false; }, 300);
            });

            setTimeout(() => {
                calculateAndDisplay();
                startObserver();
                console.log('[SchedulingUI v' + SCRIPT_VERSION + '] 起動完了');
            }, 1000);
        };

        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', init);
        } else {
            init();
        }
    })();
}
// ==UserScript==
// @name         SchedulingUI
// @namespace    https://github.com/yuyna-amazon/SchedulingUI
// @version      24.3
// @description  Amazon Logistics SchedulingUI
// @author       yuyna
// @icon         https://www.google.com/s2/favicons?sz=64&domain=amazon.com
// @match        https://logistics.amazon.co.jp/internal/scheduling/dsps*
// @match        https://bogyov2.harmony.a2z.com/*
// @updateURL    https://raw.githubusercontent.com/yuyna-amazon/SchedulingUI/main/SchedulingUI.user.js
// @downloadURL  https://raw.githubusercontent.com/yuyna-amazon/SchedulingUI/main/SchedulingUI.user.js
// @grant        GM_info
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_openInTab
// @grant        GM_addStyle
// @require      https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js
// @require      https://cdnjs.cloudflare.com/ajax/libs/exceljs/4.4.0/exceljs.min.js
// ==/UserScript==

if (window.location.hostname === 'bogyov2.harmony.a2z.com') {
    const bogyoParams = new URLSearchParams(window.location.search);
    let hasPendingSprRequest = false;
    try {
        const pendingSprValue = GM_getValue('schedulingui-bogyo-spr-request', '');
        const pendingSprRequest = pendingSprValue ? JSON.parse(pendingSprValue) : null;
        hasPendingSprRequest = !!(pendingSprRequest
            && Number.isFinite(pendingSprRequest.requestedAt)
            && Date.now() - pendingSprRequest.requestedAt < 5 * 60 * 1000);
    } catch (error) { }
    if (bogyoParams.get('suiSpr') === '1' || hasPendingSprRequest) {
        initBogyoSprReference();
    } else {
        initBogyoCapSetAutomation();
    }
} else {
    newFunction();
}

async function initBogyoSprReference() {
    'use strict';

    const requestStorageKey = 'schedulingui-bogyo-spr-request';
    const resultStorageKey = 'schedulingui-bogyo-spr-result';
    const params = new URLSearchParams(window.location.search);
    let savedRequest = null;
    try {
        const savedValue = GM_getValue(requestStorageKey, '');
        savedRequest = savedValue ? JSON.parse(savedValue) : null;
    } catch (error) {
        console.warn('[SchedulingUI] BOGYO SPR参照リクエストを読み取れませんでした', error);
    }

    const savedRequestIsFresh = savedRequest
        && Number.isFinite(savedRequest.requestedAt)
        && Date.now() - savedRequest.requestedAt < 5 * 60 * 1000;
    const targetDate = params.get('suiDate') || (savedRequestIsFresh ? savedRequest.date : '');
    const targetNode = (params.get('suiNode') || (savedRequestIsFresh ? savedRequest.node : '') || '').trim().toUpperCase();
    const requestId = params.get('suiRequest') || (savedRequestIsFresh ? savedRequest.requestId : '');
    if (!targetDate || !targetNode || !requestId) return;

    const cleanUrl = new URL(window.location.href);
    ['suiSpr', 'suiDate', 'suiNode', 'suiRequest'].forEach(key => cleanUrl.searchParams.delete(key));
    window.history.replaceState(null, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);

    const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
    const normalizeText = (value) => String(value || '').replace(/\s+/g, ' ').trim();
    const normalizeHeader = (value) => normalizeText(value).toLowerCase();
    const normalizeDateKey = (value) => {
        const match = /(\d{4})\D+(\d{1,2})\D+(\d{1,2})/.exec(normalizeText(value));
        return match
            ? match[1] + '-' + match[2].padStart(2, '0') + '-' + match[3].padStart(2, '0')
            : normalizeText(value);
    };
    const isVisible = (element) => !!(element && (element.offsetWidth || element.offsetHeight || element.getClientRects().length));
    const waitFor = async (getter, timeoutMs = 30000, intervalMs = 150) => {
        const startedAt = Date.now();
        while (Date.now() - startedAt < timeoutMs) {
            const result = getter();
            if (result) return result;
            await sleep(intervalMs);
        }
        return null;
    };
    const findVisibleButtonByText = (pattern) => Array.from(document.querySelectorAll('button'))
        .find(button => isVisible(button) && pattern.test(normalizeText(button.textContent)));
    const clickLikeUser = (element) => {
        element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        element.focus({ preventScroll: true });
        const base = { bubbles: true, cancelable: true, composed: true, button: 0 };
        if (typeof PointerEvent === 'function') {
            element.dispatchEvent(new PointerEvent('pointerdown', { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 1 }));
        }
        element.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
        if (typeof PointerEvent === 'function') {
            element.dispatchEvent(new PointerEvent('pointerup', { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 0 }));
        }
        element.dispatchEvent(new MouseEvent('mouseup', { ...base, buttons: 0 }));
        element.dispatchEvent(new MouseEvent('click', { ...base, buttons: 0 }));
    };
    const findSelectedToken = (value) => Array.from(document.querySelectorAll('[role="group"][aria-label]'))
        .find(token => isVisible(token) &&
            normalizeText(token.getAttribute('aria-label')).toUpperCase() === String(value).toUpperCase());
    const clearOtherNodeTokens = async () => {
        const stationPattern = /^[A-Z0-9]{3,8}$/;
        const tokens = Array.from(document.querySelectorAll('[role="group"][aria-label]'))
            .filter(token => isVisible(token))
            .filter(token => stationPattern.test(normalizeText(token.getAttribute('aria-label')).toUpperCase()))
            .filter(token => normalizeText(token.getAttribute('aria-label')).toUpperCase() !== targetNode);
        for (const token of tokens) {
            const label = normalizeText(token.getAttribute('aria-label')).toUpperCase();
            const dismissButton = token.querySelector('button, [role="button"]');
            if (!dismissButton) continue;
            clickLikeUser(dismissButton);
            await waitFor(() => {
                const current = Array.from(document.querySelectorAll('[role="group"][aria-label]'))
                    .find(candidate => isVisible(candidate) &&
                        normalizeText(candidate.getAttribute('aria-label')).toUpperCase() === label);
                return current ? null : true;
            }, 5000);
            await sleep(300);
        }
    };
    const findVisibleDropdownChoices = (trigger) => {
        const triggerRect = trigger.getBoundingClientRect();
        const listboxes = Array.from(document.querySelectorAll('[role="listbox"]'))
            .filter(listbox => isVisible(listbox))
            .filter(listbox => {
                const rect = listbox.getBoundingClientRect();
                const verticallyNear = rect.bottom >= triggerRect.top - 4 && rect.top - triggerRect.bottom < 700;
                const horizontallyAligned = rect.right > triggerRect.left && rect.left < triggerRect.right;
                return verticallyNear && horizontallyAligned;
            })
            .sort((a, b) => Math.abs(a.getBoundingClientRect().top - triggerRect.bottom) -
                Math.abs(b.getBoundingClientRect().top - triggerRect.bottom));
        const listbox = listboxes[0];
        if (!listbox) return [];

        let choices = Array.from(listbox.querySelectorAll('[role="option"]'));
        if (!choices.length) choices = Array.from(listbox.querySelectorAll('li'));
        return choices.filter(element => normalizeText(element.getAttribute('aria-label') || element.textContent));
    };
    const findVisibleDropdownChoice = (trigger, value) => {
        const expected = normalizeText(value).toUpperCase();
        return findVisibleDropdownChoices(trigger)
            .find(element => normalizeText(element.getAttribute('aria-label') || element.textContent).toUpperCase() === expected) || null;
    };
    const selectBogyoNode = async () => {
        await clearOtherNodeTokens();
        if (findSelectedToken(targetNode)) return;
        const getReadyNodeButton = () => {
            const button = findVisibleButtonByText(/^select\s+nodes?$/i);
            if (!button || button.disabled || button.getAttribute('aria-disabled') === 'true') return null;
            return button;
        };
        let nodeButton = await waitFor(getReadyNodeButton, 30000);
        if (!nodeButton) throw new Error('Nodeの選択ボタンが操作可能になりませんでした');

        let dropdownOpen = null;
        for (let attempt = 0; attempt < 3 && !dropdownOpen; attempt++) {
            nodeButton = await waitFor(getReadyNodeButton, 5000);
            if (!nodeButton) break;
            if (nodeButton.getAttribute('aria-expanded') !== 'true') {
                if (attempt === 0) clickLikeUser(nodeButton);
                else nodeButton.click();
            }
            dropdownOpen = await waitFor(() => {
                const current = getReadyNodeButton();
                return current && current.getAttribute('aria-expanded') === 'true' ? current : null;
            }, 5000);
            if (!dropdownOpen) await sleep(500);
        }
        if (!dropdownOpen) throw new Error('Nodeのドロップダウンが開きませんでした');

        const nodeOption = await waitFor(() => findVisibleDropdownChoice(dropdownOpen, targetNode), 10000);
        if (!nodeOption) throw new Error('Node「' + targetNode + '」が候補に見つかりませんでした');
        await sleep(300);
        clickLikeUser(nodeOption);

        const selected = await waitFor(() => findSelectedToken(targetNode), 10000);
        if (!selected) throw new Error('Node「' + targetNode + '」を選択できませんでした');
        await sleep(300);
    };
    const prepareBogyoSprView = async () => {
        const capUpliftTab = await waitFor(() =>
            document.querySelector('button[data-testid="CAP_UPLIFT"]') ||
            Array.from(document.querySelectorAll('button[role="tab"]'))
                .find(button => normalizeText(button.textContent) === 'Cap Uplift'),
        10000);
        if (!capUpliftTab) throw new Error('Cap Upliftタブが見つかりませんでした');
        if (capUpliftTab.getAttribute('aria-selected') !== 'true') {
            clickLikeUser(capUpliftTab);
            const selected = await waitFor(() => {
                const current = document.querySelector('button[data-testid="CAP_UPLIFT"]');
                return current && current.getAttribute('aria-selected') === 'true';
            }, 10000);
            if (!selected) throw new Error('Cap Upliftタブへ切り替えられませんでした');
        }
        await sleep(500);

        await selectBogyoNode();
        const nodeButton = findVisibleButtonByText(/^select\s+nodes?$/i);
        if (nodeButton?.getAttribute('aria-expanded') === 'true') {
            clickLikeUser(nodeButton);
            await waitFor(() => {
                const current = findVisibleButtonByText(/^select\s+nodes?$/i);
                return current && current.getAttribute('aria-expanded') !== 'true';
            }, 5000);
        }
        await sleep(500);
    };
    let observedSprStations = [];
    const readSprTable = () => {
        const tables = Array.from(document.querySelectorAll('table'));
        for (const table of tables) {
            const rows = Array.from(table.querySelectorAll('tbody tr'));
            if (!rows.length) continue;
            const headers = Array.from(table.querySelectorAll('thead th')).map(th => normalizeHeader(th.textContent));
            const dateIndex = headers.indexOf('ofd date');
            const stationIndex = headers.indexOf('station');
            const cycleIndex = headers.indexOf('cycle name');
            const serviceIndex = headers.indexOf('service type');
            const sprIndex = headers.indexOf('spr');
            if ([dateIndex, stationIndex, cycleIndex, serviceIndex, sprIndex].some(index => index < 0)) continue;

            const dateRows = rows.filter(row => {
                const cells = row.querySelectorAll('td');
                return normalizeDateKey(cells[dateIndex]?.textContent) === normalizeDateKey(targetDate);
            });
            const pageStations = dateRows.map(row => {
                const cells = row.querySelectorAll('td');
                return normalizeText(cells[stationIndex]?.textContent).toUpperCase();
            }).filter(Boolean);
            observedSprStations = Array.from(new Set(observedSprStations.concat(pageStations)));
            const matchingRows = dateRows.filter(row => {
                const cells = row.querySelectorAll('td');
                return normalizeText(cells[stationIndex]?.textContent).toUpperCase() === targetNode;
            });
            return { table, matchingRows, cycleIndex, serviceIndex, sprIndex };
        }
        return null;
    };
    const appendSprValues = (tableInfo, values) => {
        tableInfo.matchingRows.forEach(row => {
            const cells = row.querySelectorAll('td');
            const cycle = normalizeText(cells[tableInfo.cycleIndex]?.textContent).toUpperCase();
            const service = normalizeText(cells[tableInfo.serviceIndex]?.textContent)
                .replace(/_/g, ' ')
                .replace(/\s+/g, ' ')
                .toUpperCase();
            const sprText = normalizeText(cells[tableInfo.sprIndex]?.textContent).replace(/,/g, '');
            const spr = Number(sprText);
            if (!cycle || !Number.isFinite(spr)) return;

            let type = '';
            if (service === 'AMFLEX KEI VAN') type = 'van';
            else if (service === 'AMFLEX KEI CAR') type = 'car';
            else if (service === 'STANDARD PARCEL') type = 'dsp';
            if (!type) return;

            if (!values[cycle]) values[cycle] = {};
            values[cycle][type] = spr;
        });
    };
    const collectSprValuesAcrossPages = async () => {
        const firstTableInfo = await waitFor(() => readSprTable(), 60000, 250);
        if (!firstTableInfo) throw new Error('OFD Date・Cycle Name・Service Type・SPR列を持つ表が見つかりませんでした');

        const values = {};
        const selectionRoot = firstTableInfo.table.closest('[data-selection-root="true"]');
        const getPageButtons = () => selectionRoot
            ? Array.from(selectionRoot.querySelectorAll('button[aria-label]')).filter(button => /^\d+$/.test(button.getAttribute('aria-label') || ''))
            : [];
        const pageNumbers = Array.from(new Set(getPageButtons().map(button => Number(button.getAttribute('aria-label')))))
            .filter(Number.isFinite)
            .sort((a, b) => a - b);

        if (!pageNumbers.length) {
            appendSprValues(firstTableInfo, values);
            return values;
        }

        for (const pageNumber of pageNumbers) {
            let pageButton = getPageButtons().find(button => Number(button.getAttribute('aria-label')) === pageNumber);
            if (!pageButton) continue;
            if (pageButton.getAttribute('aria-current') !== 'true') {
                clickLikeUser(pageButton);
                const selectedPage = await waitFor(() => {
                    pageButton = getPageButtons().find(button => Number(button.getAttribute('aria-label')) === pageNumber);
                    return pageButton && pageButton.getAttribute('aria-current') === 'true' ? pageButton : null;
                }, 10000);
                if (!selectedPage) throw new Error('BOGYO表の' + pageNumber + 'ページ目を開けませんでした');
                await sleep(700);
            }
            const tableInfo = await waitFor(() => readSprTable(), 10000, 200);
            if (tableInfo) appendSprValues(tableInfo, values);
        }
        return values;
    };

    try {
        await prepareBogyoSprView();
        const values = await collectSprValuesAcrossPages();
        if (!Object.keys(values).length) {
            const observed = observedSprStations.length ? '（表のStation: ' + observedSprStations.join(', ') + '）' : '';
            throw new Error('OFD Date「' + targetDate + '」・Station「' + targetNode + '」のVan・Car・DSP SPRが見つかりませんでした' + observed);
        }
        GM_setValue(resultStorageKey, JSON.stringify({
            requestId,
            date: targetDate,
            node: targetNode,
            values,
            completedAt: Date.now()
        }));
        console.info('[SchedulingUI] BOGYO SPR参照完了:', targetDate, targetNode, values);
    } catch (error) {
        console.error('[SchedulingUI] BOGYO SPR参照エラー', error);
        try {
            GM_setValue(resultStorageKey, JSON.stringify({
                requestId,
                date: targetDate,
                node: targetNode,
                error: error.message,
                completedAt: Date.now()
            }));
        } catch (storageError) { }
    } finally {
        try { GM_deleteValue(requestStorageKey); } catch (error) { }
    }
}

async function initBogyoCapSetAutomation() {
    'use strict';

    const requestStorageKey = 'schedulingui-bogyo-capset-request';
    const params = new URLSearchParams(window.location.search);
    let savedRequest = null;
    try {
        const savedValue = GM_getValue(requestStorageKey, '');
        savedRequest = savedValue ? JSON.parse(savedValue) : null;
    } catch (error) {
        console.warn('[SchedulingUI] BOGYO連携データを読み取れませんでした', error);
    }

    const savedRequestIsFresh = savedRequest
        && Number.isFinite(savedRequest.requestedAt)
        && Date.now() - savedRequest.requestedAt < 5 * 60 * 1000;
    const requestedByUrl = params.get('suiAuto') === '1';
    const targetDate = params.get('suiDate') || (savedRequestIsFresh ? savedRequest.date : '');
    const targetNode = (params.get('suiNode') || (savedRequestIsFresh ? savedRequest.node : '') || '').trim().toUpperCase();
    const targetCaps = savedRequestIsFresh && savedRequest.caps && typeof savedRequest.caps === 'object'
        ? savedRequest.caps
        : {};
    if ((!requestedByUrl && !savedRequestIsFresh) || !targetDate || !targetNode) return;

    console.info('[SchedulingUI] BOGYO CapSet自動選択を開始します:', targetDate, targetNode);

    // 自動入力用パラメータは取得後にURLから除去する。
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete('suiAuto');
    cleanUrl.searchParams.delete('suiDate');
    cleanUrl.searchParams.delete('suiNode');
    window.history.replaceState(null, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);

    const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
    const normalizeText = (value) => String(value || '').replace(/\s+/g, ' ').trim();
    const isVisible = (element) => !!(element && (element.offsetWidth || element.offsetHeight || element.getClientRects().length));
    const waitFor = async (getter, timeoutMs = 30000, intervalMs = 150) => {
        const startedAt = Date.now();
        let hiddenStartedAt = document.hidden ? Date.now() : null;
        let hiddenDuration = 0;
        const handleVisibilityChange = () => {
            if (document.hidden) {
                if (hiddenStartedAt === null) hiddenStartedAt = Date.now();
            } else if (hiddenStartedAt !== null) {
                hiddenDuration += Date.now() - hiddenStartedAt;
                hiddenStartedAt = null;
            }
        };
        document.addEventListener('visibilitychange', handleVisibilityChange);
        try {
            while (true) {
                const currentHiddenDuration = hiddenStartedAt === null ? 0 : Date.now() - hiddenStartedAt;
                const activeElapsed = Date.now() - startedAt - hiddenDuration - currentHiddenDuration;
                if (activeElapsed >= timeoutMs) return null;
                if (!document.hidden) {
                    const result = getter();
                    if (result) return result;
                }
                await sleep(intervalMs);
            }
        } finally {
            document.removeEventListener('visibilitychange', handleVisibilityChange);
        }
    };

    const findTextControl = (text) => {
        const candidates = Array.from(document.querySelectorAll('button, a, [role="tab"], span'));
        const label = candidates.find(element => isVisible(element) && normalizeText(element.textContent) === text);
        return label ? (label.closest('button, a, [role="tab"]') || label) : null;
    };

    const findVisibleButtonByText = (pattern) => Array.from(document.querySelectorAll('button'))
        .find(button => isVisible(button) && pattern.test(normalizeText(button.textContent)));

    const findInteractableButtonByText = (pattern) => {
        const button = findVisibleButtonByText(pattern);
        if (!button || !button.isConnected || button.disabled) return null;
        const rect = button.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
        return hit && (button === hit || button.contains(hit) || hit.closest('button') === button) ? button : null;
    };

    const clickLikeUser = (element) => {
        element.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        element.focus({ preventScroll: true });
        const base = { bubbles: true, cancelable: true, composed: true, button: 0 };
        if (typeof PointerEvent === 'function') {
            element.dispatchEvent(new PointerEvent('pointerdown', { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 1 }));
        }
        element.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
        if (typeof PointerEvent === 'function') {
            element.dispatchEvent(new PointerEvent('pointerup', { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true, buttons: 0 }));
        }
        element.dispatchEvent(new MouseEvent('mouseup', { ...base, buttons: 0 }));
        element.dispatchEvent(new MouseEvent('click', { ...base, buttons: 0 }));
    };

    const getBogyoTableInfo = () => {
        const tables = Array.from(document.querySelectorAll('table'));
        for (const table of tables) {
            if (!isVisible(table)) continue;
            const rows = Array.from(table.querySelectorAll('tbody tr'));
            if (!rows.length) continue;
            const headers = Array.from(table.querySelectorAll('thead th')).map(th => normalizeText(th.textContent));
            const dateIndex = headers.findIndex(text => text === 'OFD Date');
            const stationIndex = headers.findIndex(text => text === 'Station');
            const cycleIndex = headers.findIndex(text => text === 'Cycle Name');
            const otrIndex = headers.findIndex(text => text === 'OTR');
            const cvpIndex = headers.findIndex(text => text === 'CvP');
            const sourceSoftIndex = headers.findIndex(text => text === 'Soft Cap');
            const sourceHardIndex = headers.findIndex(text => text === 'Hard Cap');
            const softIndex = headers.findIndex(text => text === 'DS Soft Cap');
            const hardIndex = headers.findIndex(text => text === 'DS Hard Cap');
            if ([dateIndex, stationIndex, cycleIndex, otrIndex, cvpIndex, sourceSoftIndex, sourceHardIndex, softIndex, hardIndex].every(index => index >= 0)) {
                return { table, rows, dateIndex, stationIndex, cycleIndex, otrIndex, cvpIndex, sourceSoftIndex, sourceHardIndex, softIndex, hardIndex };
            }
        }
        return null;
    };

    const findBogyoCycleRow = (cycleName) => {
        const info = getBogyoTableInfo();
        if (!info) return null;
        const expectedCycle = normalizeText(cycleName).toUpperCase();
        const expectedDate = normalizeText(targetDate);
        const expectedStation = normalizeText(targetNode).toUpperCase();
        const row = info.rows.find(candidate => {
            const cells = candidate.querySelectorAll('td');
            return cells[info.dateIndex] && normalizeText(cells[info.dateIndex].textContent) === expectedDate &&
                cells[info.stationIndex] && normalizeText(cells[info.stationIndex].textContent).toUpperCase() === expectedStation &&
                cells[info.cycleIndex] && normalizeText(cells[info.cycleIndex].textContent).toUpperCase() === expectedCycle;
        });
        return row ? { ...info, row } : null;
    };

    const areBogyoSourceCapsLoaded = (cycleNames) => cycleNames.every(cycleName => {
        const info = findBogyoCycleRow(cycleName);
        if (!info) return false;
        const cells = info.row.querySelectorAll('td');
        return [info.otrIndex, info.cvpIndex, info.sourceSoftIndex, info.sourceHardIndex].every(index => {
            const text = normalizeText(cells[index]?.textContent);
            return text !== '' && text !== '-';
        });
    });

    const readBogyoCellNumber = (cells, index) => {
        const text = normalizeText(cells[index]?.textContent).replace(/,/g, '');
        if (text === '' || text === '-') return null;
        const value = Number(text);
        return Number.isFinite(value) ? value : null;
    };

    const buildAdjustedBogyoCaps = (cycleNames, requestedCaps) => {
        const adjusted = {};
        cycleNames.forEach(cycle => {
            const info = findBogyoCycleRow(cycle);
            if (!info) return;
            const cells = info.row.querySelectorAll('td');
            const sourceSoftRaw = readBogyoCellNumber(cells, info.sourceSoftIndex);
            const sourceHardRaw = readBogyoCellNumber(cells, info.sourceHardIndex);
            const sourceSoft = sourceSoftRaw === null ? null : Math.floor(sourceSoftRaw);
            const sourceHard = sourceHardRaw === null ? null : Math.floor(sourceHardRaw);
            const requestedSoft = Math.round(Number(requestedCaps[cycle].soft));
            const requestedHard = Math.round(Number(requestedCaps[cycle].hard));
            let direction = null;
            if (sourceSoft !== null && requestedSoft > sourceSoft) direction = 'increase';
            else if (sourceSoft !== null && requestedSoft < sourceSoft) direction = 'decrease';
            else if (sourceHard !== null && requestedHard > sourceHard) direction = 'increase';
            else if (sourceHard !== null && requestedHard < sourceHard) direction = 'decrease';

            let soft = requestedSoft;
            let hard = requestedHard;
            let softAdjusted = false;
            let hardAdjusted = false;
            if (direction === 'increase' && sourceHard !== null && hard < sourceHard) {
                hard = sourceHard;
                hardAdjusted = true;
            } else if (direction === 'decrease' && sourceHard !== null && hard > sourceHard) {
                hard = sourceHard;
                hardAdjusted = true;
            }

            adjusted[cycle] = {
                soft,
                hard,
                requestedSoft,
                requestedHard,
                sourceSoft,
                sourceHard,
                direction,
                softAdjusted,
                hardAdjusted
            };
        });
        return adjusted;
    };

    const setControlledInputValue = (input, value) => {
        const nextValue = String(value);
        input.focus();
        input.select();

        let insertedAsUserInput = false;
        try {
            insertedAsUserInput = document.execCommand('insertText', false, nextValue) && input.value === nextValue;
        } catch (error) { }

        if (!insertedAsUserInput) {
            const previousValue = input.value;
            const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
            if (setter) setter.call(input, nextValue);
            else input.value = nextValue;
            if (input._valueTracker) input._valueTracker.setValue(previousValue);
            input.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
        }

        input.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
        input.blur();
    };

    const findSelectedToken = (value) => Array.from(document.querySelectorAll('[role="group"][aria-label]'))
        .find(token => normalizeText(token.getAttribute('aria-label')).toUpperCase() === String(value).toUpperCase());

    const findVisibleDropdownChoices = (trigger) => {
        const triggerRect = trigger.getBoundingClientRect();
        const listboxes = Array.from(document.querySelectorAll('[role="listbox"]'))
            .filter(listbox => isVisible(listbox))
            .filter(listbox => {
                const rect = listbox.getBoundingClientRect();
                const verticallyNear = rect.bottom >= triggerRect.top - 4 && rect.top - triggerRect.bottom < 700;
                const horizontallyAligned = rect.right > triggerRect.left && rect.left < triggerRect.right;
                return verticallyNear && horizontallyAligned;
            })
            .sort((a, b) => Math.abs(a.getBoundingClientRect().top - triggerRect.bottom) -
                Math.abs(b.getBoundingClientRect().top - triggerRect.bottom));
        const listbox = listboxes[0];
        if (!listbox) return [];

        let choices = Array.from(listbox.querySelectorAll('[role="option"]'));
        if (!choices.length) choices = Array.from(listbox.querySelectorAll('li'));
        return choices.filter(element => normalizeText(element.getAttribute('aria-label') || element.textContent));
    };

    const findVisibleDropdownChoice = (trigger, value) => {
        const expected = normalizeText(value).toUpperCase();
        return findVisibleDropdownChoices(trigger)
            .find(element => normalizeText(element.getAttribute('aria-label') || element.textContent).toUpperCase() === expected) || null;
    };

    const normalizeBogyoReasonText = (value) => {
        const text = normalizeText(value);
        const upper = text.toUpperCase();
        if (upper.includes('INCREASE - OTR CAPACITY ADJUSTMENT')) return 'Increase - OTR Capacity Adjustment';
        if (upper.includes('DECREASE - OTR CAPACITY')) return 'Decrease - OTR capacity';
        if (/\bOTHER\b/i.test(text)) return 'Other';
        return text;
    };

    const findBogyoReasonChoice = (trigger) => findVisibleDropdownChoices(trigger)[0] || null;

    const createBogyoConfirmationTableImage = async (table) => {
        const tableRect = table.getBoundingClientRect();
        const firstHeader = table.querySelector('thead th');
        const firstColumnWidth = firstHeader ? firstHeader.getBoundingClientRect().width : 0;
        const width = Math.max(1, Math.ceil(tableRect.width - firstColumnWidth));
        const height = Math.max(1, Math.ceil(tableRect.height));
        const clone = table.cloneNode(true);
        clone.querySelectorAll('tr').forEach(row => row.firstElementChild?.remove());
        clone.querySelector('#schedulingui-bogyo-copy-image')?.remove();
        clone.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
        clone.style.cssText = 'width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0 3px;background:#fff;color:#333;font:12px Arial,sans-serif;';

        clone.querySelectorAll('th,td').forEach(cell => {
            const isHeader = cell.tagName === 'TH';
            let background = isHeader ? '#FFF9C4' : '#F7F7F7';
            let color = isHeader ? '#555555' : '#333333';
            if (!isHeader && cell.classList.contains('bogyo-soft-col')) {
                background = '#E3F2FD';
                color = '#1E88E5';
            }
            if (!isHeader && cell.classList.contains('bogyo-hard-col')) {
                background = '#F3E5F5';
                color = '#9C27B0';
            }
            if (cell.classList.contains('bogyo-cap-corrected')) color = '#EF5350';
            cell.style.cssText = 'width:auto;border:none;padding:7px 6px;text-align:center;white-space:nowrap;' +
                'background:' + background + ';color:' + color + ';font-weight:' +
                (isHeader || cell.classList.contains('bogyo-soft-col') || cell.classList.contains('bogyo-hard-col') ? '700' : '400') + ';';
        });
        clone.querySelectorAll('.bogyo-cap-arrow').forEach(arrow => {
            let color = '#AAAAAA';
            let transform = 'none';
            if (arrow.classList.contains('bogyo-cap-arrow-up')) { color = '#42A5F5'; transform = 'rotate(-90deg)'; }
            if (arrow.classList.contains('bogyo-cap-arrow-down')) { color = '#EF5350'; transform = 'rotate(90deg)'; }
            arrow.style.cssText = 'display:inline-block;margin-left:6px;color:' + color + ';font:700 16px/1 "Segoe UI Symbol",sans-serif;transform:' + transform + ';';
        });

        const wrapper = document.createElement('div');
        wrapper.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
        wrapper.style.cssText = 'width:' + width + 'px;height:' + height + 'px;background:#fff;overflow:hidden;';
        wrapper.appendChild(clone);
        const serialized = new XMLSerializer().serializeToString(wrapper);
        const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '">' +
            '<foreignObject width="100%" height="100%">' + serialized + '</foreignObject></svg>';
        const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });

        let drawable;
        let bitmap = null;
        try {
            bitmap = await createImageBitmap(svgBlob);
            drawable = bitmap;
        } catch (error) {
            const url = URL.createObjectURL(svgBlob);
            try {
                const image = new Image();
                image.src = url;
                await image.decode();
                drawable = image;
            } finally {
                URL.revokeObjectURL(url);
            }
        }

        const scale = 2;
        const canvas = document.createElement('canvas');
        canvas.width = width * scale;
        canvas.height = height * scale;
        const context = canvas.getContext('2d');
        context.fillStyle = '#FFFFFF';
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.scale(scale, scale);
        context.drawImage(drawable, 0, 0, width, height);
        bitmap?.close();

        let outputCanvas = canvas;
        try {
            const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
            let lastContentY = canvas.height - 1;
            outer: for (; lastContentY >= 0; lastContentY--) {
                const rowOffset = lastContentY * canvas.width * 4;
                for (let x = 0; x < canvas.width; x++) {
                    const offset = rowOffset + x * 4;
                    if (pixels[offset] < 250 || pixels[offset + 1] < 250 || pixels[offset + 2] < 250) break outer;
                }
            }
            const croppedHeight = Math.min(canvas.height, Math.max(scale, lastContentY + 1 + scale));
            if (croppedHeight < canvas.height) {
                outputCanvas = document.createElement('canvas');
                outputCanvas.width = canvas.width;
                outputCanvas.height = croppedHeight;
                outputCanvas.getContext('2d').drawImage(canvas, 0, 0);
            }
        } catch (error) { }

        const pngBlob = await new Promise((resolve, reject) => {
            outputCanvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('PNG画像を作成できませんでした')), 'image/png');
        });
        return pngBlob;
    };

    let bogyoConfirmationStyleReady = false;
    const ensureBogyoConfirmationStyles = () => {
        if (bogyoConfirmationStyleReady) return;
        const css = [
            '#schedulingui-bogyo-confirm{background:#fff;color:#333;border:2px solid #fff;border-radius:8px;padding:18px;min-width:820px;max-width:96vw;box-sizing:border-box;font-family:Arial,sans-serif;font-size:12px;box-shadow:0 6px 24px rgba(0,0,0,.35);}',
            '#schedulingui-bogyo-confirm::backdrop{background:rgba(0,0,0,.55);}',
            '#schedulingui-bogyo-confirm h2{color:#333;margin:0 0 10px;padding:0 0 8px;border-bottom:2px solid #fff;font-size:18px;}',
            '#schedulingui-bogyo-confirm p{color:#333;margin:8px 0;}',
            '#schedulingui-bogyo-confirm table{width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0 3px;background:#fff;color:#333;}',
            '#schedulingui-bogyo-confirm thead{background:#fff;}',
            '#schedulingui-bogyo-confirm th,#schedulingui-bogyo-confirm td{width:auto;border:none;padding:7px 6px;text-align:center;white-space:nowrap;color:#333;}',
            '#schedulingui-bogyo-confirm th{color:#666;font-weight:bold;}',
            '#schedulingui-bogyo-confirm tbody td{background:#f7f7f7;}',
            '#schedulingui-bogyo-confirm .bogyo-soft-col{background:#e3f2fd;color:#1e88e5;font-weight:bold;}',
            '#schedulingui-bogyo-confirm .bogyo-hard-col{background:#f3e5f5;color:#9c27b0;font-weight:bold;}',
            '#schedulingui-bogyo-confirm thead th{background:#fff9c4!important;color:#555!important;}',
            '#schedulingui-bogyo-confirm .bogyo-cap-corrected{color:#ef5350!important;font-weight:bold;}',
            '#schedulingui-bogyo-confirm button{background:#222;color:#fff;border:1px solid #aaa;border-radius:3px;padding:4px 8px;font-weight:bold;cursor:pointer;}',
            '#schedulingui-bogyo-confirm button[aria-pressed="false"]{background:#c62828;border-color:#ef9a9a;}',
            '#schedulingui-bogyo-confirm button[aria-pressed="true"]{background:#00796b;border-color:#80cbc4;}',
            '#schedulingui-bogyo-confirm button:disabled{background:#555;color:#bbb;cursor:not-allowed;}',
            '#schedulingui-bogyo-confirm button[aria-pressed="false"]:disabled{background:#8e0000;color:#ddd;border-color:#ef9a9a;}',
            '#schedulingui-bogyo-actions{text-align:right;margin-top:12px;}',
            '#schedulingui-bogyo-actions button{min-width:72px;padding:6px 12px;}',
            '#schedulingui-bogyo-copy-actions{text-align:right;margin:4px 0 6px;}',
            '#schedulingui-bogyo-execute{background:#00796b!important;border-color:#80cbc4!important;color:#fff!important;}',
            '#schedulingui-bogyo-cancel{background:#37474f!important;border-color:#78909c!important;color:#fff!important;}',
            '#schedulingui-bogyo-copy-image{min-width:72px!important;margin:0;padding:6px 12px!important;background:#1e88e5!important;border-color:#90caf9!important;color:#fff!important;font-size:12px!important;}',
            '#schedulingui-bogyo-confirm .bogyo-cap-arrow{display:inline-block;margin-left:6px;border:none;padding:0;font-family:"Segoe UI Symbol","Arial Unicode MS",sans-serif;font-size:16px;font-weight:bold;line-height:1;vertical-align:middle;}',
            '#schedulingui-bogyo-confirm .bogyo-cap-arrow-up{color:#42a5f5;transform:rotate(-90deg);}',
            '#schedulingui-bogyo-confirm .bogyo-cap-arrow-down{color:#ef5350;transform:rotate(90deg);}',
            '#schedulingui-bogyo-confirm .bogyo-cap-arrow-same{color:#aaa;transform:none;}',
            '#schedulingui-bogyo-status{position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);z-index:2147483647;min-width:220px;padding:28px 48px;border-radius:8px;background:rgba(0,0,0,.82);color:#fff;font:700 36px/1.4 Arial,sans-serif;text-align:center;box-shadow:0 4px 16px rgba(0,0,0,.35);pointer-events:none;}'
        ].join('');
        try {
            if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in document) {
                const sheet = new CSSStyleSheet();
                sheet.replaceSync(css);
                document.adoptedStyleSheets = Array.from(document.adoptedStyleSheets).concat(sheet);
                bogyoConfirmationStyleReady = true;
                return;
            }
        } catch (error) { }
        const style = document.createElement('style');
        style.textContent = css;
        document.head.appendChild(style);
        bogyoConfirmationStyleReady = true;
    };

    const showBogyoCapSetConfirmation = (cycleNames, targetCaps) => new Promise(resolve => {
        ensureBogyoConfirmationStyles();
        const dialog = document.createElement('dialog');
        dialog.id = 'schedulingui-bogyo-confirm';
        dialog.setAttribute('aria-label', 'BOGYO CapSet確認');

        const title = document.createElement('h2');
        title.textContent = 'BOGYO CapSet確認';
        dialog.appendChild(title);

        const summary = document.createElement('p');
        summary.textContent = 'OFD Date: ' + targetDate + ' / Node: ' + targetNode;
        dialog.appendChild(summary);

        const guide = document.createElement('p');
        guide.textContent = 'ONのCycleだけCapSetします。内容を確認してから実行してください。';
        dialog.appendChild(guide);

        const copyActions = document.createElement('p');
        copyActions.id = 'schedulingui-bogyo-copy-actions';
        const copyImageButton = document.createElement('button');
        copyImageButton.id = 'schedulingui-bogyo-copy-image';
        copyImageButton.type = 'button';
        copyImageButton.textContent = '画像コピー';
        copyImageButton.title = 'CycleからAfter Hardまでを画像としてクリップボードへコピー';
        copyActions.appendChild(copyImageButton);
        dialog.appendChild(copyActions);

        const table = document.createElement('table');
        table.setAttribute('cellpadding', '6');
        table.setAttribute('cellspacing', '0');
        const thead = document.createElement('thead');
        const headerRow = document.createElement('tr');
        ['実行', 'Cycle', 'Before Soft', 'After Soft', 'Before Hard', 'After Hard'].forEach(text => {
            const th = document.createElement('th');
            th.textContent = text;
            if (text.includes('Soft')) th.classList.add('bogyo-soft-col');
            if (text.includes('Hard')) th.classList.add('bogyo-hard-col');
            headerRow.appendChild(th);
        });
        thead.appendChild(headerRow);
        table.appendChild(thead);

        const tbody = document.createElement('tbody');
        const enabled = {};
        cycleNames.forEach(cycle => {
            const info = findBogyoCycleRow(cycle);
            if (!info) return;
            const cells = info.row.querySelectorAll('td');
            const beforeSoft = readBogyoCellNumber(cells, info.softIndex);
            const beforeHard = readBogyoCellNumber(cells, info.hardIndex);
            const cap = targetCaps[cycle];
            const afterSoft = Number(cap.soft);
            const afterHard = Number(cap.hard);
            const unchanged = beforeSoft === afterSoft && beforeHard === afterHard;
            enabled[cycle] = !unchanged;

            const row = document.createElement('tr');
            const toggleCell = document.createElement('td');
            const toggle = document.createElement('button');
            toggle.type = 'button';
            toggle.textContent = enabled[cycle] ? 'ON' : 'OFF';
            toggle.setAttribute('aria-pressed', enabled[cycle] ? 'true' : 'false');
            toggle.addEventListener('click', () => {
                enabled[cycle] = !enabled[cycle];
                toggle.textContent = enabled[cycle] ? 'ON' : 'OFF';
                toggle.setAttribute('aria-pressed', enabled[cycle] ? 'true' : 'false');
            });
            toggleCell.appendChild(toggle);
            row.appendChild(toggleCell);

            const appendTextCell = (value, className) => {
                const td = document.createElement('td');
                td.textContent = String(value);
                if (className) td.className = className;
                row.appendChild(td);
            };
            appendTextCell(cycle);
            appendTextCell(beforeSoft === null ? '-' : beforeSoft, 'bogyo-soft-col');

            const afterSoftCell = document.createElement('td');
            afterSoftCell.classList.add('bogyo-soft-col');
            if (cap.softAdjusted) afterSoftCell.classList.add('bogyo-cap-corrected');
            afterSoftCell.appendChild(document.createTextNode(String(afterSoft)));
            const softChange = beforeSoft === null ? 0 : Math.sign(afterSoft - beforeSoft);
            const arrow = document.createElement('span');
            arrow.className = 'bogyo-cap-arrow ' + (softChange > 0
                ? 'bogyo-cap-arrow-up'
                : (softChange < 0 ? 'bogyo-cap-arrow-down' : 'bogyo-cap-arrow-same'));
            arrow.textContent = '➜';
            arrow.title = softChange > 0 ? 'Soft増加' : (softChange < 0 ? 'Soft減少' : 'Soft変更なし');
            afterSoftCell.appendChild(arrow);
            row.appendChild(afterSoftCell);

            appendTextCell(beforeHard === null ? '-' : beforeHard, 'bogyo-hard-col');

            const afterHardCell = document.createElement('td');
            afterHardCell.classList.add('bogyo-hard-col');
            if (cap.hardAdjusted) afterHardCell.classList.add('bogyo-cap-corrected');
            afterHardCell.appendChild(document.createTextNode(String(afterHard)));
            const hardChange = beforeHard === null ? 0 : Math.sign(afterHard - beforeHard);
            const hardArrow = document.createElement('span');
            hardArrow.className = 'bogyo-cap-arrow ' + (hardChange > 0
                ? 'bogyo-cap-arrow-up'
                : (hardChange < 0 ? 'bogyo-cap-arrow-down' : 'bogyo-cap-arrow-same'));
            hardArrow.textContent = '➜';
            hardArrow.title = hardChange > 0 ? 'Hard増加' : (hardChange < 0 ? 'Hard減少' : 'Hard変更なし');
            afterHardCell.appendChild(hardArrow);
            row.appendChild(afterHardCell);
            tbody.appendChild(row);
        });
        table.appendChild(tbody);
        dialog.appendChild(table);

        let copyImageBlob = null;
        const canCopyImage = !!(navigator.clipboard && typeof navigator.clipboard.write === 'function' && typeof ClipboardItem === 'function');
        if (copyImageButton) {
            copyImageButton.disabled = true;
            copyImageButton.textContent = canCopyImage ? '準備中…' : '非対応';
            if (!canCopyImage) copyImageButton.title = 'このブラウザでは画像のクリップボードコピーを利用できません';
            copyImageButton.addEventListener('click', async () => {
                if (!copyImageBlob) return;
                try {
                    await navigator.clipboard.write([new ClipboardItem({ 'image/png': copyImageBlob })]);
                    copyImageButton.textContent = 'コピー済み';
                    setTimeout(() => {
                        if (copyImageButton?.isConnected) copyImageButton.textContent = '画像コピー';
                    }, 1500);
                } catch (error) {
                    console.error('[SchedulingUI] 確認表の画像コピーに失敗しました', error);
                    alert('画像をクリップボードへコピーできませんでした。\n' + error.message);
                }
            });
        }

        const actions = document.createElement('p');
        actions.id = 'schedulingui-bogyo-actions';
        const executeButton = document.createElement('button');
        executeButton.id = 'schedulingui-bogyo-execute';
        executeButton.type = 'button';
        executeButton.textContent = '実行';
        const cancelButton = document.createElement('button');
        cancelButton.id = 'schedulingui-bogyo-cancel';
        cancelButton.type = 'button';
        cancelButton.textContent = 'キャンセル';
        actions.appendChild(executeButton);
        actions.appendChild(document.createTextNode(' '));
        actions.appendChild(cancelButton);
        dialog.appendChild(actions);

        let settled = false;
        const finish = result => {
            if (settled) return;
            settled = true;
            dialog.close();
            dialog.remove();
            resolve(result);
        };
        executeButton.addEventListener('click', () => {
            const selected = cycleNames.filter(cycle => enabled[cycle]);
            if (!selected.length) {
                alert('実行するCycleを1つ以上ONにしてください。');
                return;
            }
            finish(selected);
        });
        cancelButton.addEventListener('click', () => finish(null));
        dialog.addEventListener('cancel', event => {
            event.preventDefault();
            finish(null);
        });

        document.body.appendChild(dialog);
        dialog.showModal();
        if (copyImageButton && canCopyImage) {
            requestAnimationFrame(async () => {
                try {
                    copyImageBlob = await createBogyoConfirmationTableImage(table);
                    if (copyImageButton.isConnected) {
                        copyImageButton.disabled = false;
                        copyImageButton.textContent = '画像コピー';
                    }
                } catch (error) {
                    console.error('[SchedulingUI] 確認表の画像作成に失敗しました', error);
                    if (copyImageButton.isConnected) {
                        copyImageButton.disabled = true;
                        copyImageButton.textContent = '作成失敗';
                        copyImageButton.title = error.message;
                    }
                }
            });
        }
    });

    const completedCycles = [];
    const skippedCycles = [];
    let bogyoStatusElement = null;
    const setBogyoStatus = (text) => {
        if (!text) {
            bogyoStatusElement?.remove();
            bogyoStatusElement = null;
            return;
        }
        ensureBogyoConfirmationStyles();
        if (!bogyoStatusElement || !bogyoStatusElement.isConnected) {
            bogyoStatusElement = document.createElement('div');
            bogyoStatusElement.id = 'schedulingui-bogyo-status';
            bogyoStatusElement.setAttribute('role', 'status');
            bogyoStatusElement.setAttribute('aria-live', 'polite');
            document.body.appendChild(bogyoStatusElement);
        }
        bogyoStatusElement.textContent = text;
    };

    setBogyoStatus('Setting…');
    try {
        if (window.location.pathname !== '/ssd-updates') {
            const ssdUpdatesLink = await waitFor(() => document.querySelector('a[href="/ssd-updates"]'));
            if (!ssdUpdatesLink) throw new Error('SSD Updatesリンクが見つかりません');
            ssdUpdatesLink.click();
            const moved = await waitFor(() => window.location.pathname === '/ssd-updates');
            if (!moved) throw new Error('SSD Updates画面を開けませんでした');
        }

        await sleep(500);

        const visibleInputs = await waitFor(() => {
            const dateButton = findVisibleButtonByText(/^select\s+ofd\s+dates?$/i);
            const nodeButton = findVisibleButtonByText(/^select\s+nodes?$/i);
            return dateButton && nodeButton ? { dateButton, nodeButton } : null;
        }, 30000);
        if (!visibleInputs) throw new Error('OFD DateとNodeの入力欄が表示されませんでした');
        console.info('[SchedulingUI] OFD DateとNodeの入力欄の表示を確認しました');
        await sleep(1500);

        const dateButton = await waitFor(() => findInteractableButtonByText(/^select\s+ofd\s+dates?$/i), 10000);
        if (!dateButton) throw new Error('OFD Dateボタンがクリック可能な状態になりませんでした');

        if (!findSelectedToken(targetDate)) {
            console.info('[SchedulingUI] OFD Dateボタンをクリックします');
            clickLikeUser(dateButton);
            const dateDropdownOpen = await waitFor(() => dateButton.getAttribute('aria-expanded') === 'true', 5000);
            if (!dateDropdownOpen) throw new Error('OFD Dateのドロップダウンが開きませんでした');
            console.info('[SchedulingUI] OFD Dateドロップダウンの表示を確認しました');

            const dateOptionVisible = await waitFor(() => findVisibleDropdownChoice(dateButton, targetDate), 2000);
            if (!dateOptionVisible) throw new Error('OFD Dateのドロップダウンに日付（' + targetDate + '）が表示されませんでした');
            console.info('[SchedulingUI] OFD Date候補の表示を確認しました:', targetDate);
            await sleep(300);

            const dateOption = findVisibleDropdownChoice(dateButton, targetDate);
            if (!dateOption) throw new Error('表示された日付（' + targetDate + '）を取得できませんでした');
            clickLikeUser(dateOption);
            console.info('[SchedulingUI] OFD Date候補をクリックしました:', targetDate);
            const dateSelected = await waitFor(() => findSelectedToken(targetDate), 8000);
            if (!dateSelected) throw new Error('日付（' + targetDate + '）を選択できませんでした');
            await sleep(300);
        }

        const nodeButton = await waitFor(() => findInteractableButtonByText(/^select\s+nodes?$/i), 10000);
        if (!nodeButton) throw new Error('Nodeボタンがクリック可能な状態になりませんでした');

        if (!findSelectedToken(targetNode)) {
            console.info('[SchedulingUI] Nodeボタンをクリックします');
            clickLikeUser(nodeButton);
            const nodeDropdownOpen = await waitFor(() => nodeButton.getAttribute('aria-expanded') === 'true', 5000);
            if (!nodeDropdownOpen) throw new Error('Nodeのドロップダウンが開きませんでした');
            console.info('[SchedulingUI] Nodeドロップダウンの表示を確認しました');

            const nodeOptionVisible = await waitFor(() => findVisibleDropdownChoice(nodeButton, targetNode), 10000);
            if (!nodeOptionVisible) throw new Error('NodeのドロップダウンにNode（' + targetNode + '）が表示されませんでした');
            console.info('[SchedulingUI] Node候補の表示を確認しました:', targetNode);
            await sleep(300);

            const nodeOption = findVisibleDropdownChoice(nodeButton, targetNode);
            if (!nodeOption) throw new Error('表示されたNode（' + targetNode + '）を取得できませんでした');
            clickLikeUser(nodeOption);
            console.info('[SchedulingUI] Node候補をクリックしました:', targetNode);
            const nodeSelected = await waitFor(() => findSelectedToken(targetNode), 8000);
            if (!nodeSelected) throw new Error('Node（' + targetNode + '）を選択できませんでした');
        }

        await sleep(300);
        const closeNodeButton = await waitFor(() => findInteractableButtonByText(/^select\s+nodes?$/i), 5000);
        if (!closeNodeButton) throw new Error('Nodeドロップダウンを閉じるボタンが見つかりませんでした');

        if (closeNodeButton.getAttribute('aria-expanded') === 'true') {
            console.info('[SchedulingUI] Nodeボタンを再クリックしてドロップダウンを閉じます');
            clickLikeUser(closeNodeButton);
            const dropdownClosed = await waitFor(() => {
                const currentButton = findVisibleButtonByText(/^select\s+nodes?$/i);
                return currentButton && currentButton.getAttribute('aria-expanded') !== 'true';
            }, 5000);
            if (!dropdownClosed) throw new Error('Nodeのドロップダウンを閉じられませんでした');
            console.info('[SchedulingUI] Nodeドロップダウンを閉じました');
        }

        const capUpliftTab = await waitFor(() => findTextControl('Cap Uplift'), 10000);
        if (!capUpliftTab) throw new Error('Cap Upliftタブが見つかりません');
        console.info('[SchedulingUI] 日付とNodeの選択後にCap Upliftタブを開きます');
        clickLikeUser(capUpliftTab);
        setBogyoStatus('Cap Uplift表示待ち…');
        const capUpliftTableVisible = await waitFor(() => getBogyoTableInfo(), 30000);
        if (!capUpliftTableVisible) throw new Error('Cap Upliftの表が表示されませんでした');
        console.info('[SchedulingUI] Cap Upliftの表表示を確認しました');

        const capCycleOrder = ['SSD_1', 'SSD_1_B', 'SSD_2', 'SSD_3', 'SSD_3_B', 'SSD_4'];
        const targetCycles = capCycleOrder.filter(cycle => {
            const cap = targetCaps[cycle];
            return cap && Number.isFinite(Number(cap.soft)) && Number.isFinite(Number(cap.hard));
        });
        if (targetCycles.length !== capCycleOrder.length) {
            const missing = capCycleOrder.filter(cycle => !targetCycles.includes(cycle));
            throw new Error('SUIのSoft/Hard値が不足しています: ' + missing.join(', '));
        }

        setBogyoStatus('BOGYOデータ読込待ち…');
        const sourceCapsLoaded = await waitFor(() => areBogyoSourceCapsLoaded(targetCycles), 60000);
        if (!sourceCapsLoaded) throw new Error('BOGYOのOTR・CvP・Soft Cap・Hard Capが読み込まれませんでした');

        setBogyoStatus('CapSet確認待ち…');
        const adjustedTargetCaps = buildAdjustedBogyoCaps(targetCycles, targetCaps);
        const cyclesToProcess = await showBogyoCapSetConfirmation(targetCycles, adjustedTargetCaps);
        if (!cyclesToProcess) {
            console.info('[SchedulingUI] BOGYO CapSetはユーザーによりキャンセルされました:', targetDate, targetNode);
            return;
        }
        console.info('[SchedulingUI] BOGYO CapSet対象Cycle:', cyclesToProcess);

        const completedReasons = {};
        for (let cycleIndex = 0; cycleIndex < cyclesToProcess.length; cycleIndex++) {
            const targetCycle = cyclesToProcess[cycleIndex];
            const targetCap = adjustedTargetCaps[targetCycle];
            const softValue = Number(targetCap.soft);
            const hardValue = Number(targetCap.hard);
            setBogyoStatus(targetCycle + ' 入力中…');

            const cycleRowInfo = await waitFor(() => findBogyoCycleRow(targetCycle), 30000);
            if (!cycleRowInfo) throw new Error('Cycle Name「' + targetCycle + '」の行が見つかりません');
            const initialCells = cycleRowInfo.row.querySelectorAll('td');
            const currentDsSoft = Number(normalizeText(initialCells[cycleRowInfo.softIndex]?.textContent).replace(/,/g, ''));
            const currentDsHard = Number(normalizeText(initialCells[cycleRowInfo.hardIndex]?.textContent).replace(/,/g, ''));
            if (currentDsSoft === softValue && currentDsHard === hardValue) {
                completedCycles.push(targetCycle);
                completedReasons[targetCycle] = '変更なし';
                console.info('[SchedulingUI] BOGYO CapSet変更不要:', targetCycle, { soft: softValue, hard: hardValue });
                continue;
            }

            const sourceSoft = Number(targetCap.sourceSoft);
            const sourceHard = Number(targetCap.sourceHard);
            const isIncrease = targetCap.direction === 'increase' &&
                Number.isFinite(sourceSoft) && Number.isFinite(sourceHard) &&
                softValue >= sourceSoft && hardValue >= sourceHard &&
                (softValue > sourceSoft || hardValue > sourceHard);
            const isDecrease = targetCap.direction === 'decrease' &&
                Number.isFinite(sourceSoft) && Number.isFinite(sourceHard) &&
                softValue <= sourceSoft && hardValue <= sourceHard &&
                (softValue < sourceSoft || hardValue < sourceHard);
            if (!isIncrease && !isDecrease) {
                skippedCycles.push(targetCycle);
                completedReasons[targetCycle] = 'スキップ（基準Cap方向不一致）';
                console.warn('[SchedulingUI] BOGYO CapSetスキップ（基準Cap方向不一致）:', targetCycle, {
                    sourceSoft,
                    targetSoft: softValue,
                    sourceHard,
                    targetHard: hardValue
                });
                continue;
            }
            const expectedReason = isIncrease
                ? 'Increase - OTR Capacity Adjustment'
                : 'Decrease - OTR capacity';

            const softCell = initialCells[cycleRowInfo.softIndex];
            const editButton = softCell && softCell.querySelector('button[aria-label^="Edit DS Soft Cap"]');
            if (!editButton) throw new Error(targetCycle + ' のDS Soft Cap編集ボタンが見つかりません');
            clickLikeUser(editButton);

            const editInputs = await waitFor(() => {
                const current = findBogyoCycleRow(targetCycle);
                if (!current) return null;
                const softInput = current.row.querySelector('input[aria-label="DS Soft Cap"]');
                const hardInput = current.row.querySelector('input[aria-label="DS Hard Cap"]');
                return softInput && hardInput ? { softInput, hardInput } : null;
            }, 10000);
            if (!editInputs) throw new Error(targetCycle + ' のSoft/Hard入力欄が表示されませんでした');

            const initialInputSoft = Number(String(editInputs.softInput.value || '').replace(/,/g, ''));
            const initialInputHard = Number(String(editInputs.hardInput.value || '').replace(/,/g, ''));
            if (initialInputSoft === softValue && initialInputHard === hardValue) {
                const current = findBogyoCycleRow(targetCycle);
                const cancelButton = current && current.row.querySelector('button[aria-label="Cancel changes"]');
                if (!cancelButton) throw new Error(targetCycle + ' は変更不要ですがキャンセルボタンが見つかりません');
                clickLikeUser(cancelButton);
                const editClosed = await waitFor(() => {
                    const latest = findBogyoCycleRow(targetCycle);
                    return latest && !latest.row.querySelector('input[aria-label="DS Soft Cap"]');
                }, 5000);
                if (!editClosed) throw new Error(targetCycle + ' の変更不要行を閉じられませんでした');
                completedCycles.push(targetCycle);
                completedReasons[targetCycle] = '変更なし';
                console.info('[SchedulingUI] BOGYO CapSet変更不要（編集値確認）:', targetCycle, { soft: softValue, hard: hardValue });
                continue;
            }

            setControlledInputValue(editInputs.softInput, softValue);
            const currentInputs = await waitFor(() => {
                const current = findBogyoCycleRow(targetCycle);
                if (!current) return null;
                const softInput = current.row.querySelector('input[aria-label="DS Soft Cap"]');
                const hardInput = current.row.querySelector('input[aria-label="DS Hard Cap"]');
                return softInput && hardInput ? { softInput, hardInput } : null;
            }, 3000);
            if (!currentInputs) throw new Error(targetCycle + ' の入力欄を再取得できませんでした');
            setControlledInputValue(currentInputs.hardInput, hardValue);

            const reasonButton = await waitFor(() => {
                const current = findBogyoCycleRow(targetCycle);
                if (!current) return null;
                return Array.from(current.row.querySelectorAll('button[aria-haspopup="listbox"]'))
                    .find(button => !button.disabled) || null;
            }, 10000);
            if (!reasonButton) {
                const current = findBogyoCycleRow(targetCycle);
                const rowText = normalizeText(current?.row.textContent);
                if (/opposite directions/i.test(rowText)) {
                    const cancelButton = current && current.row.querySelector('button[aria-label="Cancel changes"]');
                    if (!cancelButton) throw new Error(targetCycle + ' は方向不一致ですがキャンセルボタンが見つかりません');
                    clickLikeUser(cancelButton);
                    const editClosed = await waitFor(() => {
                        const latest = findBogyoCycleRow(targetCycle);
                        return latest && !latest.row.querySelector('input[aria-label="DS Soft Cap"]');
                    }, 5000);
                    if (!editClosed) throw new Error(targetCycle + ' の方向不一致行を閉じられませんでした');
                    skippedCycles.push(targetCycle);
                    completedReasons[targetCycle] = 'スキップ（Soft/Hard方向不一致）';
                    console.warn('[SchedulingUI] BOGYO CapSetスキップ（Soft/Hard方向不一致）:', targetCycle, {
                        soft: softValue,
                        hard: hardValue
                    });
                    continue;
                }
                const softInput = current && current.row.querySelector('input[aria-label="DS Soft Cap"]');
                const hardInput = current && current.row.querySelector('input[aria-label="DS Hard Cap"]');
                throw new Error(targetCycle + ' のReason選択欄が有効になりませんでした' +
                    '（入力値 Soft=' + (softInput ? softInput.value : '取得不可') +
                    ', Hard=' + (hardInput ? hardInput.value : '取得不可') + '）');
            }
            clickLikeUser(reasonButton);

            const reasonDropdownOpen = await waitFor(() => reasonButton.getAttribute('aria-expanded') === 'true', 5000);
            if (!reasonDropdownOpen) throw new Error(targetCycle + ' のReasonドロップダウンを開けませんでした');
            const reasonOption = await waitFor(() => findBogyoReasonChoice(reasonButton), 5000);
            if (!reasonOption) throw new Error(targetCycle + ' のReason先頭候補が見つかりませんでした');
            const selectedReason = normalizeBogyoReasonText(reasonOption.getAttribute('aria-label') || reasonOption.textContent);
            if (/\bOTHER\b/i.test(selectedReason)) {
                throw new Error(targetCycle + ' でOther Reasonが候補になったため停止しました');
            }
            if (selectedReason !== expectedReason) {
                throw new Error(targetCycle + ' のReasonが想定と一致しません（想定: ' + expectedReason + ' / 候補: ' + selectedReason + '）');
            }
            clickLikeUser(reasonOption);

            const reasonSelected = await waitFor(() => {
                const current = findBogyoCycleRow(targetCycle);
                if (!current) return false;
                return Array.from(current.row.querySelectorAll('button[aria-haspopup="listbox"]'))
                    .some(button => normalizeBogyoReasonText(button.textContent) === selectedReason);
            }, 5000);
            if (!reasonSelected) throw new Error(targetCycle + ' のReason「' + selectedReason + '」を選択できませんでした');
            const selectedReasonButton = Array.from(findBogyoCycleRow(targetCycle)?.row.querySelectorAll('button[aria-haspopup="listbox"]') || [])
                .find(button => normalizeText(button.textContent) !== 'Select Reason');
            const confirmedReason = normalizeBogyoReasonText(selectedReasonButton?.textContent);
            if (!confirmedReason || /\bOTHER\b/i.test(confirmedReason) || confirmedReason !== selectedReason) {
                throw new Error(targetCycle + ' のReason確認に失敗しました（選択値: ' + (confirmedReason || '取得不可') + '）');
            }

            const saveButton = await waitFor(() => {
                const current = findBogyoCycleRow(targetCycle);
                if (!current) return null;
                const button = current.row.querySelector('button[aria-label="Save changes"]');
                return button && !button.disabled ? button : null;
            }, 5000);
            if (!saveButton) throw new Error(targetCycle + ' の保存ボタンが有効になりませんでした');
            clickLikeUser(saveButton);

            const saved = await waitFor(() => {
                const current = findBogyoCycleRow(targetCycle);
                if (!current || current.row.querySelector('input[aria-label="DS Soft Cap"]')) return false;
                const cells = current.row.querySelectorAll('td');
                const savedSoft = Number(normalizeText(cells[current.softIndex]?.textContent).replace(/,/g, ''));
                const savedHard = Number(normalizeText(cells[current.hardIndex]?.textContent).replace(/,/g, ''));
                return savedSoft === softValue && savedHard === hardValue;
            }, 30000);
            if (!saved) throw new Error(targetCycle + ' の保存結果を確認できませんでした');

            completedCycles.push(targetCycle);
            completedReasons[targetCycle] = selectedReason;
            console.info('[SchedulingUI] BOGYO CapSet保存完了:', targetCycle, { soft: softValue, hard: hardValue, reason: selectedReason });
            await sleep(500);
        }

        setBogyoStatus(skippedCycles.length ? 'CapSet完了（一部スキップ）' : 'CapSet完了');
        await sleep(600);
        setBogyoStatus('');
        const reasonSummary = cyclesToProcess.map(cycle => cycle + ': ' + (completedReasons[cycle] || '未処理')).join('\n');
        alert('BOGYO CapSetが完了しました。\n' + reasonSummary);
        console.info('[SchedulingUI] BOGYO CapSet完了:', targetDate, targetNode, {
            completed: completedCycles,
            skipped: skippedCycles
        });
    } catch (error) {
        console.error('[SchedulingUI] BOGYO CapSet自動入力エラー', error);
        const completedMessage = completedCycles.length
            ? '\n完了済み: ' + completedCycles.join(', ')
            : '\n完了済み: なし';
        const skippedMessage = skippedCycles.length
            ? '\nスキップ済み: ' + skippedCycles.join(', ')
            : '';
        setBogyoStatus('');
        alert('BOGYO CapSetの自動入力に失敗しました。' + completedMessage + skippedMessage + '\n' + error.message);
    } finally {
        setBogyoStatus('');
        try { GM_deleteValue(requestStorageKey); } catch (error) { }
    }
}

function newFunction() {
    (function () {
        'use strict';

        // === スクリプトバージョン（ヘッダーの @version と同期） ===
        const SCRIPT_VERSION = (typeof GM_info !== 'undefined' && GM_info.script && GM_info.script.version)
            ? GM_info.script.version
            : '23.1';

        // === 同一開始時刻あたりの必須上限（Yard capacity / 超過でハイライト） ===
        const YARD_CAPACITY_DEFAULT = 15;
        const YARD_CAPACITY_MIN = 1;
        const YARD_CAPACITY_MAX = 999;

        // === 状態管理 ===
        let currentSSDData = null;
        let currentTimeDataList = [];
        let currentBlockDataList = [];
        let currentBsAdjustDataList = [];
        let currentTotals = { accepted: 0, required: 0, proDPAccepted: 0, proDPRequired: 0 };
        let isCalculating = false;
        let debounceTimer = null;
        let observer = null;
        let cachedTable = null;
        let isFutureRequiredDownloading = false;
        // 取得を開始したボタン ('week' | 'fill' | null)。「取得中」表示を出す対象を決める
        let futureDownloadSource = null;
        // Fill取得の進捗ラベル（例: '3/14'）。空文字なら「取得中」を表示
        let fillProgressLabel = '';
        let lastCalculatedTime = '';
        // 再描画の抑止・遅延用
        let isRenderingUI = false;
        let lastRenderSignature = '';
        let sprFileDialogOpen = false;
        let sprFileProcessor = null;
        let deferredRenderCount = 0;

        // === プリコンパイル正規表現 ===
        const TIME_REGEX = /(\d+):(\d+)\s*(午前|午後|am|pm)/i;
        const TIME_STRICT_REGEX = /^\d{1,2}:\d{2}\s*(午前|午後|am|pm)$/i;
        const DIGIT_REGEX = /^\d+$/;
        const DECIMAL_REGEX = /^\d+(?:\.\d+)?$/;
        const DURATION_REGEX = /^(\d+(?:\.\d+)?)\s*hours?$/i;
        const JP_DATE_REGEX = /(\d+)-(\d+)月/;
        const EN_DATE_REGEX = /\b(\d{1,2})-([A-Za-z]{3,9})\b/i;
        const EN_MONTHS = Object.freeze({
            jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3,
            apr: 4, april: 4, may: 5, jun: 6, june: 6, jul: 7, july: 7,
            aug: 8, august: 8, sep: 9, sept: 9, september: 9,
            oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12
        });
        const REQUIRED_REGEX = /text:\s*required\(\)/;
        const SCHEDULED_REGEX = /text:\s*scheduled\(\)/;
        const CYCLE_TEXT_REGEX = /\b(CYCLE[\s_-]*[A-Z0-9_]+)\b/i;

        // === 定数 ===
        const SSD_DEFAULTS = {
            'SSD_1': 1, 'SSD_C1': 1, 'SSD_1_B': 1, 'SSD_2': 1,
            'SSD_3': 1, 'SSD_C3': 1, 'SSD_3_B': 1, 'SSD_4': 1
        };
        const SSD_ADJUSTMENT_DEFAULTS = {
            'SSD_1': 0, 'SSD_C1': 0, 'SSD_1_B': 0, 'SSD_2': 0,
            'SSD_3': 0, 'SSD_C3': 0, 'SSD_3_B': 0, 'SSD_4': 0
        };
        const SSD_SOFT_ADJUSTMENT_DEFAULTS = {
            'SSD_1': 0, 'SSD_C1': 0, 'SSD_1_B': 0, 'SSD_2': 0,
            'SSD_3': 0, 'SSD_C3': 0, 'SSD_3_B': 0, 'SSD_4': 0
        };
        const C1C3_OVERRIDE_DEFAULTS = { 'SSD_C1': 0, 'SSD_C3': 0, 'SSD_C1_1': 0, 'SSD_C1_1B': 0, 'SSD_C3_3B': 0, 'SSD_C3_4': 0, 'CVP_BUF_1': 0, 'CVP_BUF_1B': 0, 'CVP_BUF_3B': 0, 'CVP_BUF_4': 0 };
        const CVP_FIXED_OVERRIDE_KEYS = ['SSD_C1_1', 'SSD_C1_1B', 'SSD_C3_3B', 'SSD_C3_4'];
        const CVP_BUFFER_OVERRIDE_KEYS = ['CVP_BUF_1', 'CVP_BUF_1B', 'CVP_BUF_3B', 'CVP_BUF_4'];
        const CVP_CYCLE_KEYS = ['SSD_1', 'SSD_1_B', 'SSD_3_B', 'SSD_4'];
        const CVP_CYCLE_ENABLED_DEFAULTS = { 'SSD_1': true, 'SSD_1_B': true, 'SSD_3_B': true, 'SSD_4': true };

        // === SSD時間帯（分, min <= 開始時刻 < max）===
        // 設定パネル（⚙）から変更可能。max: null = 上限なし（Infinity）
        const SSD_TIME_RANGE_DEFAULTS = {
            'SSD_1': { min: 0, max: 360 },
            'SSD_C1': { min: 360, max: 360 }, // 現行仕様維持（手入力override用）
            'SSD_1_B': { min: 360, max: 540 },
            'SSD_2': { min: 540, max: 720 },
            'SSD_3': { min: 720, max: 960 },
            'SSD_C3': { min: 960, max: 960 }, // 現行仕様維持（手入力override用）
            'SSD_3_B': { min: 960, max: 1140 },
            'SSD_4': { min: 1140, max: null }  // null = Infinity
        };
        const SSD_TIME_RANGE_ORDER = ['SSD_1', 'SSD_C1', 'SSD_1_B', 'SSD_2', 'SSD_3', 'SSD_C3', 'SSD_3_B', 'SSD_4'];

        // 同じ境界時刻を共有するフィールド（連動用）
        const SSD_TIME_BOUNDARY_GROUPS = [
            ['SSD_1.min'],
            ['SSD_1.max', 'SSD_C1.min', 'SSD_C1.max', 'SSD_1_B.min'],
            ['SSD_1_B.max', 'SSD_2.min'],
            ['SSD_2.max', 'SSD_3.min'],
            ['SSD_3.max', 'SSD_C3.min', 'SSD_C3.max', 'SSD_3_B.min'],
            ['SSD_3_B.max', 'SSD_4.min']
        ];

        // 実際に判定で使う配列（applySSDTimeRanges() で構築）
        let SSD_TIME_RANGES = SSD_TIME_RANGE_ORDER.map(k => ({
            key: k,
            min: SSD_TIME_RANGE_DEFAULTS[k].min,
            max: SSD_TIME_RANGE_DEFAULTS[k].max === null ? Infinity : SSD_TIME_RANGE_DEFAULTS[k].max
        }));

        const SSD_LIST = ['SSD_1', 'SSD_1_B', 'SSD_2', 'SSD_3', 'SSD_3_B', 'SSD_4', 'SSD_C1', 'SSD_C3'];
        const SPR_LIST = ['SSD_1', 'SSD_1_B', 'SSD_2', 'SSD_3', 'SSD_3_B', 'SSD_4'];
        const SSDF_LIST = ['SSDF_1', 'SSDF_2', 'SSDF_3', 'SSDF_4', 'SSDF_5', 'SSDF_6', 'SSDF_7', 'SSDF_8'];
        const SSDF_DEFAULTS = {
            'SSDF_1': 50, 'SSDF_2': 30.8, 'SSDF_3': 26.9, 'SSDF_4': 33.9,
            'SSDF_5': 32, 'SSDF_6': 26, 'SSDF_7': 1, 'SSDF_8': 1
        };
        const SSDF_ADJUSTMENT_DEFAULTS = {};
        SSDF_LIST.forEach(k => {
            SSDF_ADJUSTMENT_DEFAULTS[k] = 0;
        });
        const SSDF_LENGTH_SPR_DEFAULTS = {
            'SSDF_1': { '5': 59.1, '4.5': 55.7, '4': 48.8, '3.5': 39.5, '3': 27.3, '2.5': 12, '2': 14.1 },
            'SSDF_2': { '5': 38.5, '4.5': 53.6, '4': 49.8, '3.5': 46, '3': 26.9, '2.5': 19.5, '2': 12, '1.5': 16 },
            'SSDF_3': { '4.5': 32.1, '4': 39.5, '3.5': 21.2, '3': 24.8, '2.5': 20, '2': 17 },
            'SSDF_4': { '5': 57.8, '4.5': 43, '4': 42.9, '3.5': 32.7, '3': 26.2, '2.5': 18.2, '2': 14 },
            'SSDF_5': { '5': 54.7, '4.5': 52.4, '4': 41.1, '3.5': 30.2, '3': 25.8, '2.5': 15.1, '2': 11.8 },
            'SSDF_6': { '4.5': 38.2, '4': 42.4, '3.5': 31.5, '3': 23, '2.5': 17.6, '2': 9.4 },
            'SSDF_7': {},
            'SSDF_8': {}
        };
        // 8 Sector は deliveryWindowEnd を start inclusive / end exclusive で分類する。
        const SSDF_TIME_RANGES = [
            { key: 'SSDF_1', min: 0, max: 420 },
            { key: 'SSDF_2', min: 420, max: 600 },
            { key: 'SSDF_3', min: 600, max: 780 },
            { key: 'SSDF_4', min: 780, max: 960 },
            { key: 'SSDF_5', min: 960, max: 1140 },
            { key: 'SSDF_6', min: 1140, max: 1260 },
            { key: 'SSDF_7', min: 1260, max: 1320 },
            { key: 'SSDF_8', min: 1320, max: 1440 }
        ];

        const getCycleMode = () => getStorage('dsp-cycle-mode', '6') === '8' ? '8' : '6';
        const saveCycleMode = (mode) => setStorage('dsp-cycle-mode', mode === '8' ? '8' : '6');
        const isEightSectorMode = () => getCycleMode() === '8';
        const getActiveCycleKeys = () => isEightSectorMode() ? SSDF_LIST : SSD_LIST;
        const getActivePrimaryCycleKeys = () => isEightSectorMode() ? SSDF_LIST : SPR_LIST;
        const getModeStorageKey = (sixKey, eightKey) => isEightSectorMode() ? eightKey : sixKey;

        // === SSD表示名（内部キーは固定、表示・Excel出力名のみ変更可）===
        const SSD_LABEL_DEFAULTS = {};
        SSD_TIME_RANGE_ORDER.forEach(k => { SSD_LABEL_DEFAULTS[k] = k; });

        // === 未来1週間必須ダウンロード設定 ===
        // 横 = 日付 / 縦 = SSD
        // 1_B / 3_B も含めて出力
        const FUTURE_REQUIRED_EXPORT_KEYS = ['SSD_1', 'SSD_1_B', 'SSD_2', 'SSD_3', 'SSD_3_B', 'SSD_4'];
        const FUTURE_REQUIRED_DAYS = 7;
        const FUTURE_REQUIRED_START_OFFSET = 0; // 0 = 選択中の日付を含む1週間

        // === Daily SPR設定テンプレート（Amazon Drive） ===
        const SPR_TEMPLATE_NAME = 'Daily SPR設定.xlsx';
        const SPR_TEMPLATE_URL = 'https://drive.corp.amazon.com/view/yuyna@/Daily%20SPR%E8%A8%AD%E5%AE%9A.xlsx?download=true';
        const SPR_TEMPLATE_8_NAME = 'Daily SPR設定_8Sector.xlsx';
        const SPR_TEMPLATE_8_URL = 'https://drive.corp.amazon.com/documents/yuyna@/Daily%20SPR%E8%A8%AD%E5%AE%9A_8Sector.xlsx';

        // === Cap Set Fileテンプレート ===
        const BOGYO_CAP_SET_URL = 'https://bogyov2.harmony.a2z.com/ssd-updates';
        const CAP_SET_TEMPLATE_URL = 'https://amazon.awsapps.com/workdocs-amazon/index.html#/document/c26cf02264749b290c47c8f444d377c428eb7d762d5bb220483d70dd03cab162';
        const CAP_SET_REASON_OPTIONS = Object.freeze([
            'Increase - OTR Capacity Adjustment',
            'Increase - UTR Capacity Adjustment',
            'Increase - Volume acquisition',
            'Increase - CVP attainment',
            'Increase - Over Route recovery',
            'Increase - Core injection',
            'Increase - SSD-G',
            'Decrease - OTR capacity',
            'Decrease - UTR capacity',
            'Decrease - Break prevention',
            'Decrease - Core injection',
            'Decrease - SSD-G',
            'Increase - Other理由を明記してください',
            'Decrease - Other 理由を明記してください',
            'COSI Weekly Setting'
        ]);
        const CAP_SET_CYCLE_OPTIONS = Object.freeze([
            'SSD_1', 'SSD_1_B', 'SSD_2', 'SSD_3', 'SSD_3_B', 'SSD_4',
            'SSD_5', 'SSD_6', 'SSD_7', 'SSD_8', 'SSD_C1', 'SSD_C3',
            'SSDF_1', 'SSDF_2', 'SSDF_3', 'SSDF_4', 'SSDF_5', 'SSDF_6', 'SSDF_7', 'SSDF_8'
        ]);
        const CAP_SET_NOTES = Object.freeze([
            '※調整したいStation、Cycle、Soft Caps、Hard Capsの値を入力してください',
            '※半角文字で入力してください',
            '※Capsの数値にカンマ等を入れないでください',
            '※reasonに該当がない場合は直接理由を記載してください。',
            '※SSD_5~8は現在8CycleNode限定です。',
            '※Tier2 NodeはSSD1/2/3を使用してください',
            '※VFK1/VIT1はSSD1~4'
        ]);

        // === Fillサマリー設定 ===
        const FILL_DAYS_DEFAULT = 7;
        const FILL_DAYS_MIN = 1;
        const FILL_DAYS_MAX = 31;


        // === ユーティリティ ===
        const STANDARD_ROW_SERVICE_TYPES = new Set([
            'Standard Parcel',
            'Passenger Car Small',
            'DSP Initiated Work (Standard Vehicle)'
        ]);
        const canonicalizeServiceTypeName = (value) => {
            const raw = String(value || '').trim();
            const spaced = raw.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
            return spaced.toLowerCase() === 'amflex kei car sml' ? 'AmFlex Kei Car Sml' : raw;
        };
        const isServiceTypeName = (name) => {
            const normalized = canonicalizeServiceTypeName(name);
            return normalized.includes('AmFlex') || STANDARD_ROW_SERVICE_TYPES.has(normalized);
        };

        const getStationCodeFromSelectorTitle = () => {
            const title = document.querySelector('.selectorTitle')?.textContent?.trim() || '';
            const match = /\(([A-Z0-9]{3,8})\)/i.exec(title);
            return match ? match[1].toUpperCase() : '';
        };

        const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

        const parseTime = (timeStr) => {
            const match = TIME_REGEX.exec(timeStr);
            if (!match) return 0;
            let hour = +match[1];
            const minute = +match[2];
            const period = match[3].toLowerCase();
            if ((period === '午後' || period === 'pm') && hour !== 12) hour += 12;
            if ((period === '午前' || period === 'am') && hour === 12) hour = 0;
            return hour * 60 + minute;
        };

        // "2 hours 30 minutes" / "3 hours" / "45 minutes" → 時間（小数）
        const parseDurationToHours = (text) => {
            if (!text) return '';
            const t = String(text).trim();
            const h = /(\d+(?:\.\d+)?)\s*(?:hours?|時間)/i.exec(t);
            const m = /(\d+)\s*(?:minutes?|mins?|分)/i.exec(t);
            if (!h && !m) return '';
            const hours = (h ? parseFloat(h[1]) : 0) + (m ? Number(m[1]) / 60 : 0);
            if (!hours) return '';
            return Math.round(hours * 100) / 100;
        };

        const getSSDGroup = (timeMinutes) => {
            for (let i = 0; i < SSD_TIME_RANGES.length; i++) {
                const r = SSD_TIME_RANGES[i];
                if (timeMinutes >= r.min && timeMinutes < r.max) return r.key;
            }
            return null;
        };

        const getPageKo = () => {
            try {
                if (typeof unsafeWindow !== 'undefined' && unsafeWindow && unsafeWindow.ko) return unsafeWindow.ko;
            } catch (e) { }
            try {
                if (window && window.ko) return window.ko;
            } catch (e) { }
            return null;
        };

        const unwrapKoValue = (value) => {
            let current = value;
            const koApi = getPageKo();
            for (let i = 0; i < 4 && typeof current === 'function'; i++) {
                try {
                    current = koApi && typeof koApi.unwrap === 'function' ? koApi.unwrap(current) : current();
                } catch (e) { return null; }
            }
            return current;
        };

        const getValidDateMinutes = (value) => {
            if (!value || typeof value.getTime !== 'function') return null;
            try {
                const time = value.getTime();
                return Number.isFinite(time) ? value.getHours() * 60 + value.getMinutes() : null;
            } catch (e) { return null; }
        };

        const normalizeHourMinute = (hour, minute) => {
            const h = Number(hour);
            const m = Number(minute);
            if (!Number.isFinite(h) || !Number.isFinite(m) || m < 0 || m >= 60) return null;
            if (h === 24 && m === 0) return 0;
            if (h < 0 || h >= 24) return null;
            return Math.floor(h) * 60 + Math.floor(m);
        };

        const parseDeliveryWindowEndMinutes = (raw) => {
            const value = unwrapKoValue(raw);
            if (value === null || value === undefined || value === '') return null;

            const directDateMinutes = getValidDateMinutes(value);
            if (directDateMinutes !== null) return directDateMinutes;

            if (typeof value === 'number') {
                if (!Number.isFinite(value) || value < 0) return null;
                if (value <= 1440) return Math.floor(value) % 1440;
                // 1日以内の整数は秒単位、Unix timeは桁数で秒/ミリ秒を区別する。
                if (Number.isInteger(value) && value <= 86400) return Math.floor(value / 60) % 1440;
                if (value >= 1e9 && value < 1e11) return getValidDateMinutes(new Date(value * 1000));
                if (value >= 1e11 && value < 1e14) return getValidDateMinutes(new Date(value));
                return null;
            }

            if (typeof value === 'object') {
                if (typeof value.toDate === 'function') {
                    try {
                        const dateMinutes = getValidDateMinutes(value.toDate());
                        if (dateMinutes !== null) return dateMinutes;
                    } catch (e) { }
                }
                let hour = value.hour !== undefined ? value.hour : value.hours;
                let minute = value.minute !== undefined ? value.minute : value.minutes;
                try { if (typeof hour === 'function') hour = hour.call(value); } catch (e) { hour = null; }
                try { if (typeof minute === 'function') minute = minute.call(value); } catch (e) { minute = null; }
                const objectMinutes = normalizeHourMinute(unwrapKoValue(hour), unwrapKoValue(minute));
                if (objectMinutes !== null) return objectMinutes;
            }

            const text = String(value).trim();
            if (/^\d+(?:\.\d+)?$/.test(text)) return parseDeliveryWindowEndMinutes(Number(text));
            // 日付付き文字列はタイムゾーンを含めてDateに解釈する。
            if (/\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{4}-\d{2}-\d{2}T/i.test(text)) {
                const dateMinutes = getValidDateMinutes(new Date(text));
                if (dateMinutes !== null) return dateMinutes;
            }

            const match = /(午前|午後|am|pm)?\s*(\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*(午前|午後|am|pm)?/i.exec(text);
            if (match) {
                let hour = Number(match[2]);
                const minute = Number(match[3]);
                const period = String(match[1] || match[4] || '').toLowerCase();
                if ((period === '午後' || period === 'pm') && hour !== 12) hour += 12;
                if ((period === '午前' || period === 'am') && hour === 12) hour = 0;
                const textMinutes = normalizeHourMinute(hour, minute);
                if (textMinutes !== null) return textMinutes;
            }

            return getValidDateMinutes(new Date(text));
        };

        const getDeliveryWindowEndMinutes = (row) => {
            const koApi = getPageKo();
            if (!koApi || !row) return null;

            const models = [];
            const seenModels = new Set();
            const addModel = value => {
                const model = unwrapKoValue(value);
                if (model === null || model === undefined || seenModels.has(model)) return;
                seenModels.add(model);
                models.push(model);
            };
            const getContext = node => {
                if (typeof koApi.contextFor !== 'function') return null;
                try { return koApi.contextFor(node); } catch (e) { return null; }
            };
            const addDataFor = node => {
                if (typeof koApi.dataFor !== 'function') return;
                try { addModel(koApi.dataFor(node)); } catch (e) { }
            };

            // provider行自身のdirect modelを最優先し、そのcontextの祖先model、祖先DOMのmodelの順に確認する。
            const rowContext = getContext(row);
            if (rowContext) addModel(rowContext.$data);
            addDataFor(row);
            if (rowContext) (rowContext.$parents || []).forEach(addModel);

            for (let node = row.parentElement; node && node.nodeType === 1; node = node.parentElement) {
                const context = getContext(node);
                if (context) addModel(context.$data);
                addDataFor(node);
                if (context) (context.$parents || []).forEach(addModel);
                if (node.tagName === 'TABLE') break;
            }

            for (let i = 0; i < models.length; i++) {
                const model = models[i];
                try {
                    if (!('deliveryWindowEnd' in Object(model))) continue;
                    const minutes = parseDeliveryWindowEndMinutes(model.deliveryWindowEnd);
                    if (minutes !== null) return minutes;
                } catch (e) { }
            }
            return null;
        };

        const calculateDeliveryWindowEndMinutes = (startMinutes, blockLengthHours) => {
            if (startMinutes === null || startMinutes === undefined || startMinutes === '') return null;
            if (blockLengthHours === null || blockLengthHours === undefined || blockLengthHours === '') return null;
            const start = Number(startMinutes);
            const length = Number(blockLengthHours);
            if (!Number.isFinite(start) || start < 0 || start >= 1440 || !Number.isFinite(length) || length <= 0) return null;
            return (Math.floor(start) + Math.round(length * 60)) % 1440;
        };

        const getSSDFGroup = (deliveryWindowEndMinutes) => {
            if (deliveryWindowEndMinutes === null || deliveryWindowEndMinutes === undefined || deliveryWindowEndMinutes === '') return null;
            const minutes = Number(deliveryWindowEndMinutes);
            if (!Number.isFinite(minutes)) return null;
            for (let i = 0; i < SSDF_TIME_RANGES.length; i++) {
                const r = SSDF_TIME_RANGES[i];
                if (minutes >= r.min && minutes < r.max) return r.key;
            }
            return null;
        };

        const getShortServiceType = (name) => {
            if (!name) return '-';
            const canonical = canonicalizeServiceTypeName(name);
            if (canonical === 'AmFlex Kei Car Sml') return canonical;
            const parts = canonical.split('_');
            return parts.length >= 2 ? parts.slice(1).join('_') : canonical;
        };

        // AmFlex Kei Van / AmFlex Kei Car Sml の必須・受諾を集計
        // ProDP は timeDataList 生成時点で除外済み
        const calcVanCarCounts = (list) => {
            let vanReq = 0, vanAcc = 0, carReq = 0, carAcc = 0;
            (list || []).forEach(function (td) {
                if (td.isDSP) return;
                const n = String(td.serviceType || '').replace(/_/g, ' ');
                if (/Car\s*Sml/i.test(n)) {
                    carReq += td.required || 0;
                    carAcc += td.accepted || 0;
                } else if (/\bVan\b/i.test(n)) {
                    vanReq += td.required || 0;
                    vanAcc += td.accepted || 0;
                }
            });
            return { vanReq, vanAcc, carReq, carAcc };
        };

        const getBaseAccepted = (sk, d, overrides) => (sk === 'SSD_C1' || sk === 'SSD_C3') ? (overrides[sk] || 0) : d.accepted;

        const applyPct = (baseSoft, pct) => Math.round(baseSoft * (1 + pct / 100));

        const applyPctForSSD = (sk, baseSoft, pct) => {
            if (sk === 'SSD_C1' || sk === 'SSD_C3') return Math.round(baseSoft);
            return applyPct(baseSoft, pct);
        };

        // overrides['SSD_C1'] = 1B入力値 (= SSD_1_B に割り当てる枠数)
        // SSD_1_B の Soft は override値そのもの、SSD_C1 の Soft は (受諾×SPR) - override値
        const applySubtract = (sk, soft, overrides, subtract) => {
            if (!subtract) return soft;
            if (sk === 'SSD_1_B') return Math.max(0, soft - (overrides['SSD_C1'] || 0));
            if (sk === 'SSD_3_B') return Math.max(0, soft - (overrides['SSD_C3'] || 0));
            return soft;
        };

        const applySoftAdjustment = (soft, adjust) => Math.max(0, soft + (adjust || 0));

        const getCycleMultiplier = (sk, multipliers) => (sk === 'SSD_C1' || sk === 'SSD_C3') ? 1 : (multipliers[sk] || 1);

        // 入力値固定モードで、入力値が「受諾 × SPR」を超えないようにする上限
        const getFixedInputMax = (dataKey, ssdData, multipliers) => {
            const accepted = ssdData && ssdData[dataKey] ? ssdData[dataKey].accepted : 0;
            const spr = multipliers ? (multipliers[dataKey] || 1) : 1;
            const bogyoAcceptedSoft = getBogyoAcceptedSoftForCycle(dataKey, spr);
            return Math.max(0, bogyoAcceptedSoft === null ? Math.round(accepted * spr) : bogyoAcceptedSoft);
        };

        const capFixedInput = (dataKey, value, ssdData, multipliers) => {
            const max = getFixedInputMax(dataKey, ssdData, multipliers);
            const v = Math.max(0, Number(value) || 0);
            return Math.min(v, max);
        };

        const calculateCycleSoft = (sk, baseValue, buffer, multiplier, pct, overrides, subtract, softAdjust, ssdData, allMultipliers) => {
            const cvpFixedMode = CVP_FIXED_OVERRIDE_KEYS.every(k => overrides && overrides[k] !== undefined);
            const cvpCycleEnabled = overrides && overrides.__cvpCycleEnabled
                ? overrides.__cvpCycleEnabled
                : CVP_CYCLE_ENABLED_DEFAULTS;
            const bogyoAcceptedSoft = getBogyoAcceptedSoftForCycle(sk, multiplier);
            const normalBaseSoft = (bogyoAcceptedSoft === null ? baseValue * multiplier : bogyoAcceptedSoft) + buffer * multiplier;
            if (!cvpFixedMode && (sk === 'SSD_C1' || sk === 'SSD_C3')) return 0;
            if (subtract && cvpFixedMode && CVP_CYCLE_KEYS.includes(sk) && cvpCycleEnabled[sk] === false) {
                const baseSoft = normalBaseSoft;
                return applySoftAdjustment(applyPctForSSD(sk, baseSoft, pct), softAdjust);
            }
            if (subtract && cvpFixedMode) {
                const fixedMode = get1B3BFixedMode();
                if (sk === 'SSD_1') {
                    if (fixedMode) {
                        // 入力値固定：SSD_C1_1の値をベースにする（上限は SSD_1 の受諾×SPR）
                        const baseRaw = overrides['SSD_C1_1'] !== undefined ? overrides['SSD_C1_1'] : baseValue;
                        const base = capFixedInput('SSD_1', baseRaw, ssdData, allMultipliers);
                        const maxSoft = getFixedInputMax('SSD_1', ssdData, allMultipliers);
                        const baseSoft = base + buffer * multiplier;
                        const soft = applySoftAdjustment(applyPct(baseSoft, pct), softAdjust);
                        return Math.min(maxSoft, soft);
                    } else {
                        // 減算モード：通常計算 - SSD_C1_1入力値
                        const baseSoft = normalBaseSoft;
                        const soft = applySoftAdjustment(applyPct(baseSoft, pct), softAdjust);
                        return Math.max(0, soft - (overrides['SSD_C1_1'] || 0));
                    }
                }
                if (sk === 'SSD_1_B') {
                    if (fixedMode) {
                        // 入力値固定：SSD_C1_1Bの値をベースにする
                        const baseRaw = overrides['SSD_C1_1B'] !== undefined ? overrides['SSD_C1_1B'] : baseValue;
                        const base = capFixedInput('SSD_1_B', baseRaw, ssdData, allMultipliers);
                        const maxSoft = getFixedInputMax('SSD_1_B', ssdData, allMultipliers);
                        const baseSoft = base + buffer * multiplier;
                        const soft = applySoftAdjustment(applyPct(baseSoft, pct), softAdjust);
                        return Math.min(maxSoft, soft);
                    } else {
                        // 減算モード：通常計算 - SSD_C1_1B入力値
                        const baseSoft = normalBaseSoft;
                        const soft = applySoftAdjustment(applyPct(baseSoft, pct), softAdjust);
                        return Math.max(0, soft - (overrides['SSD_C1_1B'] || 0));
                    }
                }
                if (sk === 'SSD_3_B') {
                    if (fixedMode) {
                        // 入力値固定：SSD_C3_3Bの値をベースにする
                        const baseRaw = overrides['SSD_C3_3B'] !== undefined ? overrides['SSD_C3_3B'] : baseValue;
                        const base = capFixedInput('SSD_3_B', baseRaw, ssdData, allMultipliers);
                        const maxSoft = getFixedInputMax('SSD_3_B', ssdData, allMultipliers);
                        const baseSoft = base + buffer * multiplier;
                        const soft = applySoftAdjustment(applyPct(baseSoft, pct), softAdjust);
                        return Math.min(maxSoft, soft);
                    } else {
                        // 減算モード：通常計算 - SSD_C3_3B入力値
                        const baseSoft = normalBaseSoft;
                        const soft = applySoftAdjustment(applyPct(baseSoft, pct), softAdjust);
                        return Math.max(0, soft - (overrides['SSD_C3_3B'] || 0));
                    }
                }
                if (sk === 'SSD_4') {
                    if (fixedMode) {
                        // 入力値固定：SSD_C3_4の値をベースにする
                        const baseRaw = overrides['SSD_C3_4'] !== undefined ? overrides['SSD_C3_4'] : baseValue;
                        const base = capFixedInput('SSD_4', baseRaw, ssdData, allMultipliers);
                        const maxSoft = getFixedInputMax('SSD_4', ssdData, allMultipliers);
                        const baseSoft = base + buffer * multiplier;
                        const soft = applySoftAdjustment(applyPct(baseSoft, pct), softAdjust);
                        return Math.min(maxSoft, soft);
                    } else {
                        // 減算モード：通常計算 - SSD_C3_4入力値
                        const baseSoft = normalBaseSoft;
                        const soft = applySoftAdjustment(applyPct(baseSoft, pct), softAdjust);
                        return Math.max(0, soft - (overrides['SSD_C3_4'] || 0));
                    }
                }
                if (sk === 'SSD_C1') {
                    if (fixedMode) {
                        // (SSD_1の受諾×SPR_1 - SSD_1入力値) + (SSD_1_Bの受諾×SPR_1B - SSD_1B入力値) - CVP_Buffer×SPR
                        const acc1 = ssdData && ssdData['SSD_1'] ? ssdData['SSD_1'].accepted : 0;
                        const spr1 = allMultipliers ? (allMultipliers['SSD_1'] || 1) : 1;
                        const acc1B = ssdData && ssdData['SSD_1_B'] ? ssdData['SSD_1_B'].accepted : 0;
                        const spr1B = allMultipliers ? (allMultipliers['SSD_1_B'] || 1) : 1;
                        const ov = overrides || {};
                        const cycle1On = cvpCycleEnabled['SSD_1'] !== false;
                        const cycle1BOn = cvpCycleEnabled['SSD_1_B'] !== false;
                        const bogyoSoft1 = getBogyoAcceptedSoftForCycle('SSD_1', spr1);
                        const bogyoSoft1B = getBogyoAcceptedSoftForCycle('SSD_1_B', spr1B);
                        const acceptedSoft1 = bogyoSoft1 === null ? Math.round(acc1 * spr1) : bogyoSoft1;
                        const acceptedSoft1B = bogyoSoft1B === null ? Math.round(acc1B * spr1B) : bogyoSoft1B;
                        const part1 = cycle1On ? Math.max(0, acceptedSoft1 - (ov['SSD_C1_1'] || 0)) : 0;
                        const part2 = cycle1BOn ? Math.max(0, acceptedSoft1B - (ov['SSD_C1_1B'] || 0)) : 0;
                        const bufSub = (cycle1On ? Math.round((ov['CVP_BUF_1'] || 0) * spr1) : 0) +
                            (cycle1BOn ? Math.round((ov['CVP_BUF_1B'] || 0) * spr1B) : 0);
                        return Math.max(0, part1 + part2 + bufSub);
                    } else {
                        // 減算モード：入力値合算をそのまま表示
                        return overrides['SSD_C1'] || 0;
                    }
                }
                if (sk === 'SSD_C3') {
                    if (fixedMode) {
                        // (SSD_3_Bの受諾×SPR_3B - SSD_3B入力値) + (SSD_4の受諾×SPR_4 - SSD_4入力値) - CVP_Buffer×SPR
                        const acc3B = ssdData && ssdData['SSD_3_B'] ? ssdData['SSD_3_B'].accepted : 0;
                        const spr3B = allMultipliers ? (allMultipliers['SSD_3_B'] || 1) : 1;
                        const acc4 = ssdData && ssdData['SSD_4'] ? ssdData['SSD_4'].accepted : 0;
                        const spr4 = allMultipliers ? (allMultipliers['SSD_4'] || 1) : 1;
                        const ov = overrides || {};
                        const cycle3BOn = cvpCycleEnabled['SSD_3_B'] !== false;
                        const cycle4On = cvpCycleEnabled['SSD_4'] !== false;
                        const bogyoSoft3B = getBogyoAcceptedSoftForCycle('SSD_3_B', spr3B);
                        const bogyoSoft4 = getBogyoAcceptedSoftForCycle('SSD_4', spr4);
                        const acceptedSoft3B = bogyoSoft3B === null ? Math.round(acc3B * spr3B) : bogyoSoft3B;
                        const acceptedSoft4 = bogyoSoft4 === null ? Math.round(acc4 * spr4) : bogyoSoft4;
                        const part1 = cycle3BOn ? Math.max(0, acceptedSoft3B - (ov['SSD_C3_3B'] || 0)) : 0;
                        const part2 = cycle4On ? Math.max(0, acceptedSoft4 - (ov['SSD_C3_4'] || 0)) : 0;
                        const bufSub = (cycle3BOn ? Math.round((ov['CVP_BUF_3B'] || 0) * spr3B) : 0) +
                            (cycle4On ? Math.round((ov['CVP_BUF_4'] || 0) * spr4) : 0);
                        return Math.max(0, part1 + part2 + bufSub);
                    } else {
                        // 減算モード：入力値合算をそのまま表示
                        return overrides['SSD_C3'] || 0;
                    }
                }
            }
            const baseSoft = normalBaseSoft;
            return applySoftAdjustment(applyPctForSSD(sk, baseSoft, pct), softAdjust);
        };

        // === ストレージ ===
        const getStorage = (key, defaultVal) => {
            try {
                const stored = localStorage.getItem(key);
                if (stored === null) return defaultVal;
                if (typeof defaultVal === 'boolean') return stored === 'true';
                if (typeof defaultVal === 'object') return { ...defaultVal, ...JSON.parse(stored) };
                return stored;
            } catch (e) {
                return defaultVal;
            }
        };

        const setStorage = (key, val) => localStorage.setItem(key, typeof val === 'object' ? JSON.stringify(val) : String(val));

        const BOGYO_SPR_CACHE_KEY = 'dsp-bogyo-spr-cache';
        const getBogyoSprApplyEnabled = () => getStorage('dsp-bogyo-spr-apply-enabled', true);
        const saveBogyoSprApplyEnabled = (value) => setStorage('dsp-bogyo-spr-apply-enabled', !!value);
        const getBogyoSprCache = () => getStorage(BOGYO_SPR_CACHE_KEY, {});
        const getBogyoSprValues = (date, node) => {
            if (!date || !node) return {};
            const cache = getBogyoSprCache();
            const entry = cache[date + '|' + String(node).toUpperCase()];
            return entry && entry.values && typeof entry.values === 'object' ? entry.values : {};
        };
        const saveBogyoSprValues = (date, node, values) => {
            const cache = getBogyoSprCache();
            cache[date + '|' + String(node).toUpperCase()] = { values, savedAt: Date.now() };
            setStorage(BOGYO_SPR_CACHE_KEY, cache);
        };
        const formatBogyoSprValue = (value) => Number.isFinite(Number(value)) ? Number(value).toFixed(2) : '';
        const getBogyoSprServiceKey = (serviceType) => {
            const normalized = String(serviceType || '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
            if (normalized === 'AMFLEX KEI VAN') return 'van';
            if (normalized === 'AMFLEX KEI CAR' || normalized === 'AMFLEX KEI CAR SML') return 'car';
            if (normalized === 'STANDARD PARCEL') return 'dsp';
            return '';
        };
        const getCurrentBogyoSprValues = () => getBogyoSprValues(
            formatYMD(resolveBaseDateFromSelectedTab(getSelectedDateText())),
            getStationCodeFromSelectorTitle()
        );
        // BOGYO SPRがあるService Typeだけ置換し、欠損・対象外Service Typeは従来SPRを使う。
        const getBogyoAcceptedSoftForCycle = (cycle, fallbackSpr) => {
            if (!getBogyoSprApplyEnabled()) return null;
            const cycleSpr = getCurrentBogyoSprValues()[cycle];
            if (!cycleSpr || typeof cycleSpr !== 'object') return null;
            const rows = (currentTimeDataList || []).filter(td => td.ssdGroup === cycle);
            if (!rows.length) return null;

            let usedBogyoSpr = false;
            let total = 0;
            rows.forEach(td => {
                const serviceKey = getBogyoSprServiceKey(td.serviceType);
                const bogyoSpr = serviceKey ? Number(cycleSpr[serviceKey]) : NaN;
                const spr = Number.isFinite(bogyoSpr) ? bogyoSpr : fallbackSpr;
                if (Number.isFinite(bogyoSpr)) usedBogyoSpr = true;
                total += (Number(td.accepted) || 0) * spr;
            });
            return usedBogyoSpr ? Math.round(total) : null;
        };

        const getSSDMultipliers = () => getStorage(
            getModeStorageKey('dsp-ssd-multipliers', 'dsp-ssdf-multipliers'),
            isEightSectorMode() ? SSDF_DEFAULTS : SSD_DEFAULTS
        );
        const saveSSDMultipliers = (m) => setStorage(getModeStorageKey('dsp-ssd-multipliers', 'dsp-ssdf-multipliers'), m);
        const getSSDAdjustments = () => getStorage(
            getModeStorageKey('dsp-ssd-adjustments', 'dsp-ssdf-adjustments'),
            isEightSectorMode() ? SSDF_ADJUSTMENT_DEFAULTS : SSD_ADJUSTMENT_DEFAULTS
        );
        const saveSSDAdjustments = (a) => setStorage(getModeStorageKey('dsp-ssd-adjustments', 'dsp-ssdf-adjustments'), a);
        const getSSDSoftAdjustments = () => getStorage(
            getModeStorageKey('dsp-ssd-soft-adjustments', 'dsp-ssdf-soft-adjustments'),
            isEightSectorMode() ? SSDF_ADJUSTMENT_DEFAULTS : SSD_SOFT_ADJUSTMENT_DEFAULTS
        );
        const saveSSDSoftAdjustments = (a) => setStorage(getModeStorageKey('dsp-ssd-soft-adjustments', 'dsp-ssdf-soft-adjustments'), a);
        const getSoftPct = () => Number(getStorage('dsp-soft-pct', '0'));
        const saveSoftPct = (v) => setStorage('dsp-soft-pct', String(v));
        const getHardPct = () => Number(getStorage('dsp-hard-pct', '10'));
        const saveHardPct = (v) => setStorage('dsp-hard-pct', String(v));
        const getC1C3Overrides = () => getStorage('dsp-c1c3-overrides', C1C3_OVERRIDE_DEFAULTS);
        const saveC1C3Overrides = (v) => setStorage('dsp-c1c3-overrides', v);
        const getCvpApplyEnabled = () => getStorage('dsp-cvp-apply-enabled', true);
        const saveCvpApplyEnabled = (v) => setStorage('dsp-cvp-apply-enabled', !!v);
        const getCvpCycleEnabled = () => {
            const stored = getStorage('dsp-cvp-cycle-enabled', CVP_CYCLE_ENABLED_DEFAULTS);
            const out = {};
            CVP_CYCLE_KEYS.forEach(key => { out[key] = stored[key] !== false; });
            return out;
        };
        const saveCvpCycleEnabled = (v) => setStorage('dsp-cvp-cycle-enabled', v);
        const getEffectiveC1C3Overrides = () => {
            if (isEightSectorMode()) return {};
            const overrides = getC1C3Overrides();
            if (getCvpApplyEnabled()) return { ...overrides, __cvpCycleEnabled: getCvpCycleEnabled() };
            const effective = { ...overrides, 'SSD_C1': 0, 'SSD_C3': 0 };
            CVP_FIXED_OVERRIDE_KEYS.concat(CVP_BUFFER_OVERRIDE_KEYS).forEach(k => { delete effective[k]; });
            return effective;
        };
        const buildBogyoCycleCaps = () => {
            if (!currentSSDData) return {};
            const multipliers = getSSDMultipliers();
            const adjustments = getSSDAdjustments();
            const softAdjustments = getSSDSoftAdjustments();
            const overrides = getEffectiveC1C3Overrides();
            const pct = getSoftPct();
            const hardPct = getHardPct();
            const caps = {};
            getActivePrimaryCycleKeys().forEach(sk => {
                const data = currentSSDData[sk];
                if (!data) return;
                const multiplier = getCycleMultiplier(sk, multipliers);
                const baseAccepted = getBaseAccepted(sk, data, overrides);
                const soft = calculateCycleSoft(
                    sk,
                    baseAccepted,
                    adjustments[sk] || 0,
                    multiplier,
                    pct,
                    overrides,
                    true,
                    softAdjustments[sk] || 0,
                    currentSSDData,
                    multipliers
                );
                caps[sk] = {
                    soft: Math.round(soft),
                    hard: Math.round(soft * (1 + hardPct / 100))
                };
            });
            return caps;
        };
        const get1B3BFixedMode = () => true;
        // SPR算出パネルの開閉状態（再描画をまたいで保持）
        const getSprCalcPanelOpen = () => getStorage('dsp-spr-calc-open', false);
        const saveSprCalcPanelOpen = (v) => setStorage('dsp-spr-calc-open', !!v);
        // Fillダウンロードの取得日数（前回入力値を保持）
        const getFillDays = () => {
            const n = parseInt(getStorage('dsp-fill-days', String(FILL_DAYS_DEFAULT)), 10);
            if (isNaN(n)) return FILL_DAYS_DEFAULT;
            return Math.min(FILL_DAYS_MAX, Math.max(FILL_DAYS_MIN, n));
        };
        const saveFillDays = (v) => setStorage('dsp-fill-days', String(v));
        // Block数の集計基準（必須 / 受諾）
        const getSprCalcBasis = () => (getStorage('dsp-spr-calc-basis', 'required') === 'accepted' ? 'accepted' : 'required');
        const saveSprCalcBasis = (v) => setStorage('dsp-spr-calc-basis', v === 'accepted' ? 'accepted' : 'required');
        // 開始時刻別の必須 adjust（行ごとの ±台数 / SPR算出パネルのBlock数にのみ反映）
        const TIME_REQ_ADJUST_LIMIT = 999;
        const lenKeyOf = (td) => (td.blockLength === '' || td.blockLength === undefined || td.blockLength === null)
            ? '-' : String(td.blockLength);
        const normalizeTimeAdjDelta = (raw) => {
            const n = Number(raw);
            if (!Number.isFinite(n)) return 0;
            const v = Math.round(n);
            if (v === 0) return 0;
            return Math.min(TIME_REQ_ADJUST_LIMIT, Math.max(-TIME_REQ_ADJUST_LIMIT, v));
        };
        const normalizeTimeReqAdjust = (src) => {
            const out = {};
            if (src && typeof src === 'object') {
                Object.keys(src).forEach(key => {
                    const v = normalizeTimeAdjDelta(src[key]);
                    if (v !== 0) out[key] = v;
                });
            }
            return out;
        };
        const getTimeReqAdjust = () => normalizeTimeReqAdjust(getStorage('dsp-time-req-adjust', {}));
        const saveTimeReqAdjust = (v) => setStorage('dsp-time-req-adjust', normalizeTimeReqAdjust(v));

        // SPR/CVP参照ファイルのBSシートから、SUIにない最長BlockをAdjust用のOpen 0行として補完する。
        const BS_CACHE_KEY = 'dsp-bs-excel-cache';
        const normalizeBsHeader = (value) => String(value || '').trim().toLowerCase().replace(/[\s_-]+/g, '');
        const normalizeBsServiceType = (value) => String(value || '').trim().toLowerCase().replace(/[\s_]+/g, ' ');
        const parseBsDateKey = (value) => {
            if (value instanceof Date && !isNaN(value.getTime())) {
                return value.getFullYear() + '/' + String(value.getMonth() + 1).padStart(2, '0') + '/' + String(value.getDate()).padStart(2, '0');
            }
            if (typeof value === 'number' && Number.isFinite(value)) {
                const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(value) * 86400000);
                return d.getUTCFullYear() + '/' + String(d.getUTCMonth() + 1).padStart(2, '0') + '/' + String(d.getUTCDate()).padStart(2, '0');
            }
            const text = String(value || '').trim();
            const match = /^(\d{4})[\/-](\d{1,2})[\/-](\d{1,2})/.exec(text);
            if (!match) return '';
            return match[1] + '/' + String(Number(match[2])).padStart(2, '0') + '/' + String(Number(match[3])).padStart(2, '0');
        };
        const parseBsTimeMinutes = (value) => {
            if (value instanceof Date && !isNaN(value.getTime())) return value.getHours() * 60 + value.getMinutes();
            if (typeof value === 'number' && Number.isFinite(value)) {
                if (value >= 0 && value < 1) return Math.round(value * 1440) % 1440;
                if (value >= 0 && value <= 24) return Math.round(value * 60) % 1440;
                return Math.round((((value % 1) + 1) % 1) * 1440) % 1440;
            }
            const text = String(value || '').trim();
            const match = /^(\d{1,2}):(\d{2})(?::\d{2})?\s*(午前|午後|am|pm)?$/i.exec(text);
            if (!match) return null;
            let hour = Number(match[1]);
            const minute = Number(match[2]);
            const period = String(match[3] || '').toLowerCase();
            if (minute > 59 || hour > 24) return null;
            if ((period === '午後' || period === 'pm') && hour !== 12) hour += 12;
            if ((period === '午前' || period === 'am') && hour === 12) hour = 0;
            return (hour * 60 + minute) % 1440;
        };
        const parseBsSheetJson = (json) => {
            if (!Array.isArray(json) || json.length < 2) return [];
            const header = json[0] || [];
            const columns = {};
            header.forEach((value, index) => { columns[normalizeBsHeader(value)] = index; });
            const requiredHeaders = ['servicetype', 'starttime', 'ofddate', 'blocklength'];
            if (requiredHeaders.some(name => columns[name] === undefined)) return [];

            const rows = [];
            for (let i = 1; i < json.length; i++) {
                const source = json[i] || [];
                const serviceType = canonicalizeServiceTypeName(source[columns.servicetype]);
                const timeMinutes = parseBsTimeMinutes(source[columns.starttime]);
                const dateKey = parseBsDateKey(source[columns.ofddate]);
                const blockLength = Number(source[columns.blocklength]);
                if (!serviceType || timeMinutes === null || !dateKey || !Number.isFinite(blockLength) || blockLength <= 0) continue;
                rows.push({
                    parent: columns.parent === undefined ? '' : String(source[columns.parent] || '').trim().toUpperCase(),
                    node: columns.node === undefined ? '' : String(source[columns.node] || '').trim().toUpperCase(),
                    serviceType,
                    serviceTypeKey: normalizeBsServiceType(serviceType),
                    cycle: columns.cycle === undefined ? '' : String(source[columns.cycle] || '').trim(),
                    timeMinutes,
                    endMinutes: columns.endtime === undefined ? null : parseBsTimeMinutes(source[columns.endtime]),
                    dateKey,
                    blockLength
                });
            }
            return rows;
        };
        const saveBsSheetRows = (rows) => {
            try {
                if (rows && rows.length) localStorage.setItem(BS_CACHE_KEY, JSON.stringify(rows));
                else localStorage.removeItem(BS_CACHE_KEY);
            } catch (error) {
                console.warn('[SchedulingUI] BSシートのキャッシュ保存に失敗しました', error);
            }
        };
        const getBsSheetRows = () => {
            try {
                const cached = localStorage.getItem(BS_CACHE_KEY);
                return cached ? JSON.parse(cached) : [];
            } catch (error) {
                return [];
            }
        };
        const getCurrentBsSheetRows = () => {
            const selectedDate = formatYMD(resolveBaseDateFromSelectedTab(getSelectedDateText()));
            const stationCode = getStationCodeFromSelectorTitle();
            return getBsSheetRows().filter(row => {
                if (!row || row.dateKey !== selectedDate) return false;
                if (!stationCode || (!row.parent && !row.node)) return true;
                return row.parent === stationCode || row.node === stationCode;
            });
        };
        const bsBlockKeyOf = (row) => normalizeBsServiceType(row.serviceType) + '|' +
            String(row.timeMinutes) + '|' + String(Number(row.blockLength));
        const buildBsAdjustRows = (suiRows) => {
            const sourceRows = getCurrentBsSheetRows();
            const groups = new Map();
            sourceRows.forEach(row => {
                const key = row.serviceTypeKey + '|' + row.timeMinutes;
                if (!groups.has(key)) groups.set(key, []);
                groups.get(key).push(row);
            });

            const out = [];
            groups.forEach(rows => {
                const sample = rows[0];
                const eligibleRows = sample.serviceTypeKey === 'amflex kei car sml'
                    ? rows.filter(row => Number(row.blockLength) <= 3)
                    : rows;
                if (eligibleRows.length === 0) return;
                const maxLength = Math.max(...eligibleRows.map(row => Number(row.blockLength)));
                const matchingSuiRows = (suiRows || []).filter(td =>
                    normalizeBsServiceType(td.serviceType) === sample.serviceTypeKey && td.timeMinutes === sample.timeMinutes);
                const maxExistsInSui = matchingSuiRows.some(td => {
                    const length = Number(td.blockLength);
                    return Number.isFinite(length) && Math.abs(length - maxLength) < 0.000001;
                });
                if (maxExistsInSui) return;

                eligibleRows.filter(row => Math.abs(Number(row.blockLength) - maxLength) < 0.000001).forEach(row => {
                    const neighbor = matchingSuiRows[0] || null;
                    const calculatedEnd = row.endMinutes === null
                        ? (row.timeMinutes + Math.round(row.blockLength * 60)) % 1440
                        : row.endMinutes;
                    const activeKeys = getActivePrimaryCycleKeys();
                    const bsCycleKey = String(row.cycle || '').trim().toUpperCase();
                    const ssdGroup = (neighbor && neighbor.ssdGroup)
                        || (activeKeys.includes(bsCycleKey) ? bsCycleKey : null)
                        || (isEightSectorMode() ? getSSDFGroup(calculatedEnd) : getSSDGroup(row.timeMinutes));
                    out.push({
                        time: minutesToHHMM(row.timeMinutes),
                        timeMinutes: row.timeMinutes,
                        deliveryWindowEndMinutes: isEightSectorMode() ? calculatedEnd : null,
                        serviceType: row.serviceType,
                        cycle: (neighbor && neighbor.cycle) || row.cycle || ssdGroup || '',
                        blockLength: row.blockLength,
                        required: 0,
                        accepted: 0,
                        ssdGroup,
                        isDSP: !!(neighbor && neighbor.isDSP),
                        isBsOnly: true
                    });
                });
            });
            return out;
        };
        const getAdjustTimeDataList = () => (currentTimeDataList || []).concat(currentBsAdjustDataList || []);
        // td のオブジェクト参照 → 行キー（Cycle | 開始時刻 | Length | サービスタイプ | 出現番号）
        const buildTimeAdjKeyMap = (list = getAdjustTimeDataList()) => {
            const keyMap = new Map();
            const seen = {};
            (list || []).forEach(td => {
                const base = String(td.ssdGroup || '-') + '|' + String(td.timeMinutes) + '|' + lenKeyOf(td) +
                    '|' + String(td.serviceType === undefined || td.serviceType === null ? '' : td.serviceType);
                const occ = seen[base] || 0;
                seen[base] = occ + 1;
                keyMap.set(td, base + '|' + occ);
            });
            return keyMap;
        };
        // 右パネル『開始時刻別』の並び（開始時刻昇順 → 同時刻はLength降順 → サービスタイプ順）
        // 画面描画とCVP出力で並びがずれないよう、1箇所に置いて両方から使う
        const sortTimeDataForPanel = (list) => {
            const lengthValue = function (v) {
                const n = parseFloat(v);
                return isNaN(n) ? -Infinity : n;
            };
            return (list || []).slice().sort(function (a, b) {
                if (a.timeMinutes !== b.timeMinutes) return a.timeMinutes - b.timeMinutes;
                // 同じ開始時刻はLengthの長い順
                const la = lengthValue(a.blockLength);
                const lb = lengthValue(b.blockLength);
                if (la !== lb) return lb - la;
                return a.serviceType.localeCompare(b.serviceType);
            });
        };
        // SPR算出パネル用のSPR（Cycle × Length ごと / Block数に掛けてVolを算出）
        // 形式: { 'SSD_1': { '5': 60.9, '4.5': 51.8, ... }, ... }
        const getSprCalcLenSpr = () => {
            const storageKey = getModeStorageKey('dsp-spr-calc-len-spr', 'dsp-ssdf-spr-calc-len-spr');
            const initial = isEightSectorMode() && localStorage.getItem(storageKey) === null ? SSDF_LENGTH_SPR_DEFAULTS : {};
            const stored = getStorage(storageKey, initial);
            const out = {};
            getActivePrimaryCycleKeys().forEach(k => {
                out[k] = {};
                const row = stored && typeof stored[k] === 'object' && stored[k] ? stored[k] : {};
                Object.keys(row).forEach(l => {
                    const v = Number(row[l]);
                    if (Number.isFinite(v) && v > 0) out[k][l] = v;
                });
            });
            return out;
        };
        const saveSprCalcLenSpr = (v) => setStorage(getModeStorageKey('dsp-spr-calc-len-spr', 'dsp-ssdf-spr-calc-len-spr'), v);
        // 参照ファイルのCVP Volは6 Sector専用。8 Sectorは分離保存し、未設定を0とする。
        const getCvpVolDefaults = () => {
            const defaults = {};
            getActivePrimaryCycleKeys().forEach(k => { defaults[k] = 0; });
            return defaults;
        };
        const getCvpVol = () => {
            const defaults = getCvpVolDefaults();
            const stored = getStorage(getModeStorageKey('dsp-cvp-vol', 'dsp-ssdf-cvp-vol'), defaults);
            const out = {};
            getActivePrimaryCycleKeys().forEach(k => {
                const v = Number(stored && stored[k]);
                out[k] = Number.isFinite(v) && v > 0 ? v : 0;
            });
            return out;
        };
        const saveCvpVol = (v) => setStorage(getModeStorageKey('dsp-cvp-vol', 'dsp-ssdf-cvp-vol'), v);
        // ActSPRシートのSPR列（J列相当）の値
        const getActSprTotal = () => {
            const defaults = {};
            getActivePrimaryCycleKeys().forEach(k => { defaults[k] = 0; });
            const stored = getStorage(getModeStorageKey('dsp-act-spr-total', 'dsp-ssdf-act-spr-total'), defaults);
            const out = {};
            getActivePrimaryCycleKeys().forEach(k => {
                const v = Number(stored && stored[k]);
                out[k] = Number.isFinite(v) && v > 0 ? v : 0;
            });
            return out;
        };
        const saveActSprTotal = (v) => setStorage(getModeStorageKey('dsp-act-spr-total', 'dsp-ssdf-act-spr-total'), v);
        // 算出SPRを左パネルのSPR（倍率）へ反映するか
        const getSprCalcApply = () => getStorage('dsp-spr-calc-apply', false);
        const saveSprCalcApply = (v) => setStorage('dsp-spr-calc-apply', !!v);
        const sprSmallBtnStyle = (on) => 'padding:2px 6px;border-radius:3px;font-size:9px;font-weight:bold;cursor:pointer;white-space:nowrap;' +
            (on ? 'background:#00897B;border:1px solid #00695C;color:#fff;' : 'background:#fff;border:1px solid #ccc;color:#999;');
        const cvpApplyBtnText = (on) => 'Core All ' + (on ? 'ON' : 'OFF');
        const cvpApplyBtnStyle = (on) => sprSmallBtnStyle(on) +
            'width:100%;padding:1px 2px;box-sizing:border-box;line-height:1.2;';
        const cvpCycleBtnStyle = (on) => sprSmallBtnStyle(on) +
            'width:28px;padding:1px 2px;font-size:8px;box-sizing:border-box;line-height:1.2;';
        // ON にする直前のSPR（OFF で復元する）
        const getSprCalcMultBackup = () => getStorage(
            getModeStorageKey('dsp-spr-calc-mult-backup', 'dsp-ssdf-spr-calc-mult-backup'),
            isEightSectorMode() ? SSDF_DEFAULTS : SSD_DEFAULTS
        );
        const saveSprCalcMultBackup = (v) => setStorage(getModeStorageKey('dsp-spr-calc-mult-backup', 'dsp-ssdf-spr-calc-mult-backup'), v);

        // === SSD表示名 ===
        const getSSDLabels = () => {
            if (isEightSectorMode()) {
                const out = {};
                SSDF_LIST.forEach(k => { out[k] = k; });
                return out;
            }
            const stored = getStorage('dsp-ssd-labels', SSD_LABEL_DEFAULTS);
            const out = {};
            SSD_TIME_RANGE_ORDER.forEach(k => {
                const v = stored && typeof stored[k] === 'string' ? stored[k].trim() : '';
                out[k] = v || k;
            });
            return out;
        };
        const saveSSDLabels = (v) => setStorage('dsp-ssd-labels', v);

        let ssdLabelCache = null;
        const ssdLabel = (key) => {
            if (!ssdLabelCache) ssdLabelCache = getSSDLabels();
            return ssdLabelCache[key] || key;
        };
        const refreshSSDLabelCache = () => { ssdLabelCache = getSSDLabels(); };

        // 内部キー / 表示名 のどちらでも Cycle を解決
        const resolveSSDKey = (name) => {
            const n = String(name === undefined || name === null ? '' : name).trim().toLowerCase();
            if (!n) return null;
            const keys = getActivePrimaryCycleKeys();
            for (let i = 0; i < keys.length; i++) {
                const k = keys[i];
                if (k.toLowerCase() === n) return k;
                if (String(ssdLabel(k)).trim().toLowerCase() === n) return k;
            }
            return null;
        };

        const escapeHtml = (s) => String(s === undefined || s === null ? '' : s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

        // === SSD時間帯設定 ===
        const minutesToHHMM = (m) => {
            const v = Math.max(0, Math.min(1439, Math.round(Number(m) || 0)));
            return String(Math.floor(v / 60)).padStart(2, '0') + ':' + String(v % 60).padStart(2, '0');
        };

        const hhmmToMinutes = (s) => {
            const match = /^(\d{1,2}):(\d{2})$/.exec(String(s || '').trim());
            if (!match) return null;
            const h = +match[1];
            const mi = +match[2];
            if (h > 23 || mi > 59) return null;
            return h * 60 + mi;
        };

        const getSSDTimeRangeConfig = () => {
            const stored = getStorage('dsp-ssd-time-ranges', SSD_TIME_RANGE_DEFAULTS);
            const cfg = {};
            SSD_TIME_RANGE_ORDER.forEach(k => {
                const def = SSD_TIME_RANGE_DEFAULTS[k];
                const v = (stored && typeof stored[k] === 'object' && stored[k]) ? stored[k] : {};
                const min = Number.isFinite(Number(v.min)) ? Number(v.min) : def.min;
                const max = (v.max === null || v.max === undefined || v.max === '' || !Number.isFinite(Number(v.max)))
                    ? def.max
                    : Number(v.max);
                cfg[k] = { min, max };
            });
            return cfg;
        };

        const saveSSDTimeRangeConfig = (cfg) => setStorage('dsp-ssd-time-ranges', cfg);

        // Yard capacity（同一開始時刻の必須合計の上限。超過で右パネルをハイライト）
        const getYardCapacity = () => {
            const n = parseInt(getStorage('dsp-yard-capacity', String(YARD_CAPACITY_DEFAULT)), 10);
            if (isNaN(n)) return YARD_CAPACITY_DEFAULT;
            return Math.min(YARD_CAPACITY_MAX, Math.max(YARD_CAPACITY_MIN, n));
        };
        const saveYardCapacity = (v) => setStorage('dsp-yard-capacity', String(v));

        const applySSDTimeRanges = () => {
            const cfg = getSSDTimeRangeConfig();
            SSD_TIME_RANGES = SSD_TIME_RANGE_ORDER.map(k => ({
                key: k,
                min: cfg[k].min,
                max: cfg[k].max === null ? Infinity : cfg[k].max
            }));
        };

        applySSDTimeRanges();

        // === 日付 ===
        const getDateForFileName = () => {
            const span = document.querySelector('li.selected .dateText');
            const md = parseMonthDayFromText(span?.textContent || '');
            if (md) return String(md.month).padStart(2, '0') + String(md.day).padStart(2, '0');
            const d = new Date();
            return String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
        };

        const getDateTabs = () => Array.from(document.querySelectorAll('li[data-bind*="goToDate"]'));

        const getSelectedDateIndex = (tabs = getDateTabs()) => tabs.findIndex(li => li.classList.contains('selected'));

        const getSelectedDateText = () => document.querySelector('li.selected .dateText')?.textContent?.trim() || '';

        const formatSelectedDateLabel = () => {
            const li = document.querySelector('li.selected');
            if (!li) return '';
            const raw = li.querySelector('.dateText')?.textContent?.trim() || '';
            const match = JP_DATE_REGEX.exec(raw);
            if (!match) return raw;
            const day = match[1];
            const month = match[2];
            // 曜日は raw テキストの先頭にある（例: "木 4-6月" → "木"）
            const dowMatch = raw.match(/^([月火水木金土日])/);
            const dow = dowMatch ? '（' + dowMatch[1] + '）' : '';
            return month + '月' + day + '日' + dow;
        };

        // Date → 「9月15日（火）」
        const JP_DOW = ['日', '月', '火', '水', '木', '金', '土'];
        const formatDateLabelJP = (date) =>
            (date.getMonth() + 1) + '月' + date.getDate() + '日（' + JP_DOW[date.getDay()] + '）';

        const parseMonthDayFromText = (text) => {
            const value = String(text || '').trim();
            const jpMatch = JP_DATE_REGEX.exec(value);
            if (jpMatch) {
                return {
                    day: Number(jpMatch[1]),
                    month: Number(jpMatch[2])
                };
            }

            const enMatch = EN_DATE_REGEX.exec(value);
            if (!enMatch) return null;
            const month = EN_MONTHS[enMatch[2].toLowerCase()];
            if (!month) return null;
            return {
                day: Number(enMatch[1]),
                month
            };
        };

        const resolveBaseDateFromSelectedTab = (selectedText) => {
            const md = parseMonthDayFromText(selectedText);
            if (!md) return new Date();

            const today = new Date();
            const candidates = [
                new Date(today.getFullYear() - 1, md.month - 1, md.day),
                new Date(today.getFullYear(), md.month - 1, md.day),
                new Date(today.getFullYear() + 1, md.month - 1, md.day)
            ];

            candidates.sort((a, b) => Math.abs(a - today) - Math.abs(b - today));
            return candidates[0];
        };

        const formatYMD = (date) => {
            const y = date.getFullYear();
            const m = String(date.getMonth() + 1).padStart(2, '0');
            const d = String(date.getDate()).padStart(2, '0');
            return `${y}/${m}/${d}`;
        };

        const formatFileYMD = (date) => {
            const y = date.getFullYear();
            const m = String(date.getMonth() + 1).padStart(2, '0');
            const d = String(date.getDate()).padStart(2, '0');
            return `${y}${m}${d}`;
        };

        const formatExportServiceType = (name) => canonicalizeServiceTypeName((name || '-').replace(/_/g, ' '));

        const getTimeParts = (timeMinutes) => ({
            start: Math.floor(timeMinutes / 60),
            minute: String(timeMinutes % 60).padStart(2, '0')
        });

        const isSameMonthDay = (date, text) => {
            const md = parseMonthDayFromText(text);
            if (!md) return false;
            return date.getMonth() + 1 === md.month && date.getDate() === md.day;
        };

        const findDateTabByDate = (date) => {
            const tabs = getDateTabs();
            return tabs.find(tab => {
                const text = tab.querySelector('.dateText')?.textContent?.trim() || '';
                return isSameMonthDay(date, text);
            }) || null;
        };

        const waitFor = async (predicate, timeout = 5000, interval = 100) => {
            const start = Date.now();
            while (Date.now() - start < timeout) {
                try {
                    if (predicate()) return true;
                } catch (e) { }
                await sleep(interval);
            }
            return false;
        };

        // === テーブル検索 ===
        const findTargetTable = () => {
            if (cachedTable && document.contains(cachedTable)) return cachedTable;

            const tables = document.getElementsByTagName('table');
            for (let i = 0; i < tables.length; i++) {
                const ths = tables[i].getElementsByTagName('th');
                for (let j = 0; j < ths.length; j++) {
                    const thText = ths[j].textContent.trim();
                    const thTitle = ths[j].title || '';
                    const normalizedText = thText.toLowerCase();
                    const normalizedTitle = thTitle.toLowerCase();
                    if (
                        thText.includes('受諾済み') ||
                        thTitle.includes('承諾され') ||
                        normalizedText === 'accepted' ||
                        normalizedTitle.includes('accepted')
                    ) {
                        cachedTable = tables[i];
                        return cachedTable;
                    }
                }
            }
            return null;
        };

        const getTableDataSignature = () => {
            const table = findTargetTable();
            if (!table) return '';
            const tbody = table.querySelector('tbody');
            if (!tbody) return '';
            return `${tbody.rows.length}__${tbody.textContent.slice(0, 1000)}`;
        };

        const forceClick = (el) => {
            if (!el) return;
            el.scrollIntoView?.({ block: 'nearest', inline: 'center' });
            try { el.click(); } catch (e) { }
            try {
                el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
                el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
                el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
            } catch (e) { }
        };

        const clickDateTabAndWait = async (targetInput, retry = 0) => {
            const target = typeof targetInput === 'number'
                ? getDateTabs()[targetInput]
                : targetInput;
            if (!target) throw new Error('指定日付タブが見つかりません');

            const targetText = target.querySelector('.dateText')?.textContent?.trim() || '';
            const beforeTableSig = getTableDataSignature();

            forceClick(target.querySelector('.dateText') || target);

            const selectedChanged = await waitFor(() => getSelectedDateText() === targetText, 8000, 100);
            if (!selectedChanged) {
                if (retry < 2) return clickDateTabAndWait(targetInput, retry + 1);
                throw new Error('日付切替タイムアウト: ' + targetText);
            }

            // テーブル更新待ち
            await waitFor(() => getTableDataSignature() !== beforeTableSig, 5000, 120);
            await sleep(900);

            // 念のため2回再計算
            calculateAndDisplay();
            await sleep(250);
            calculateAndDisplay();
            await sleep(250);

            return targetText;
        };

        const clickDateTabByDateAndWait = async (date, retry = 0) => {
            const target = findDateTabByDate(date);
            if (!target) throw new Error('指定日付タブが見つかりません: ' + formatYMD(date));

            try {
                return await clickDateTabAndWait(target);
            } catch (err) {
                if (retry < 2) return clickDateTabByDateAndWait(date, retry + 1);
                throw err;
            }
        };

        // === 「元の日付に戻り中」オーバーレイ ===
        let restoreOverlayTimer = null;

        const hideRestoreOverlay = () => {
            if (restoreOverlayTimer) {
                clearInterval(restoreOverlayTimer);
                restoreOverlayTimer = null;
            }
            document.getElementById('dsp-restore-overlay')?.remove();
        };

        const showRestoreOverlay = (label) => {
            hideRestoreOverlay();

            const box = document.createElement('div');
            box.id = 'dsp-restore-overlay';
            // ダウンロード完了通知（緑・画面中央）と重ならないよう中央より下に配置
            box.style.cssText = 'position:fixed;top:calc(50% + 115px);left:50%;transform:translate(-50%,-50%);'
                + 'padding:18px 30px;background:#1E88E5;color:#fff;border-radius:8px;'
                + 'box-shadow:0 4px 20px rgba(0,0,0,0.35);z-index:2147483646;text-align:center;'
                + 'font-family:Arial,sans-serif;pointer-events:none;';
            box.innerHTML =
                '<div style="font-size:11px;opacity:0.85;">元の日付</div>' +
                '<div style="font-size:20px;font-weight:bold;white-space:nowrap;margin:6px 0;">' +
                escapeHtml(label) +
                '</div>' +
                '<div style="font-size:13px;white-space:nowrap;">に戻っています<span id="dsp-restore-dots">...</span></div>';
            document.body.appendChild(box);

            // 「…」を回して処理中であることを示す
            let step = 0;
            restoreOverlayTimer = setInterval(() => {
                const dots = document.getElementById('dsp-restore-dots');
                if (!dots) return;
                step = (step + 1) % 4;
                dots.textContent = '.'.repeat(step);
            }, 400);
        };

        // 複数日を巡回した後に元の日付タブへ戻す
        // 日付を進めるとタブリストが先送りされ、元の日付のタブがDOMから消えることがあるため
        // 段階的にフォールバックする
        const restoreDateTab = async (baseDate, originalTabEl) => {
            // 既に元の日付なら何もしない
            if (isSameMonthDay(baseDate, getSelectedDateText())) return true;

            showRestoreOverlay(formatDateLabelJP(baseDate));
            try {
                return await runRestoreDateTab(baseDate, originalTabEl);
            } finally {
                hideRestoreOverlay();
            }
        };

        const runRestoreDateTab = async (baseDate, originalTabEl) => {
            // 1) 開始時に保持したタブ要素がDOMに残っていれば直接クリック
            if (originalTabEl && document.contains(originalTabEl)) {
                try {
                    await clickDateTabAndWait(originalTabEl);
                    if (isSameMonthDay(baseDate, getSelectedDateText())) return true;
                } catch (e) {
                    console.warn('[DSP Counter] 保持タブでの復帰に失敗', e);
                }
            }

            // 2) 日付から再検索してクリック
            try {
                await clickDateTabByDateAndWait(baseDate);
                if (isSameMonthDay(baseDate, getSelectedDateText())) return true;
            } catch (e) {
                console.warn('[DSP Counter] 日付検索での復帰に失敗', e);
            }

            // 3) タブが表示範囲外の場合、リスト先頭（最も古い日付）へ移動して
            //    リストを巻き戻しながら元の日付タブの再出現を待つ
            for (let attempt = 0; attempt < 10; attempt++) {
                if (isSameMonthDay(baseDate, getSelectedDateText())) return true;

                const direct = findDateTabByDate(baseDate);
                if (direct) {
                    try {
                        await clickDateTabAndWait(direct);
                        if (isSameMonthDay(baseDate, getSelectedDateText())) return true;
                    } catch (e) {
                        console.warn('[DSP Counter] 再出現タブでの復帰に失敗', e);
                    }
                }

                const tabs = getDateTabs();
                const first = tabs[0];
                // 先頭が既に選択済み = これ以上巻き戻せない
                if (!first || first.classList.contains('selected')) break;

                try {
                    await clickDateTabAndWait(first);
                } catch (e) {
                    console.warn('[DSP Counter] タブリストの巻き戻しに失敗', e);
                    break;
                }
            }

            return isSameMonthDay(baseDate, getSelectedDateText());
        };

        // === 行データ抽出 ===
        const extractRowData = (row) => {
            let timeText = null, requiredValue = 0, acceptedValue = 0, cycleText = '', blockLength = '';
            const cells = row.cells;
            const numericCandidates = [];

            for (let i = 0; i < cells.length; i++) {
                const cell = cells[i];
                const db = cell.dataset.bind || cell.getAttribute('data-bind') || '';
                const text = cell.textContent.trim();

                if (!timeText && TIME_REGEX.test(text)) timeText = text;
                if (!requiredValue && REQUIRED_REGEX.test(db) && !db.includes('total') && DIGIT_REGEX.test(text)) requiredValue = +text;
                if (!acceptedValue && SCHEDULED_REGEX.test(db) && DIGIT_REGEX.test(text)) acceptedValue = +text;
                if (!cycleText) {
                    const cycleMatch = CYCLE_TEXT_REGEX.exec(text);
                    if (cycleMatch) cycleText = cycleMatch[1].replace(/\s+/g, '_').toUpperCase();
                }
                if (!blockLength) {
                    const durationMatch = DURATION_REGEX.exec(text);
                    if (durationMatch) blockLength = durationMatch[1];
                }
                if (DECIMAL_REGEX.test(text) && !REQUIRED_REGEX.test(db) && !SCHEDULED_REGEX.test(db)) {
                    numericCandidates.push(text);
                }
            }

            if (!requiredValue || !acceptedValue) {
                const els = row.querySelectorAll('[data-bind]');
                for (let i = 0; i < els.length; i++) {
                    const db = els[i].getAttribute('data-bind') || '';
                    const text = els[i].textContent.trim();
                    if (!requiredValue && REQUIRED_REGEX.test(db) && !db.includes('total') && DIGIT_REGEX.test(text)) requiredValue = +text;
                    if (!acceptedValue && SCHEDULED_REGEX.test(db) && DIGIT_REGEX.test(text)) acceptedValue = +text;
                }
            }

            if (!timeText) {
                for (let i = 0; i < cells.length; i++) {
                    const text = cells[i].textContent.trim();
                    if (TIME_STRICT_REGEX.test(text)) {
                        timeText = text;
                        break;
                    }
                }
            }

            if (!blockLength && numericCandidates.length > 0) {
                const filteredCandidates = numericCandidates.filter(text => text !== String(requiredValue) && text !== String(acceptedValue));
                blockLength = filteredCandidates.find(text => text.includes('.')) || filteredCandidates[0] || '';
            }

            return { timeText, requiredValue, acceptedValue, cycleText, blockLength };
        };

        // =====================================================
        // === テーブルからデータ読み取り → 全UI再構築
        // =====================================================
        // パネル内の入力中は再描画しない（入力値・フォーカスが失われるのを防ぐ）
        const isEditingPanel = () => {
            const ae = document.activeElement;
            if (!ae || !ae.closest) return false;
            const tag = ae.tagName;
            if (tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA') return false;
            return !!ae.closest('#dsp-main-box');
        };

        const calculateAndDisplay = () => {
            if (isCalculating) return;

            // ファイル選択ダイアログ中・入力中は後回し（最大20回まで）
            if ((sprFileDialogOpen || isEditingPanel()) && deferredRenderCount < 20) {
                deferredRenderCount++;
                debouncedCalculate(1000);
                return;
            }
            deferredRenderCount = 0;

            isCalculating = true;

            try {
                const targetTable = findTargetTable();
                if (!targetTable) {
                    showError('対象テーブルが見つかりません');
                    return;
                }

                const tbody = targetTable.tBodies[0];
                if (!tbody) return;

                const rows = tbody.rows;
                const rowCount = rows.length;
                const timeDataList = [];
                const blockDataList = [];
                const ssdData = {};
                getActiveCycleKeys().forEach(k => ssdData[k] = { required: 0, accepted: 0 });

                let totalAccepted = 0;
                let totalRequired = 0;
                let proDPAccepted = 0;
                let proDPRequired = 0;

                const getDspTextBindingName = (dataBind) => {
                    const source = String(dataBind || '');
                    let start = 0;
                    let braceDepth = 0;
                    let bracketDepth = 0;
                    let parenDepth = 0;
                    let quote = '';
                    let escaped = false;
                    const parsePart = part => {
                        const match = /^\s*text\s*:\s*([A-Za-z_$][\w$]*)\s*(?:\(\s*\))?\s*$/i.exec(part);
                        return match ? match[1].toLowerCase() : '';
                    };
                    for (let i = 0; i <= source.length; i++) {
                        const char = source[i];
                        if (quote) {
                            if (escaped) escaped = false;
                            else if (char === '\\') escaped = true;
                            else if (char === quote) quote = '';
                            continue;
                        }
                        if (char === '"' || char === "'") { quote = char; continue; }
                        if (char === '{') braceDepth++;
                        else if (char === '}') braceDepth = Math.max(0, braceDepth - 1);
                        else if (char === '[') bracketDepth++;
                        else if (char === ']') bracketDepth = Math.max(0, bracketDepth - 1);
                        else if (char === '(') parenDepth++;
                        else if (char === ')') parenDepth = Math.max(0, parenDepth - 1);
                        if ((char === ',' || i === source.length) && braceDepth === 0 && bracketDepth === 0 && parenDepth === 0) {
                            const name = parsePart(source.slice(start, i));
                            if (name) return name;
                            start = i + 1;
                        }
                    }
                    return '';
                };

                const readDspCellBoundNumber = (row, cellIndex, bindingNames) => {
                    const cell = row && row.cells ? row.cells[cellIndex] : null;
                    if (!cell) return { found: false, hasValue: false, value: 0 };
                    const elements = [cell];
                    const descendants = cell.querySelectorAll('[data-bind]');
                    for (let i = 0; i < descendants.length; i++) elements.push(descendants[i]);
                    let found = false;
                    for (let i = 0; i < elements.length; i++) {
                        const bindingName = getDspTextBindingName(elements[i].getAttribute('data-bind'));
                        if (!bindingNames.includes(bindingName)) continue;
                        found = true;
                        const text = elements[i].textContent.trim();
                        const valueMatch = /^\s*([\d,]+)/.exec(text);
                        if (valueMatch) return { found: true, hasValue: true, value: Number(valueMatch[1].replace(/,/g, '')) || 0 };
                    }
                    return { found, hasValue: false, value: 0 };
                };

                const extractDspQuantities = (row) => ({
                    required: readDspCellBoundNumber(row, 5, ['required', 'totalrequired']),
                    pending: readDspCellBoundNumber(row, 6, ['pending', 'printpending']),
                    accepted: readDspCellBoundNumber(row, 7, ['confirmed', 'printconfirmed'])
                });

                const extractDspProviderData = (row) => {
                    if (!row || row.querySelector('.flexWaveGroup')) return null;
                    const timeCell = row.cells && row.cells[4];
                    if (!timeCell) return null;
                    const elements = [timeCell];
                    const descendants = timeCell.querySelectorAll('[data-bind]');
                    for (let i = 0; i < descendants.length; i++) elements.push(descendants[i]);
                    for (let i = 0; i < elements.length; i++) {
                        const db = elements[i].getAttribute('data-bind') || '';
                        if (!/\bproviderStartTime\s*\(\s*\)/i.test(db)) continue;
                        const timeMatch = TIME_REGEX.exec(elements[i].textContent.trim());
                        if (!timeMatch) return null;
                        const timeText = timeMatch[0];
                        return {
                            providerName: row.cells[3] ? row.cells[3].textContent.trim() : '',
                            timeText,
                            timeMinutes: parseTime(timeText)
                        };
                    }
                    return null;
                };

                const serviceTypeIndices = [];
                for (let i = 0; i < rowCount; i++) {
                    const className = rows[i].className || '';
                    if (!className.includes('serviceTypeRow')) continue;
                    const span = rows[i].querySelector('span.expandable');
                    if (!span) continue;
                    const name = span.textContent.trim();
                    if (!name) continue;
                    serviceTypeIndices.push({
                        index: i,
                        name,
                        isFlex: false,
                        isDSP: false,
                        isProDP: name.includes('ProDP')
                    });
                }
                serviceTypeIndices.forEach((serviceType, serviceIndex) => {
                    const endIndex = serviceIndex + 1 < serviceTypeIndices.length
                        ? serviceTypeIndices[serviceIndex + 1].index
                        : rowCount;
                    for (let i = serviceType.index + 1; i < endIndex; i++) {
                        const className = rows[i].className || '';
                        if (className.includes('dspRow') && rows[i].querySelector('.dspWaveGroup')) {
                            serviceType.isDSP = true;
                            break;
                        }
                    }
                    serviceType.isFlex = !serviceType.isDSP && isServiceTypeName(serviceType.name);
                });

                // 期間（Length）は timeWindowRow に表示されるため、行位置を先に収集して継承する
                const durationIndices = [];
                for (let i = 0; i < rowCount; i++) {
                    const className = rows[i].className || '';
                    if (!className.includes('timeWindowRow')) continue;
                    const span = rows[i].querySelector('span.expandable');
                    if (!span) continue;
                    const hours = parseDurationToHours(span.textContent);
                    if (hours !== '') durationIndices.push({ index: i, hours });
                }

                const dspDemands = [];
                let currentServiceType = null;
                let serviceTypeIdx = 0;
                let currentDuration = '';
                let durationIdx = 0;
                let currentDspDemand = null;

                for (let i = 0; i < rowCount; i++) {
                    while (serviceTypeIdx < serviceTypeIndices.length && serviceTypeIndices[serviceTypeIdx].index <= i) {
                        currentServiceType = serviceTypeIndices[serviceTypeIdx++];
                        currentDuration = '';
                        currentDspDemand = null;
                    }
                    while (durationIdx < durationIndices.length && durationIndices[durationIdx].index <= i) {
                        currentDuration = durationIndices[durationIdx++].hours;
                        currentDspDemand = null;
                    }

                    const row = rows[i];
                    const rowClassName = row.className || '';

                    if (currentServiceType?.isDSP) {
                        const waveGroupEl = row.querySelector('.dspWaveGroup');
                        if (waveGroupEl) {
                            currentDspDemand = null;
                            continue;
                        }

                        if (rowClassName.includes('providerRow')) {
                            if (!currentDspDemand || row.querySelector('.flexWaveGroup')) continue;
                            const providerData = extractDspProviderData(row);
                            if (!providerData) continue;
                            const quantities = extractDspQuantities(row);
                            currentDspDemand.providers.push({
                                providerName: providerData.providerName,
                                timeText: providerData.timeText,
                                timeMinutes: providerData.timeMinutes,
                                deliveryWindowEndMinutes: isEightSectorMode() ? getDeliveryWindowEndMinutes(row) : null,
                                required: quantities.required,
                                pending: quantities.pending.value,
                                accepted: quantities.accepted.value
                            });
                            continue;
                        }

                        if (rowClassName.includes('dspRow')) {
                            currentDspDemand = null;
                            const quantities = extractDspQuantities(row);
                            if (!quantities.required.found) continue;
                            currentDspDemand = {
                                serviceType: currentServiceType,
                                blockLength: currentDuration,
                                required: quantities.required.value,
                                accepted: quantities.accepted.value,
                                acceptedFound: quantities.accepted.hasValue,
                                providers: []
                            };
                            dspDemands.push(currentDspDemand);
                        }
                        continue;
                    }

                    if (currentServiceType && !currentServiceType.isFlex && !currentServiceType.isProDP) continue;

                    // 6 Sectorは開始時刻、8 Sectorは行のKnockoutモデル上のdeliveryWindowEndで分類する。
                    const { timeText, requiredValue, acceptedValue, cycleText, blockLength } = extractRowData(row);
                    if (!timeText) continue;

                    if (currentServiceType?.isProDP) {
                        proDPAccepted += acceptedValue;
                        proDPRequired += requiredValue;
                        continue;
                    }

                    const serviceTypeName = currentServiceType?.name || '-';
                    const timeMinutes = parseTime(timeText);
                    const effectiveBlockLength = currentDuration !== '' ? currentDuration : blockLength;
                    let deliveryWindowEndMinutes = isEightSectorMode() ? getDeliveryWindowEndMinutes(row) : null;
                    if (isEightSectorMode() && deliveryWindowEndMinutes === null) {
                        deliveryWindowEndMinutes = calculateDeliveryWindowEndMinutes(timeMinutes, effectiveBlockLength);
                    }
                    const ssdGroup = isEightSectorMode() ? getSSDFGroup(deliveryWindowEndMinutes) : getSSDGroup(timeMinutes);

                    const rowData = {
                        time: timeText,
                        timeMinutes,
                        deliveryWindowEndMinutes,
                        serviceType: serviceTypeName,
                        cycle: isEightSectorMode() ? (ssdGroup || '') : (cycleText || ssdGroup || ''),
                        blockLength: effectiveBlockLength,
                        required: requiredValue,
                        accepted: acceptedValue,
                        ssdGroup
                    };
                    timeDataList.push(rowData);
                    blockDataList.push(rowData);

                    if (ssdGroup) {
                        ssdData[ssdGroup].required += requiredValue;
                        ssdData[ssdGroup].accepted += acceptedValue;
                    }

                    totalAccepted += acceptedValue;
                    totalRequired += requiredValue;
                }

                // DSPは需要上限でcapしたprovider明細をCycle・Block・開始時刻別の共通正本とする。
                // 親Wave、子需要、未割当残数はCycleやBlockへ追加しない。
                dspDemands.forEach(demand => {
                    const providerAccepted = demand.providers.reduce((sum, provider) => sum + Math.max(0, provider.accepted), 0);
                    const demandAccepted = demand.acceptedFound ? Math.max(0, demand.accepted) : providerAccepted;

                    if (demand.serviceType.isProDP) {
                        proDPRequired += demand.required;
                        proDPAccepted += demandAccepted;
                        return;
                    }

                    totalRequired += demand.required;
                    totalAccepted += demandAccepted;

                    let remainingRequired = Math.max(0, demand.required);
                    let remainingAccepted = demandAccepted;
                    demand.providers.forEach(provider => {
                        const providerRequiredBase = provider.required.hasValue
                            ? provider.required.value
                            : provider.pending + provider.accepted;
                        const providerRequired = Math.min(remainingRequired, Math.max(0, providerRequiredBase));
                        const providerAcceptedValue = Math.min(remainingAccepted, Math.max(0, provider.accepted));
                        const directDeliveryWindowEndMinutes = provider.deliveryWindowEndMinutes;
                        const deliveryWindowEndMinutes = isEightSectorMode()
                            ? (directDeliveryWindowEndMinutes !== null
                                ? directDeliveryWindowEndMinutes
                                : calculateDeliveryWindowEndMinutes(provider.timeMinutes, demand.blockLength))
                            : null;
                        const ssdGroup = isEightSectorMode()
                            ? getSSDFGroup(deliveryWindowEndMinutes)
                            : getSSDGroup(provider.timeMinutes);
                        const rowData = {
                            time: provider.timeText,
                            timeMinutes: provider.timeMinutes,
                            deliveryWindowEndMinutes,
                            providerDeliveryWindowEndMinutes: directDeliveryWindowEndMinutes,
                            providerName: provider.providerName,
                            serviceType: demand.serviceType.name,
                            cycle: ssdGroup || '',
                            blockLength: demand.blockLength,
                            required: providerRequired,
                            accepted: providerAcceptedValue,
                            ssdGroup,
                            isDSP: true
                        };
                        timeDataList.push(rowData);
                        blockDataList.push(rowData);

                        if (ssdGroup) {
                            ssdData[ssdGroup].required += providerRequired;
                            ssdData[ssdGroup].accepted += providerAcceptedValue;
                        }

                        remainingRequired -= providerRequired;
                        remainingAccepted -= providerAcceptedValue;
                    });
                });

                currentSSDData = ssdData;
                currentTimeDataList = timeDataList;
                currentBlockDataList = blockDataList;
                currentBsAdjustDataList = buildBsAdjustRows(timeDataList);
                currentTotals = { accepted: totalAccepted, required: totalRequired, proDPAccepted, proDPRequired };

                const now = new Date();
                lastCalculatedTime = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0') + ':' + String(now.getSeconds()).padStart(2, '0');

                // 内容が前回と同じなら再描画しない（クリックやフォーカスが失われるのを防ぐ）
                const signature = JSON.stringify({
                    m: getCycleMode(),
                    d: getSelectedDateText(),
                    s: ssdData,
                    t: timeDataList.map(td => [td.timeMinutes, td.deliveryWindowEndMinutes, td.providerDeliveryWindowEndMinutes, td.ssdGroup, td.cycle, td.serviceType, td.providerName, td.blockLength, td.required, td.accepted, td.isDSP]),
                    bs: currentBsAdjustDataList.map(td => [td.timeMinutes, td.ssdGroup, td.cycle, td.serviceType, td.blockLength]),
                    b: blockDataList.map(td => [td.ssdGroup, td.serviceType, td.blockLength, td.required, td.accepted, td.isDSP]),
                    o: currentTotals
                });

                if (signature === lastRenderSignature && document.getElementById('dsp-main-box')) {
                    const timeEl = document.getElementById('dsp-last-calc-time');
                    if (timeEl) timeEl.textContent = lastCalculatedTime;
                    return;
                }

                lastRenderSignature = signature;
                renderUI();
            } finally {
                isCalculating = false;
            }
        };

        // =====================================================
        // === 設定変更時：Cycleセルだけ in-place 更新
        // =====================================================
        const refreshCycleValues = () => {
            if (!currentSSDData) return;
            if (!document.getElementById('dsp-main-box')) {
                renderUI();
                return;
            }

            const multipliers = getSSDMultipliers();
            const adjustments = getSSDAdjustments();
            const softAdjustments = getSSDSoftAdjustments();
            const overrides = getEffectiveC1C3Overrides();
            const pct = getSoftPct();
            const hardPct = getHardPct();
            const subtract = true;

            let totalReq = 0, totalAcc = 0, totalSoft = 0, totalHard = 0;

            for (let ci = 0; ci < getActiveCycleKeys().length; ci++) {
                const sk = getActiveCycleKeys()[ci];
                const d = currentSSDData[sk];
                const m = getCycleMultiplier(sk, multipliers);
                const adj = adjustments[sk] || 0;
                const softAdj = softAdjustments[sk] || 0;
                const baseAcc = getBaseAccepted(sk, d, overrides);
                const soft = calculateCycleSoft(sk, baseAcc, adj, m, pct, overrides, subtract, softAdj, currentSSDData, multipliers);
                const hard = Math.round(soft * (1 + hardPct / 100));

                const accEl = document.getElementById('cell-acc-' + sk);
                const softEl = document.getElementById('cell-soft-' + sk);
                const hardEl = document.getElementById('cell-hard-' + sk);

                if (accEl) accEl.innerHTML = (sk === 'SSD_C1' || sk === 'SSD_C3') ? '-' : d.accepted + formatAdjustment(adj);
                if (softEl) softEl.textContent = soft;
                if (hardEl) hardEl.textContent = hard;

                totalReq += d.required;
                totalAcc += d.accepted;
                totalSoft += soft;
                totalHard += hard;
            }

            const totalReqEl = document.getElementById('total-req');
            const totalAccEl = document.getElementById('total-acc');
            const totalSoftEl = document.getElementById('total-soft');
            const totalHardEl = document.getElementById('total-hard');

            if (totalReqEl) totalReqEl.textContent = totalReq;
            if (totalAccEl) totalAccEl.textContent = totalAcc;
            if (totalSoftEl) totalSoftEl.textContent = totalSoft;
            if (totalHardEl) totalHardEl.textContent = totalHard;

            const softTotals = calcSoftTotals();
            const softReqEl = document.getElementById('summary-soft-req');
            const softAccEl = document.getElementById('summary-soft-acc');

            if (softReqEl) softReqEl.textContent = softTotals.fromRequired;
            if (softAccEl) softAccEl.textContent = softTotals.fromAccepted;

            const softGapEl = document.getElementById('summary-soft-gap');
            if (softGapEl) {
                const softGap = softTotals.fromAccepted - softTotals.fromRequired;
                softGapEl.textContent = (softGap >= 0 ? '+' : '') + softGap;
                softGapEl.style.color = softGap >= 0 ? '#4CAF50' : '#f44336';
            }

            const pctEl = document.getElementById('pct-label');
            if (pctEl) {
                pctEl.textContent = pct === 0 ? '' : ' ' + (pct > 0 ? '+' : '') + pct + '%';
                pctEl.style.color = pct > 0 ? '#2196F3' : '#f44336';
            }

            const input1B = document.getElementById('c1c3-SSD_C1');
            const input3B = document.getElementById('c1c3-SSD_C3');
            if (input1B) {
                const max1B = getFixedInputMax('SSD_1_B', currentSSDData, multipliers);
                input1B.max = String(max1B);
            }
            if (input3B) {
                const max3B = getFixedInputMax('SSD_3_B', currentSSDData, multipliers);
                input3B.max = String(max3B);
            }
        };

        // === SPR/CVP参照用のファイル入力（パネル再描画で消えないよう body 直下に1つだけ保持）===
        const getSprFileInput = () => {
            let input = document.getElementById('dsp-spr-file-input');
            if (input) return input;

            input = document.createElement('input');
            input.type = 'file';
            input.id = 'dsp-spr-file-input';
            input.accept = '.xlsx,.xls';
            input.style.display = 'none';

            input.addEventListener('change', function () {
                const file = this.files && this.files[0];
                this.value = '';
                sprFileDialogOpen = false;
                if (!file) return;
                const reader = new FileReader();
                reader.onload = function (ev) {
                    if (typeof sprFileProcessor === 'function') sprFileProcessor(ev.target.result, true);
                };
                reader.readAsArrayBuffer(file);
            });
            // ダイアログをキャンセルした場合
            input.addEventListener('cancel', function () { sprFileDialogOpen = false; });

            document.body.appendChild(input);
            return input;
        };

        // === debounce ===
        const debouncedCalculate = (delay = 200) => {
            clearTimeout(debounceTimer);
            debounceTimer = setTimeout(calculateAndDisplay, delay);
        };

        // === Observer ===
        const startObserver = () => {
            observer?.disconnect();
            observer = new MutationObserver((mutations) => {
                if (isFutureRequiredDownloading) return;

                for (let i = 0; i < mutations.length; i++) {
                    const m = mutations[i];
                    const target = m.target;

                    if (m.type === 'childList') {
                        if (target.tagName === 'TBODY' || target.tagName === 'TABLE' || target.closest?.('table')) {
                            debouncedCalculate(300);
                            return;
                        }
                    }

                    if (m.type === 'attributes' && m.attributeName === 'class' && target.tagName === 'LI') {
                        debouncedCalculate(400);
                        return;
                    }
                }
            });

            observer.observe(document.body, {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['class']
            });
        };

        // === Excel ===
        const downloadExcel = async () => {
            if (!currentSSDData) {
                alert('データがありません');
                return;
            }
            if (typeof ExcelJS === 'undefined') {
                alert('Cap Set File作成ライブラリを読み込めませんでした。ページを再読み込みしてください。');
                return;
            }

            const multipliers = getSSDMultipliers();
            const adjustments = getSSDAdjustments();
            const softAdjustments = getSSDSoftAdjustments();
            const overrides = getEffectiveC1C3Overrides();
            const pct = getSoftPct();
            const hardPct = getHardPct();
            const subtract = true;

            try {
                const workbook = new ExcelJS.Workbook();
                workbook.creator = 'SchedulingUI';
                workbook.subject = CAP_SET_TEMPLATE_URL;

                const worksheet = workbook.addWorksheet('Sheet1');
                worksheet.addRow(['Station', 'Cycle', 'Soft Caps', 'Hard Caps', 'reason']);
                const templateFont = { name: '游ゴシック', size: 11, color: { argb: 'FF000000' } };
                const stationCode = getStationCodeFromSelectorTitle();

                // SSD_C1 / SSD_C3 は出力しない
                for (const ssd of getActivePrimaryCycleKeys()) {
                    const d = currentSSDData[ssd];
                    const m = getCycleMultiplier(ssd, multipliers);
                    const adj = adjustments[ssd] || 0;
                    const softAdj = softAdjustments[ssd] || 0;
                    const baseAcc = getBaseAccepted(ssd, d, overrides);
                    const soft = calculateCycleSoft(ssd, baseAcc, adj, m, pct, overrides, subtract, softAdj, currentSSDData, multipliers);

                    const row = worksheet.addRow([
                        stationCode,
                        ssdLabel(ssd),
                        soft,
                        Math.round(soft * (1 + hardPct / 100)),
                        ''
                    ]);
                    for (let column = 1; column <= 5; column++) {
                        row.getCell(column).font = { ...templateFont };
                    }
                }

                // ヘッダーはテンプレートと同じ黄色背景・黒太字
                for (let column = 1; column <= 5; column++) {
                    const cell = worksheet.getCell(1, column);
                    cell.font = { ...templateFont, bold: true };
                    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFF00' } };
                }

                // テンプレートの入力上の注意事項をF列へ保持
                CAP_SET_NOTES.forEach((note, index) => {
                    const cell = worksheet.getCell(index + 1, 6);
                    cell.value = note;
                    cell.font = {
                        ...templateFont,
                        bold: true,
                        color: { argb: index >= 4 ? 'FFFF0000' : 'FF000000' }
                    };
                });

                // プルダウン候補はテンプレートと同じ非表示Sheet2へ保持
                const listSheet = workbook.addWorksheet('Sheet2');
                CAP_SET_CYCLE_OPTIONS.forEach((value, index) => {
                    const cell = listSheet.getCell(index + 1, 1);
                    cell.value = value;
                    cell.font = { ...templateFont };
                });
                CAP_SET_REASON_OPTIONS.forEach((value, index) => {
                    const cell = listSheet.getCell(index + 1, 2);
                    cell.value = value;
                    cell.font = { ...templateFont };
                });
                listSheet.state = 'hidden';

                const allCycleFormula = `Sheet2!$A$1:$A$${CAP_SET_CYCLE_OPTIONS.length}`;
                const tierCycleFormula = 'Sheet2!$A$1:$A$12';
                const reasonFormula = `Sheet2!$B$1:$B$${CAP_SET_REASON_OPTIONS.length}`;
                for (let rowNumber = 2; rowNumber <= 101; rowNumber++) {
                    const cycleFormula = rowNumber <= 30
                        ? allCycleFormula
                        : rowNumber <= 99
                            ? tierCycleFormula
                            : '"SSD_1"';
                    worksheet.getCell(rowNumber, 2).dataValidation = {
                        type: 'list',
                        allowBlank: true,
                        formulae: [cycleFormula],
                        showInputMessage: true,
                        showErrorMessage: true
                    };
                    worksheet.getCell(rowNumber, 5).dataValidation = {
                        type: 'list',
                        allowBlank: true,
                        formulae: [reasonFormula],
                        showInputMessage: true,
                        showErrorMessage: false
                    };
                }

                worksheet.columns = [
                    { width: 8.43 },
                    { width: 8.43 },
                    { width: 9.75 },
                    { width: 10.83203125 },
                    { width: 42 },
                    { width: 8.43 }
                ];
                worksheet.getColumn(3).numFmt = '0';
                worksheet.getColumn(4).numFmt = '0';

                const buffer = await workbook.xlsx.writeBuffer();
                const blob = new Blob(
                    [buffer],
                    { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }
                );
                const fileName = 'SSD_caps_' + getDateForFileName() + '.xlsx';
                const url = URL.createObjectURL(blob);
                const link = document.createElement('a');
                link.href = url;
                link.download = fileName;
                link.style.display = 'none';
                document.body.appendChild(link);
                link.click();
                link.remove();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
                showDownloadNotification(fileName);
            } catch (error) {
                console.error('[DSP Counter] Cap Set File作成エラー', error);
                alert('Cap Set Fileの作成に失敗しました: ' + error.message);
            }
        };

        // isRunning: 取得中かどうか / source: 取得を開始したボタン ('week' | 'fill')
        // 「取得中」のラベルは起動元のボタンにのみ表示し、他は無効化のみ
        const setFutureDownloadButtonState = (isRunning, source = futureDownloadSource) => {
            const apply = (btn, label, runningLabel) => {
                if (!btn) return;
                btn.disabled = isRunning;
                btn.textContent = isRunning && runningLabel ? runningLabel : label;
                btn.style.opacity = isRunning ? '0.7' : '1';
                btn.style.cursor = isRunning ? 'default' : 'pointer';
            };

            apply(document.getElementById('dl-future-req-btn'), '1W', source === 'week' ? '取得中' : null);
            apply(document.getElementById('dl-fill-btn'), 'Fill', source === 'fill' ? (fillProgressLabel || '取得中') : null);
            apply(document.getElementById('dl-1d-btn'), '1D', null);
        };

        // Fill取得の進捗をボタンに表示（例: 3/14）
        const setFillProgress = (current, total) => {
            fillProgressLabel = current && total ? current + '/' + total : '';
            setFutureDownloadButtonState(true, 'fill');
        };

        const downloadOneDayExcel = () => {
            if (!currentSSDData || !currentTimeDataList.length) {
                alert('データがありません');
                return;
            }

            const selectedText = getSelectedDateText();
            const baseDate = resolveBaseDateFromSelectedTab(selectedText);

            const exportRows = [];
            currentTimeDataList.forEach(td => {
                const timeParts = getTimeParts(td.timeMinutes);
                exportRows.push([
                    formatYMD(baseDate),
                    formatExportServiceType(td.serviceType),
                    td.blockLength === '' || td.blockLength === undefined ? '' : Number(td.blockLength),
                    timeParts.start,
                    timeParts.minute,
                    td.required,
                    td.accepted
                ]);
            });

            if (exportRows.length === 0) {
                alert('データが取得できませんでした');
                return;
            }

            exportRows.sort((a, b) => {
                if (a[3] !== b[3]) return Number(a[3]) - Number(b[3]);
                return Number(a[4]) - Number(b[4]);
            });

            const wsData = [
                ['Target Date', 'Service Type', 'Length', 'Start', 'Time', '必須', '受諾済み'],
                ...exportRows
            ];

            const wb = XLSX.utils.book_new();
            const ws = XLSX.utils.aoa_to_sheet(wsData);
            ws['!cols'] = [
                { wch: 14 },
                { wch: 28 },
                { wch: 8 },
                { wch: 8 },
                { wch: 8 },
                { wch: 10 },
                { wch: 10 }
            ];
            XLSX.utils.book_append_sheet(wb, ws, '1D_Required_Detail');

            const fileName = 'SSD_required_1D_' + formatFileYMD(baseDate) + '.xlsx';
            XLSX.writeFile(wb, fileName);
            showDownloadNotification(fileName);
        };

        // === CVP(Adjust) 出力 ===
        // Adjust（dsp-time-req-adjust の delta≠0）が入っている Block だけを CVP 形式で出力する。
        // 必須台数は adjust 後の値（buildBlockMatrix と同じ Math.max(0, 必須+delta)）。
        const downloadCvpAdjustCsv = () => {
            // 1W / Fill の日付タブ巡回中は別日のデータを掴むので出力しない
            if (isFutureRequiredDownloading) return;
            if (!currentSSDData || !currentTimeDataList.length) {
                alert('データがありません');
                return;
            }

            const adjust = getTimeReqAdjust();        // delta=0 は normalize で落ちている
            const adjustRows = getAdjustTimeDataList();
            const adjKeyMap = buildTimeAdjKeyMap(adjustRows);   // td 参照 → 行キー
            const rows = sortTimeDataForPanel(adjustRows); // 画面『開始時刻別』と同じ並び

            const selectedText = getSelectedDateText();
            const baseDate = resolveBaseDateFromSelectedTab(selectedText);
            const targetDate = formatYMD(baseDate);
            const nodeCode = getStationCodeFromSelectorTitle();

            const exportRows = [];
            const suspect = []; // Cycle / Block Length が CVP 形式として不完全な行
            rows.forEach(td => {
                const delta = adjust[adjKeyMap.get(td)] || 0;
                if (delta === 0) return; // 行の除外条件はこれだけ（Adjust 後が 0 台の行も出力する）
                const req = Math.max(0, (td.required || 0) + delta);
                const timeParts = getTimeParts(td.timeMinutes);
                const cycle = 'CYCLE_1';
                const len = (td.blockLength === '' || td.blockLength === undefined || td.blockLength === null)
                    ? '' : Number(td.blockLength);
                exportRows.push([
                    targetDate,
                    nodeCode,
                    formatExportServiceType(td.serviceType),
                    cycle,
                    timeParts.start,
                    timeParts.minute,
                    len,
                    req
                ]);
                const validCycle = cycle === 'CYCLE_1';
                if (!validCycle || len === '') {
                    suspect.push(minutesToHHMM(td.timeMinutes) + ' / Cycle ' + (cycle || '(空)') +
                        ' / Length ' + (len === '' ? '(空)' : len));
                }
            });

            if (exportRows.length === 0) {
                alert('Adjust された Block がありません。\n右パネルの Adjust に±台数を入力してから押してください。');
                return;
            }
            if (suspect.length) {
                alert('次の行は Cycle または Block Length が CVP 形式として不完全です。\n出力後にExcelを確認してください。\n\n' + suspect.join('\n'));
            }

            const wsData = [
                ['Target Date', 'Node', 'Service Type', 'Cycle', 'Start', 'Time', 'Block Length', 'Required Number of Drivers'],
                ...exportRows
            ];

            const wb = XLSX.utils.book_new();
            const ws = XLSX.utils.aoa_to_sheet(wsData);
            ws['!cols'] = [
                { wch: 14 },
                { wch: 10 },
                { wch: 28 },
                { wch: 12 },
                { wch: 8 },
                { wch: 8 },
                { wch: 14 },
                { wch: 28 }
            ];
            XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');

            const fileName = 'SSD_cvp_adjust_' + formatFileYMD(baseDate) + '.csv';
            XLSX.writeFile(wb, fileName, { bookType: 'csv' });
            showDownloadNotification(fileName);
        };

        // Adjustの正の追加分だけをCVP形式で出力する
        const downloadCvpAdditionalCsv = () => {
            if (isFutureRequiredDownloading) return;
            if (!currentSSDData || !currentTimeDataList.length) {
                alert('データがありません');
                return;
            }

            const adjust = getTimeReqAdjust();
            const adjustRows = getAdjustTimeDataList();
            const adjKeyMap = buildTimeAdjKeyMap(adjustRows);
            const rows = sortTimeDataForPanel(adjustRows);
            const baseDate = resolveBaseDateFromSelectedTab(getSelectedDateText());
            const targetDate = formatYMD(baseDate);
            const nodeCode = getStationCodeFromSelectorTitle();
            const exportRows = [];
            const suspect = [];

            rows.forEach(td => {
                const delta = normalizeTimeAdjDelta(adjust[adjKeyMap.get(td)]);
                if (delta <= 0) return;

                const timeParts = getTimeParts(td.timeMinutes);
                const cycle = 'CYCLE_1';
                const len = (td.blockLength === '' || td.blockLength === undefined || td.blockLength === null)
                    ? '' : Number(td.blockLength);
                exportRows.push([
                    targetDate,
                    nodeCode,
                    formatExportServiceType(td.serviceType),
                    cycle,
                    timeParts.start,
                    timeParts.minute,
                    len,
                    delta
                ]);

                const validCycle = cycle === 'CYCLE_1';
                if (!validCycle || len === '') {
                    suspect.push(minutesToHHMM(td.timeMinutes) + ' / Cycle ' + (cycle || '(空)') +
                        ' / Length ' + (len === '' ? '(空)' : len));
                }
            });

            if (exportRows.length === 0) {
                alert('正の追加分がありません。\n右パネルのAdjustに1以上の値を入力してから押してください。');
                return;
            }
            if (suspect.length) {
                alert('次の行はCycleまたはBlock LengthがCVP形式として不完全です。\n出力後にExcelを確認してください。\n\n' + suspect.join('\n'));
            }

            const wsData = [
                ['Target Date', 'Node', 'Service Type', 'Cycle', 'Start', 'Time', 'Block Length', 'Required Number of Drivers'],
                ...exportRows
            ];
            const wb = XLSX.utils.book_new();
            const ws = XLSX.utils.aoa_to_sheet(wsData);
            ws['!cols'] = [
                { wch: 14 }, { wch: 10 }, { wch: 28 }, { wch: 12 },
                { wch: 8 }, { wch: 8 }, { wch: 14 }, { wch: 28 }
            ];
            XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');

            const fileName = 'SSD_cvp_additional_' + formatFileYMD(baseDate) + '.csv';
            XLSX.writeFile(wb, fileName, { bookType: 'csv' });
            showDownloadNotification(fileName);
        };
        // === /CVP(Adjust) 出力 ===

        const downloadFutureRequiredExcel = async () => {
            if (isFutureRequiredDownloading) return;
            if (!currentSSDData) {
                alert('データがありません');
                return;
            }

            const initialTabs = getDateTabs();
            const originalIndex = getSelectedDateIndex(initialTabs);

            if (originalIndex < 0) {
                alert('選択中の日付タブが見つかりません');
                return;
            }

            const originalTabEl = initialTabs[originalIndex] || null;
            const originalSelectedText = originalTabEl?.querySelector('.dateText')?.textContent?.trim() || '';

            const baseDate = resolveBaseDateFromSelectedTab(originalSelectedText);

                const exportRows = [];

            isFutureRequiredDownloading = true;
            futureDownloadSource = 'week';
            setFutureDownloadButtonState(true);

            try {
                for (let offset = FUTURE_REQUIRED_START_OFFSET; offset < FUTURE_REQUIRED_START_OFFSET + FUTURE_REQUIRED_DAYS; offset++) {
                    const targetDate = new Date(baseDate);
                    targetDate.setDate(baseDate.getDate() + offset);

                    const targetTab = findDateTabByDate(targetDate);
                    if (!targetTab) break;

                    const displayText = await clickDateTabByDateAndWait(targetDate);

                    currentTimeDataList.forEach(td => {
                        const timeParts = getTimeParts(td.timeMinutes);
                        exportRows.push([
                            formatYMD(targetDate),
                            formatExportServiceType(td.serviceType),
                            td.blockLength === '' || td.blockLength === undefined ? '' : Number(td.blockLength),
                            timeParts.start,
                            timeParts.minute,
                            td.required,
                            td.accepted
                        ]);
                    });
                }

                if (exportRows.length === 0) {
                    alert('未来日付のタブが取得できませんでした');
                    return;
                }

                exportRows.sort((a, b) => {
                    if (a[0] !== b[0]) return a[0].localeCompare(b[0]);
                    if (a[3] !== b[3]) return Number(a[3]) - Number(b[3]);
                    return Number(a[4]) - Number(b[4]);
                });

                const wsData = [
                    ['Target Date', 'Service Type', 'Length', 'Start', 'Time', '必須', '受諾済み'],
                    ...exportRows
                ];

                const wb = XLSX.utils.book_new();
                const ws = XLSX.utils.aoa_to_sheet(wsData);

                ws['!cols'] = [
                    { wch: 14 },
                    { wch: 28 },
                    { wch: 8 },
                    { wch: 8 },
                    { wch: 8 },
                    { wch: 10 },
                    { wch: 10 }
                ];

                XLSX.utils.book_append_sheet(wb, ws, '1W_Required_Detail');

                const firstDate = new Date(baseDate);
                firstDate.setDate(baseDate.getDate() + FUTURE_REQUIRED_START_OFFSET);

                const fileName = 'SSD_required_matrix_' + formatFileYMD(firstDate) + '.xlsx';
                XLSX.writeFile(wb, fileName);
                showDownloadNotification(fileName);

            } catch (err) {
                console.error('[DSP Counter] future required export error', err);
                alert('未来1週間ダウンロードでエラー: ' + err.message);
            } finally {
                try {
                    const restored = await restoreDateTab(baseDate, originalTabEl);
                    if (!restored) {
                        alert('元の日付（' + formatYMD(baseDate) + '）に戻せませんでした。\n'
                            + 'お手数ですが手動で日付タブを選択してください。');
                    }
                } catch (restoreErr) {
                    console.warn('[DSP Counter] 元の日付への復帰に失敗', restoreErr);
                }

                isFutureRequiredDownloading = false;
                futureDownloadSource = null;
                setFutureDownloadButtonState(false);
            }
        };

        // Fillダウンロードの日数入力ダイアログ
        // 取得日数を resolve / キャンセル時は null を resolve
        const askFillDays = () => new Promise(resolve => {
            document.getElementById('dsp-filldays-modal')?.remove();

            const overlay = document.createElement('div');
            overlay.id = 'dsp-filldays-modal';
            overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:2147483647;display:flex;align-items:center;justify-content:center;font-family:Arial,sans-serif;';

            const panel = document.createElement('div');
            panel.style.cssText = 'background:#fff;border-radius:8px;padding:16px 18px;min-width:320px;box-shadow:0 6px 24px rgba(0,0,0,0.3);box-sizing:border-box;';

            const current = getFillDays();
            const presets = [3, 7, 14, 21, 28];

            panel.innerHTML =
                '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px;">' +
                '<div style="font-size:14px;font-weight:bold;color:#F57C00;">Fillサマリー 取得日数</div>' +
                '<button id="fd-close" style="background:none;border:none;font-size:18px;color:#999;cursor:pointer;line-height:1;">×</button>' +
                '</div>' +
                '<div style="font-size:10px;color:#777;margin-bottom:12px;">選択中の日付を1日目として、指定した日数分を取得します（' + FILL_DAYS_MIN + '〜' + FILL_DAYS_MAX + '日）。</div>' +
                '<div style="display:flex;align-items:center;gap:8px;">' +
                '<input type="number" id="fd-days" value="' + current + '" min="' + FILL_DAYS_MIN + '" max="' + FILL_DAYS_MAX + '" step="1"' +
                ' style="width:90px;padding:7px;border:2px solid #FF9800;border-radius:4px;text-align:center;font-size:16px;font-weight:bold;box-sizing:border-box;" />' +
                '<span style="font-size:13px;font-weight:bold;color:#555;">日分</span>' +
                '</div>' +
                '<div style="display:flex;gap:4px;margin-top:8px;">' +
                presets.map(p => '<button class="fd-preset" data-days="' + p + '" style="flex:1;padding:5px 4px;background:#fff;color:#F57C00;border:1px solid #FFCC80;border-radius:4px;cursor:pointer;font-size:11px;font-weight:bold;white-space:nowrap;">' + p + '日</button>').join('') +
                '</div>' +
                '<div id="fd-msg" style="font-size:10px;color:#f44336;margin-top:8px;min-height:14px;"></div>' +
                '<div style="display:flex;gap:6px;margin-top:6px;padding-top:10px;border-top:1px solid #eee;">' +
                '<button id="fd-ok" style="flex:3;padding:7px;background:#FF9800;color:#fff;border:none;border-radius:5px;cursor:pointer;font-size:12px;font-weight:bold;">取得開始</button>' +
                '<button id="fd-cancel" style="flex:2;padding:7px;background:#fff;color:#666;border:1px solid #ccc;border-radius:5px;cursor:pointer;font-size:12px;">キャンセル</button>' +
                '</div>';

            overlay.appendChild(panel);
            document.body.appendChild(overlay);

            const inputEl = panel.querySelector('#fd-days');
            const msgEl = panel.querySelector('#fd-msg');

            let settled = false;
            const finish = (value) => {
                if (settled) return;
                settled = true;
                document.removeEventListener('keydown', onKeyDown, true);
                overlay.remove();
                resolve(value);
            };

            const submit = () => {
                const n = parseInt(inputEl.value, 10);
                if (isNaN(n) || n < FILL_DAYS_MIN || n > FILL_DAYS_MAX) {
                    msgEl.textContent = FILL_DAYS_MIN + '〜' + FILL_DAYS_MAX + ' の範囲で入力してください。';
                    inputEl.focus();
                    inputEl.select();
                    return;
                }
                saveFillDays(n);
                finish(n);
            };

            const onKeyDown = (e) => {
                if (e.key === 'Escape') {
                    e.stopPropagation();
                    finish(null);
                } else if (e.key === 'Enter') {
                    e.stopPropagation();
                    submit();
                }
            };
            document.addEventListener('keydown', onKeyDown, true);

            panel.querySelectorAll('.fd-preset').forEach(btn => {
                btn.addEventListener('click', () => {
                    inputEl.value = btn.dataset.days;
                    msgEl.textContent = '';
                    inputEl.focus();
                });
            });

            panel.querySelector('#fd-ok')?.addEventListener('click', submit);
            panel.querySelector('#fd-cancel')?.addEventListener('click', () => finish(null));
            panel.querySelector('#fd-close')?.addEventListener('click', () => finish(null));
            // 背景クリックで閉じる（パネル内クリックは無視）
            overlay.addEventListener('click', (e) => { if (e.target === overlay) finish(null); });

            inputEl.focus();
            inputEl.select();
        });

        // 選択中の日付を起点に days 日分のサマリー（必須合計 / 受諾済み / Gap / Fill Rate / Van・Car比率）を
        // 日付を列に並べたマトリクス形式で出力
        const downloadFillSummaryExcel = async (dayCount) => {
            if (isFutureRequiredDownloading) return;
            if (!currentSSDData) {
                alert('データがありません');
                return;
            }

            const totalDays = Math.min(FILL_DAYS_MAX, Math.max(FILL_DAYS_MIN, parseInt(dayCount, 10) || FILL_DAYS_DEFAULT));

            const initialTabs = getDateTabs();
            const originalIndex = getSelectedDateIndex(initialTabs);
            if (originalIndex < 0) {
                alert('選択中の日付タブが見つかりません');
                return;
            }

            const originalTabEl = initialTabs[originalIndex] || null;
            const originalSelectedText = originalTabEl?.querySelector('.dateText')?.textContent?.trim() || '';
            const baseDate = resolveBaseDateFromSelectedTab(originalSelectedText);

            const days = [];

            isFutureRequiredDownloading = true;
            futureDownloadSource = 'fill';
            setFutureDownloadButtonState(true);

            try {
                for (let offset = 0; offset < totalDays; offset++) {
                    const targetDate = new Date(baseDate);
                    targetDate.setDate(baseDate.getDate() + offset);

                    // タブが無い日（表示範囲外）に到達したらそこで打ち切る
                    if (!findDateTabByDate(targetDate)) break;

                    setFillProgress(days.length + 1, totalDays);
                    await clickDateTabByDateAndWait(targetDate);

                    const vc = calcVanCarCounts(currentTimeDataList);
                    const req = currentTotals.required || 0;
                    const acc = currentTotals.accepted || 0;

                    // Van / Car は比率（分母は Van + Car の合計。パネル表示と同じ）
                    const vcReq = vc.vanReq + vc.carReq;
                    const vcAcc = vc.vanAcc + vc.carAcc;

                    days.push({
                        label: (targetDate.getMonth() + 1) + '/' + targetDate.getDate(),
                        required: req,
                        accepted: acc,
                        gap: acc - req,
                        fillRate: req > 0 ? acc / req : null,
                        vanReqRatio: vcReq > 0 ? vc.vanReq / vcReq : null,
                        carReqRatio: vcReq > 0 ? vc.carReq / vcReq : null,
                        vanAccRatio: vcAcc > 0 ? vc.vanAcc / vcAcc : null,
                        carAccRatio: vcAcc > 0 ? vc.carAcc / vcAcc : null
                    });
                }

                if (days.length === 0) {
                    alert('日付タブが取得できませんでした');
                    return;
                }

                const row = (label, pick) => [label, ...days.map(d => {
                    const v = pick(d);
                    return v === null || v === undefined ? '' : v;
                })];
                const wsData = [
                    ['', ...days.map(d => d.label)],
                    row('必須合計', d => d.required),
                    row('受諾済み', d => d.accepted),
                    row('Gap', d => d.gap),
                    row('Fill Rate', d => d.fillRate),
                    row('必須 Van', d => d.vanReqRatio),
                    row('必須 Car', d => d.carReqRatio),
                    row('受諾 Van', d => d.vanAccRatio),
                    row('受諾 Car', d => d.carAccRatio)
                ];

                const wb = XLSX.utils.book_new();
                const ws = XLSX.utils.aoa_to_sheet(wsData);

                ws['!cols'] = [{ wch: 12 }, ...days.map(() => ({ wch: 10 }))];

                // Fill Rate（5行目）と Van / Car 比率（6〜9行目）をパーセント表示にする
                [4, 5, 6, 7, 8].forEach(r => {
                    for (let c = 1; c <= days.length; c++) {
                        const addr = XLSX.utils.encode_cell({ r, c });
                        if (ws[addr] && typeof ws[addr].v === 'number') ws[addr].z = '0.0%';
                    }
                });

                XLSX.utils.book_append_sheet(wb, ws, 'Fill_Summary');

                const fileName = 'SSD_fill_summary_' + formatFileYMD(baseDate) + '_' + days.length + 'd.xlsx';
                XLSX.writeFile(wb, fileName);
                showDownloadNotification(fileName);

                if (days.length < totalDays) {
                    alert(totalDays + '日分を指定しましたが、日付タブが ' + days.length + '日分しか見つかりませんでした。\n'
                        + days.length + '日分で出力しています。');
                }

            } catch (err) {
                console.error('[DSP Counter] fill summary export error', err);
                alert('Fillダウンロードでエラー: ' + err.message);
            } finally {
                try {
                    fillProgressLabel = '復帰中';
                    setFutureDownloadButtonState(true, 'fill');
                    const restored = await restoreDateTab(baseDate, originalTabEl);
                    if (!restored) {
                        alert('元の日付（' + formatYMD(baseDate) + '）に戻せませんでした。\n'
                            + 'お手数ですが手動で日付タブを選択してください。');
                    }
                } catch (restoreErr) {
                    console.warn('[DSP Counter] 元の日付への復帰に失敗', restoreErr);
                }

                isFutureRequiredDownloading = false;
                futureDownloadSource = null;
                fillProgressLabel = '';
                setFutureDownloadButtonState(false);
            }
        };

        // ボタン押下 → 日数入力ポップアップ → 取得開始
        const startFillSummaryDownload = async () => {
            if (isFutureRequiredDownloading) return;
            const dayCount = await askFillDays();
            if (dayCount === null) return;
            await downloadFillSummaryExcel(dayCount);
        };

        // 画面中央に表示。復帰中オーバーレイ（青）は重ならないよう下にずらしてある
        const showDownloadNotification = (fileName) => {
            const n = document.createElement('div');
            n.style.cssText = 'position:fixed;top:50%;left:50%;transform:translate(-50%,-50%);padding:20px 30px;background:#4CAF50;color:white;border-radius:8px;box-shadow:0 4px 20px rgba(0,0,0,0.3);z-index:10001;font-size:16px;text-align:center;';
            n.innerHTML = '<div style="font-size:24px;margin-bottom:10px;">&#10003;</div><div style="font-weight:bold;">' + fileName + '</div>';
            document.body.appendChild(n);
            setTimeout(() => {
                n.style.opacity = '0';
                n.style.transition = 'opacity 0.3s';
                setTimeout(() => n.remove(), 300);
            }, 1500);
        };

        const showError = (message) => {
            document.getElementById('dsp-main-box')?.remove();
            const box = document.createElement('div');
            box.id = 'dsp-main-box';
            box.style.cssText = 'position:fixed;bottom:20px;right:5px;padding:15px 20px;background:#fff;border:2px solid #f44336;border-radius:8px;box-shadow:0 2px 10px rgba(0,0,0,0.1);z-index:9999;font-size:14px;width:400px;';
            box.innerHTML = '<div style="font-weight:bold;color:#f44336;">エラー</div><div style="margin-top:5px;">' + message + '</div>';
            document.body.appendChild(box);
        };

        const formatAdjustment = (adj) => {
            if (adj === 0) return '';
            return '<span style="color:#f44336;font-weight:bold;margin-left:2px;">' + (adj > 0 ? '+' : '') + adj + '</span>';
        };

        const sectionTitle = (text, color) => '<div style="display:flex;align-items:center;font-weight:bold;color:' + color + ';padding:4px 2px;margin-bottom:6px;font-size:13px;border-bottom:1px solid #eee;">' + text + '</div>';

        // Soft合計を2種類計算
        const calcSoftTotals = () => {
            if (!currentSSDData) return { fromRequired: 0, fromAccepted: 0 };

            const multipliers = getSSDMultipliers();
            const adjustments = getSSDAdjustments();
            const softAdjustments = getSSDSoftAdjustments();
            const overrides = getEffectiveC1C3Overrides();
            const pct = getSoftPct();
            const subtract = true;

            let fromRequired = 0;
            let fromAccepted = 0;

            for (let i = 0; i < getActiveCycleKeys().length; i++) {
                const sk = getActiveCycleKeys()[i];
                const d = currentSSDData[sk];
                const m = getCycleMultiplier(sk, multipliers);
                const adj = adjustments[sk] || 0;
                const softAdj = softAdjustments[sk] || 0;
                const baseAcc = getBaseAccepted(sk, d, overrides);
                // fromRequired: 必須 × SPR（SSD_C1/C3は除外）
                if (sk !== 'SSD_C1' && sk !== 'SSD_C3') {
                    fromRequired += Math.round(d.required * m);
                }
                fromAccepted += calculateCycleSoft(sk, baseAcc, adj, m, pct, overrides, subtract, softAdj, currentSSDData, multipliers);
            }

            return { fromRequired, fromAccepted };
        };

        // =====================================================
        // === SSD時間帯設定モーダル
        // =====================================================
        const openTimeRangeSettings = () => {
            document.getElementById('dsp-timerange-modal')?.remove();

            const mode = getCycleMode();
            const isEight = mode === '8';
            const order = isEight ? SSDF_LIST : SSD_TIME_RANGE_ORDER;
            const defaults = isEight
                ? Object.fromEntries(SSDF_TIME_RANGES.map(r => [r.key, { min: r.min, max: r.max }]))
                : SSD_TIME_RANGE_DEFAULTS;
            const cfg = isEight ? defaults : getSSDTimeRangeConfig();
            const labels = getSSDLabels();
            const boundaryGroups = isEight
                ? SSDF_TIME_RANGES.slice(0, -1).map((r, i) => [r.key + '.max', SSDF_TIME_RANGES[i + 1].key + '.min'])
                : SSD_TIME_BOUNDARY_GROUPS;

            // fieldId → 境界グループ番号
            const groupOf = {};
            boundaryGroups.forEach((g, gi) => g.forEach(fid => { groupOf[fid] = gi; }));

            const overlay = document.createElement('div');
            overlay.id = 'dsp-timerange-modal';
            overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:2147483647;display:flex;align-items:center;justify-content:center;font-family:Arial,sans-serif;';

            const GRID_COLS = 'display:grid;grid-template-columns:130px 96px 12px 96px;gap:8px;align-items:center;';

            let rowsHtml = '';
            order.forEach(k => {
                const r = cfg[k];
                const isC = !isEight && (k === 'SSD_C1' || k === 'SSD_C3');
                const isLast = isEight ? r.max === 1440 : r.max === null;
                const fieldDisabled = isEight ? ' disabled' : '';
                rowsHtml +=
                    '<div style="' + GRID_COLS + 'padding:3px 0;' + (isC ? 'background:#fafafa;' : '') + '">' +
                    '<input type="text" id="tr-' + k + '-name" value="' + escapeHtml(labels[k]) + '" maxlength="40" placeholder="' + k + '"' + fieldDisabled +
                    ' style="width:100%;padding:3px;border:1px solid ' + (isC ? '#ddd' : '#90CAF9') + ';border-radius:4px;text-align:center;font-size:11px;font-weight:bold;box-sizing:border-box;color:' + (isC ? '#888' : '#1565C0') + ';" />' +
                    '<input type="time" id="tr-' + k + '-min" value="' + minutesToHHMM(r.min) + '"' + fieldDisabled +
                    ' style="width:100%;padding:3px;border:1px solid #ccc;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;" />' +
                    '<span style="font-size:11px;color:#888;text-align:center;">～</span>' +
                    (isLast
                        ? '<input type="text" id="tr-' + k + '-max" value="' + (isEight ? '24:00' : '以降') + '" disabled' +
                        ' style="width:100%;padding:3px;border:1px solid #eee;border-radius:4px;text-align:center;font-size:12px;color:#999;background:#f5f5f5;box-sizing:border-box;" />'
                        : '<input type="time" id="tr-' + k + '-max" value="' + minutesToHHMM(r.max) + '"' + fieldDisabled +
                        ' style="width:100%;padding:3px;border:1px solid #ccc;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;" />') +
                    '</div>';
            });

            const panel = document.createElement('div');
            panel.style.cssText = 'background:#fff;border-radius:8px;padding:16px 18px;min-width:440px;max-height:88vh;overflow-y:auto;box-shadow:0 6px 24px rgba(0,0,0,0.3);box-sizing:border-box;';
            panel.innerHTML =
                '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:4px;">' +
                '<div style="font-size:14px;font-weight:bold;color:#2e7d32;">Cycle設定（名称・時間帯）</div>' +
                '<button id="tr-close" style="background:none;border:none;font-size:18px;color:#999;cursor:pointer;line-height:1;">×</button>' +
                '</div>' +
                '<div style="display:flex;align-items:center;gap:8px;margin:8px 0 10px;padding:8px;background:#f1f8e9;border-radius:5px;">' +
                '<span style="font-size:11px;font-weight:bold;color:#2e7d32;">Sector</span>' +
                '<select id="tr-cycle-mode" style="flex:1;padding:5px;border:1px solid #a5d6a7;border-radius:4px;font-size:12px;background:#fff;">' +
                '<option value="6"' + (mode === '6' ? ' selected' : '') + '>6 Sector</option>' +
                '<option value="8"' + (mode === '8' ? ' selected' : '') + '>8 Sector</option>' +
                '</select></div>' +
                '<div style="font-size:10px;color:#777;margin-bottom:10px;">' +
                (isEight
                    ? 'Knockoutモデルの <strong>deliveryWindowEnd</strong> が <strong>開始 ≦ 時刻 &lt; 終了</strong> の範囲に入るSSDFへ集計されます。'
                    : '開始時刻が <strong>開始 ≦ 時刻 &lt; 終了</strong> の範囲に入るSSDへ集計されます。名称は画面表示とExcelのCycle列に反映されます。') +
                '</div>' +
                '<div style="' + GRID_COLS + 'font-size:10px;font-weight:bold;color:#666;padding-bottom:4px;border-bottom:1px solid #eee;">' +
                '<span style="text-align:center;">名称</span><span style="text-align:center;">' + (isEight ? '配達Window終了' : '開始') + '</span><span></span><span style="text-align:center;">終了</span>' +
                '</div>' +
                rowsHtml +
                '<label style="display:' + (isEight ? 'none' : 'flex') + ';align-items:center;gap:6px;margin-top:10px;font-size:11px;color:#555;cursor:pointer;">' +
                '<input type="checkbox" id="tr-link" checked />隣接する境界を連動させる（推奨）' +
                '</label>' +
                '<div style="margin-top:12px;padding-top:10px;border-top:1px solid #eee;">' +
                '<div style="display:flex;align-items:center;gap:8px;">' +
                '<span style="font-size:12px;font-weight:bold;color:#c62828;white-space:nowrap;">Yard capacity</span>' +
                '<input type="number" id="tr-yard-cap" value="' + getYardCapacity() + '" min="' + YARD_CAPACITY_MIN + '" max="' + YARD_CAPACITY_MAX + '" step="1"' +
                ' style="width:80px;padding:5px;border:2px solid #ef9a9a;border-radius:4px;text-align:center;font-size:14px;font-weight:bold;box-sizing:border-box;color:#c62828;" />' +
                '</div>' +
                '<div style="font-size:10px;color:#777;margin-top:5px;">右パネルの開始時刻別で、同一開始時刻の必須合計がこの値を<strong>超えた</strong>行を赤くハイライトします。</div>' +
                '</div>' +
                '<div id="tr-msg" style="font-size:10px;color:#f44336;margin-top:8px;min-height:14px;"></div>' +
                '<div style="display:flex;gap:6px;margin-top:10px;padding-top:10px;border-top:1px solid #eee;">' +
                '<button id="tr-save" style="flex:3;padding:7px;background:#4CAF50;color:#fff;border:none;border-radius:5px;cursor:pointer;font-size:12px;font-weight:bold;">保存して再計算</button>' +
                '<button id="tr-reset" style="flex:2;padding:7px;background:#fff;color:#666;border:1px solid #ccc;border-radius:5px;cursor:pointer;font-size:12px;">初期値に戻す</button>' +
                '</div>' +
                '<div style="margin-top:12px;padding-top:10px;border-top:1px solid #eee;">' +
                '<a href="' + escapeHtml(isEight ? SPR_TEMPLATE_8_URL : SPR_TEMPLATE_URL) + '" target="_blank" rel="noopener noreferrer"' +
                ' style="display:flex;align-items:center;justify-content:center;gap:6px;padding:7px;' +
                'background:#fff;color:#00897B;border:1px solid #80CBC4;border-radius:5px;' +
                'text-decoration:none;font-size:12px;font-weight:bold;box-sizing:border-box;">' +
                '<span style="font-size:13px;">&#11015;</span>' +
                '<span>' + escapeHtml(isEight ? SPR_TEMPLATE_8_NAME : SPR_TEMPLATE_NAME) + ' テンプレート</span>' +
                '</a>' +
                '<div style="font-size:10px;color:#777;margin-top:5px;">SPR/CVP参照で読み込むファイルのテンプレートです。クリックするとダウンロードが始まります。</div>' +
                '</div>';

            overlay.appendChild(panel);
            document.body.appendChild(overlay);

            const msgEl = panel.querySelector('#tr-msg');
            const linkEl = panel.querySelector('#tr-link');
            panel.querySelector('#tr-download-ssdf-template')?.addEventListener('click', downloadSSDFTemplate);

            const readNames = () => {
                const out = {};
                order.forEach(k => {
                    const el = panel.querySelector('#tr-' + k + '-name');
                    const v = el ? String(el.value || '').trim() : '';
                    out[k] = v || k;
                });
                return out;
            };

            const readForm = () => {
                if (isEight) return { cfg: defaults, error: '' };
                const out = {};
                let error = '';
                order.forEach(k => {
                    const def = defaults[k];
                    const minEl = panel.querySelector('#tr-' + k + '-min');
                    const min = hhmmToMinutes(minEl.value);
                    if (min === null) error = k + ' の開始時刻が不正です';
                    let max = def.max === null ? null : hhmmToMinutes(panel.querySelector('#tr-' + k + '-max').value);
                    if (def.max !== null && max === null) error = k + ' の終了時刻が不正です';
                    out[k] = { min: min === null ? def.min : min, max: (def.max === null) ? null : (max === null ? def.max : max) };
                });
                return { cfg: out, error };
            };

            const readYardCapacity = () => {
                const el = panel.querySelector('#tr-yard-cap');
                const n = parseInt(el ? el.value : '', 10);
                if (isNaN(n) || n < YARD_CAPACITY_MIN || n > YARD_CAPACITY_MAX) return null;
                return n;
            };

            const validate = () => {
                const { cfg: c, error } = readForm();
                if (error) { msgEl.style.color = '#f44336'; msgEl.textContent = error; return null; }

                const yardCap = readYardCapacity();
                if (yardCap === null) {
                    msgEl.style.color = '#f44336';
                    msgEl.textContent = 'Yard capacity は ' + YARD_CAPACITY_MIN + '〜' + YARD_CAPACITY_MAX + ' の範囲で入力してください';
                    return null;
                }

                const names = readNames();

                // 名称の重複チェック
                const seen = {};
                for (const k of order) {
                    const n = names[k];
                    if (seen[n]) {
                        msgEl.style.color = '#f44336';
                        msgEl.textContent = '名称が重複しています: ' + n + '（' + seen[n] + ' / ' + k + '）';
                        return null;
                    }
                    seen[n] = k;
                }

                // 主要SSD（C1/C3以外）は 開始 < 終了 が必須
                for (const k of order) {
                    if (k === 'SSD_C1' || k === 'SSD_C3') continue;
                    if (c[k].max !== null && c[k].min >= c[k].max) {
                        msgEl.style.color = '#f44336';
                        msgEl.textContent = names[k] + ' の開始時刻が終了時刻以上になっています';
                        return null;
                    }
                }

                // 連続性チェック（警告のみ）
                const chain = isEight ? SSDF_LIST : ['SSD_1', 'SSD_1_B', 'SSD_2', 'SSD_3', 'SSD_3_B', 'SSD_4'];
                const gaps = [];
                for (let i = 0; i < chain.length - 1; i++) {
                    if (c[chain[i]].max !== c[chain[i + 1]].min) gaps.push(names[chain[i]] + '→' + names[chain[i + 1]]);
                }
                if (gaps.length) {
                    msgEl.style.color = '#F57C00';
                    msgEl.textContent = '注意: 境界が繋がっていません（' + gaps.join(', ') + '）。集計されない時刻が発生します。';
                } else {
                    msgEl.textContent = '';
                }
                return { cfg: c, labels: names, yardCapacity: yardCap };
            };

            // 境界連動
            order.forEach(k => {
                ['min', 'max'].forEach(side => {
                    const el = panel.querySelector('#tr-' + k + '-' + side);
                    if (!el || el.disabled) return;
                    el.addEventListener('change', function () {
                        if (linkEl.checked) {
                            const gi = groupOf[k + '.' + side];
                            if (gi !== undefined) {
                                boundaryGroups[gi].forEach(fid => {
                                    const target = panel.querySelector('#tr-' + fid.replace('.', '-'));
                                    if (target && target !== el && !target.disabled) target.value = el.value;
                                });
                            }
                        }
                        validate();
                    });
                });
            });

            const close = () => overlay.remove();
            panel.querySelector('#tr-close').addEventListener('click', close);
            overlay.addEventListener('click', function (e) { if (e.target === overlay) close(); });

            // 名称入力の検証
            order.forEach(k => {
                const el = panel.querySelector('#tr-' + k + '-name');
                if (el) el.addEventListener('input', validate);
            });

            // Yard capacity の検証
            panel.querySelector('#tr-yard-cap')?.addEventListener('input', validate);

            panel.querySelector('#tr-reset').addEventListener('click', function () {
                order.forEach(k => {
                    const def = defaults[k];
                    panel.querySelector('#tr-' + k + '-min').value = minutesToHHMM(def.min);
                    if (isEight) {
                        panel.querySelector('#tr-' + k + '-max').value = def.max === 1440 ? '24:00' : minutesToHHMM(def.max);
                        panel.querySelector('#tr-' + k + '-name').value = k;
                    } else {
                        if (def.max !== null) panel.querySelector('#tr-' + k + '-max').value = minutesToHHMM(def.max);
                        panel.querySelector('#tr-' + k + '-name').value = SSD_LABEL_DEFAULTS[k];
                    }
                });
                const capEl = panel.querySelector('#tr-yard-cap');
                if (capEl) capEl.value = YARD_CAPACITY_DEFAULT;
                validate();
            });

            panel.querySelector('#tr-cycle-mode').addEventListener('change', function () {
                saveCycleMode(this.value);
                refreshSSDLabelCache();
                currentSSDData = null;
                currentTimeDataList = [];
                currentBlockDataList = [];
                currentBsAdjustDataList = [];
                lastRenderSignature = '';
                calculateAndDisplay();
                openTimeRangeSettings();
            });

            panel.querySelector('#tr-save').addEventListener('click', function () {
                const result = validate();
                if (!result) return;
                if (!isEight) {
                    saveSSDTimeRangeConfig(result.cfg);
                    saveSSDLabels(result.labels);
                    applySSDTimeRanges();
                }
                saveYardCapacity(result.yardCapacity);
                refreshSSDLabelCache();
                lastRenderSignature = '';
                close();
                calculateAndDisplay();
            });

            validate();
        };

        // =====================================================
        // === SPR算出パネル：Cycle × Length のBlock数
        // =====================================================
        // useAdjust が真のときだけ 開始時刻別の必須 adjust を加算する（基準=必須のときのみ有効）
        const buildBlockMatrix = (basis, useAdjust) => {
            const keys = getActivePrimaryCycleKeys();
            const map = {};
            keys.forEach(k => { map[k] = {}; });

            const lenSet = {};
            const matrixRows = (currentBlockDataList || []).concat(currentBsAdjustDataList || []);
            matrixRows.forEach(td => {
                const k = td.ssdGroup;
                if (!k || !map[k]) return;
                const lenKey = lenKeyOf(td);
                lenSet[lenKey] = true;
                const v = basis === 'accepted' ? (td.accepted || 0) : (td.required || 0);
                map[k][lenKey] = (map[k][lenKey] || 0) + v;
            });

            const applyAdjust = !!useAdjust && basis === 'required';
            if (applyAdjust) {
                const adjust = getTimeReqAdjust();
                const adjustRows = getAdjustTimeDataList();
                const adjKeyMap = buildTimeAdjKeyMap(adjustRows);
                adjustRows.forEach(td => {
                    const k = td.ssdGroup;
                    if (!k || !map[k]) return;
                    const lenKey = lenKeyOf(td);
                    const required = td.required || 0;
                    const adjusted = Math.max(0, required + (adjust[adjKeyMap.get(td)] || 0));
                    map[k][lenKey] = (map[k][lenKey] || 0) + adjusted - required;
                });
            }

            const lengths = Object.keys(lenSet).sort((a, b) => {
                if (a === '-') return 1;
                if (b === '-') return -1;
                return Number(b) - Number(a);
            });

            return { keys, lengths, map };
        };

        // === adjust Vol Gap 計算（純関数 / 検証用に自己完結）===
        const computeAdjGapRow = (blocksByLen, sprByLen, lengths, cvp) => {
            let blocks = 0, vol = 0;
            lengths.forEach(l => {
                const b = blocksByLen[l] || 0;
                blocks += b;
                vol += b * (sprByLen[l] || 0);
            });
            const spr = blocks > 0 ? Math.round((vol / blocks) * 10) / 10 : 0;
            const volume = Math.round(spr * blocks);
            return { blocks: blocks, spr: spr, volume: volume, gap: volume - (cvp || 0) };
        };
        // === /adjust Vol Gap 計算 ===

        let isApplyingDerivedSpr = false;

        // bodyEl を渡すと未アタッチ状態でも描画できる
        const renderSprCalcBody = (bodyEl) => {
            const body = bodyEl || document.getElementById('spr-calc-body');
            if (!body) return;

            const NAME_W = 72, SUM_W = 54, LEN_W = 54, GAP_W = 70, ADJ_W = 78;
            const panelEl = body.parentElement && body.parentElement.id === 'dsp-spr-calc-panel'
                ? body.parentElement
                : document.getElementById('dsp-spr-calc-panel');

            const basis = getSprCalcBasis();
            const { keys, lengths, map } = buildBlockMatrix(basis);
            // adjust 反映後のBlock数（lengths は base と同じ構成になる）
            const adjMatrix = buildBlockMatrix(basis, true);

            if (lengths.length === 0) {
                body.innerHTML = '<div style="font-size:11px;color:#999;padding:10px 2px;">データなし</div>';
                if (panelEl) { panelEl.style.width = '300px'; panelEl.style.minWidth = '300px'; }
                return;
            }

            const sprMap = getSprCalcLenSpr();

            const cols = 'display:grid;grid-template-columns:' + NAME_W + 'px ' + SUM_W + 'px repeat(' + lengths.length + ',' + LEN_W + 'px);gap:1px;';
            const cellBase = 'padding:3px 3px;font-size:10px;text-align:right;box-sizing:border-box;';
            const nameCell = cellBase + 'text-align:left;background:#e3f2fd;font-weight:bold;color:#1565C0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;';
            const gridWidth = Math.max(
                NAME_W + SUM_W + lengths.length * (LEN_W + 1) + 1,
                NAME_W + SUM_W + 4 * GAP_W + ADJ_W + 6);
            const actSprCols = 'display:grid;width:' + gridWidth + 'px;grid-template-columns:' + NAME_W + 'px repeat(' + lengths.length + ',minmax(' + LEN_W + 'px,1fr));gap:1px;';
            const lengthHeader = (bg) => lengths.map(l => '<span style="' + cellBase + 'background:' + bg + ';color:#555;text-align:center;">' + (l === '-' ? '-' : l + 'h') + '</span>').join('');
            const totalRow = (label, sumText, cellTexts) => '<div style="' + cols + 'margin-top:2px;border-top:2px solid #eee;">' +
                '<span style="' + cellBase + 'text-align:left;font-weight:bold;color:#333;">' + label + '</span>' +
                '<span style="' + cellBase + 'font-weight:bold;color:#333;background:#fffde7;">' + sumText + '</span>' +
                cellTexts.map(t => '<span style="' + cellBase + 'font-weight:bold;color:#666;background:#fffde7;">' + t + '</span>').join('') +
                '</div>';
            const formatSigned1 = (v) => (v > 0 ? '+' : '') + v.toFixed(1);
            const sectionHeader = (title, rightHtml, first) => '<div style="' +
                (first ? '' : 'margin-top:12px;padding-top:6px;border-top:2px solid #e0f2f1;') +
                'display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:4px;">' +
                '<span style="font-size:11px;font-weight:bold;color:#00897B;">' + title + '</span>' +
                '<span style="display:flex;align-items:center;gap:4px;">' + (rightHtml || '') + '</span>' +
                '</div>';

            // ---- 集計（描画前にまとめて計算）----
            const blockColTotals = {};
            const blockRowTotals = {};
            let blockGrandTotal = 0;

            keys.forEach(k => {
                const row = map[k] || {};
                let rowTotal = 0;
                lengths.forEach(l => {
                    const v = row[l] || 0;
                    rowTotal += v;
                    blockColTotals[l] = (blockColTotals[l] || 0) + v;
                });
                blockRowTotals[k] = rowTotal;
                blockGrandTotal += rowTotal;
            });

            const volMap = {};
            const volRowTotals = {};
            const volColTotals = {};
            let volGrandTotal = 0;

            keys.forEach(k => {
                const row = map[k] || {};
                const sprRow = sprMap[k] || {};
                volMap[k] = {};
                let rowVol = 0;
                lengths.forEach(l => {
                    const vol = (row[l] || 0) * (sprRow[l] || 0);
                    volMap[k][l] = vol;
                    rowVol += vol;
                    volColTotals[l] = (volColTotals[l] || 0) + vol;
                });
                volRowTotals[k] = rowVol;
                volGrandTotal += rowVol;
            });

            const derivedSprOf = (k) => {
                const blocks = blockRowTotals[k] || 0;
                return blocks > 0 ? (volRowTotals[k] || 0) / blocks : 0;
            };

            let html = '<div style="width:' + gridWidth + 'px;">';

            // ---- SPR設定（Cycle × Length）----
            html += sectionHeader('Act SPR',
                    '<button id="sprcalc-clear" style="padding:1px 6px;box-sizing:border-box;line-height:1.2;background:#fff;border:1px solid #ccc;border-radius:3px;font-size:9px;font-weight:bold;color:#666;cursor:pointer;white-space:nowrap;">クリア</button>',
                    true);
                html += '<div style="' + actSprCols + 'font-weight:bold;">' +
                    '<span></span>' +
                    lengthHeader('#fbe9e7') +
                    '</div>';

                keys.forEach(k => {
                    const sprRow = sprMap[k] || {};
                    html += '<div style="' + actSprCols + 'align-items:center;">' +
                        '<span style="' + nameCell + '">' + escapeHtml(ssdLabel(k)) + '</span>' +
                        lengths.map(l => '<input type="number" class="sprcalc-spr-cell" data-k="' + k + '" data-l="' + escapeHtml(l) + '"' +
                        ' value="' + (sprRow[l] !== undefined ? sprRow[l] : '') + '" step="0.1" min="0" max="9999" placeholder="-"' +
                        ' style="display:block;width:100%;min-width:0;max-width:100%;height:20px;margin:0;padding:1px 3px;border:none;border-radius:0;box-shadow:none;background:#fffaf7;text-align:right;font-size:10px;font-weight:bold;color:#E64A19;box-sizing:border-box;vertical-align:top;" />').join('') +
                        '</div>';
                });

            // ---- Volume / CVP Vol / Vol Gap ----
            const cvpVol = getCvpVol();
            const applyOn = getSprCalcApply();
            const offCycleSpr = getSSDMultipliers();
            const getVolumeSprRow = (cycleKey) => {
                if (applyOn) return sprMap[cycleKey] || {};
                const cycleSpr = Number(offCycleSpr[cycleKey]) || 0;
                const row = {};
                lengths.forEach(length => { row[length] = cycleSpr; });
                return row;
            };
            const gapCols = 'display:grid;width:' + gridWidth + 'px;grid-template-columns:' + NAME_W + 'px minmax(' + SUM_W + 'px,1fr) repeat(4,minmax(' + GAP_W + 'px,1fr)) minmax(' + ADJ_W + 'px,1fr);gap:1px;';

            html += sectionHeader('Volume / CVP Vol',
                '<button id="sprcalc-apply-toggle" style="' + sprSmallBtnStyle(applyOn) + 'padding:2px 6px;box-sizing:border-box;line-height:1.2;">Adjust SPR反映 ' + (applyOn ? 'ON' : 'OFF') + '</button>',
                false);
            html += '<div style="' + gapCols + 'font-weight:bold;">' +
                '<span></span>' +
                '<span style="' + cellBase + 'background:#fff59d;color:#333;">' + (applyOn ? 'Adjust SPR' : 'SPR') + '</span>' +
                '<span style="' + cellBase + 'background:#fbe9e7;color:#555;">Volume</span>' +
                '<span style="' + cellBase + 'background:#fbe9e7;color:#555;">CVP Vol</span>' +
                '<span style="' + cellBase + 'background:#fbe9e7;color:#555;">Vol Gap</span>' +
                '<span style="' + cellBase + 'background:#fbe9e7;color:#555;">Gap/SPR</span>' +
                '<span style="' + cellBase + 'display:flex;align-items:center;justify-content:flex-end;text-align:right;background:#fbe9e7;color:#555;white-space:normal;line-height:1.1;">adjust Vol Gap</span>' +
                '</div>';

            let volumeGrand = 0, cvpVolGrand = 0, adjVolumeGrand = 0;

            keys.forEach(k => {
                const cvp = cvpVol[k] || 0;
                const volumeSprRow = getVolumeSprRow(k);
                const base = computeAdjGapRow(map[k] || {}, volumeSprRow, lengths, cvp);
                const spr = base.spr;
                const volume = base.volume;
                const gap = base.gap;
                const adj = computeAdjGapRow(adjMatrix.map[k] || {}, volumeSprRow, lengths, cvp);
                volumeGrand += volume;
                cvpVolGrand += cvp;
                adjVolumeGrand += adj.volume;

                html += '<div style="' + gapCols + '">' +
                    '<span style="' + nameCell + '">' + escapeHtml(ssdLabel(k)) + '</span>' +
                    '<span style="' + cellBase + 'font-weight:bold;background:#fffde7;color:' + (spr > 0 ? '#E64A19' : '#bbb') + ';">' + (spr > 0 ? spr.toFixed(1) : '-') + '</span>' +
                    '<span style="' + cellBase + 'font-weight:bold;color:#333;border:1px solid #eee;">' + volume + '</span>' +
                    '<span style="' + cellBase + 'color:#333;border:1px solid #eee;">' + (cvp > 0 ? cvp : '-') + '</span>' +
                    '<span style="' + cellBase + 'font-weight:bold;background:' + (cvp > 0 ? (gap < 0 ? '#ffebee' : '#e8f5e9') : '#fafafa') + ';color:' + (cvp > 0 ? (gap < 0 ? '#c62828' : '#2e7d32') : '#bbb') + ';">' + (cvp > 0 ? (gap > 0 ? '+' + gap : gap) : '-') + '</span>' +
                    '<span style="' + cellBase + 'background:' + (cvp > 0 && spr > 0 ? (gap < 0 ? '#ffebee' : '#e8f5e9') : '#fafafa') + ';color:' + (cvp > 0 && spr > 0 ? (gap < 0 ? '#c62828' : '#2e7d32') : '#bbb') + ';">' + (cvp > 0 && spr > 0 ? formatSigned1(gap / spr) : '-') + '</span>' +
                    '<span style="' + cellBase + 'font-weight:bold;background:' + (cvp > 0 ? (adj.gap < 0 ? '#ffebee' : '#e8f5e9') : '#fafafa') + ';color:' + (cvp > 0 ? (adj.gap < 0 ? '#c62828' : '#2e7d32') : '#bbb') + ';">' + (cvp > 0 ? (adj.gap > 0 ? '+' + adj.gap : adj.gap) : '-') + '</span>' +
                    '</div>';
            });

            const gapGrand = volumeGrand - cvpVolGrand;
            const adjGapGrand = adjVolumeGrand - cvpVolGrand;
            html += '<div style="' + gapCols + 'margin-top:2px;border-top:2px solid #eee;">' +
                '<span style="' + cellBase + 'text-align:left;font-weight:bold;color:#333;">合計</span>' +
                '<span style="' + cellBase + 'background:#fffde7;">' + (blockGrandTotal > 0 ? (volumeGrand / blockGrandTotal).toFixed(1) : '-') + '</span>' +
                '<span style="' + cellBase + 'font-weight:bold;color:#333;background:#fffde7;">' + volumeGrand + '</span>' +
                '<span style="' + cellBase + 'font-weight:bold;color:#333;background:#fffde7;">' + (cvpVolGrand > 0 ? cvpVolGrand : '-') + '</span>' +
                '<span style="' + cellBase + 'font-weight:bold;background:#fffde7;color:' + (cvpVolGrand > 0 ? (gapGrand < 0 ? '#c62828' : '#2e7d32') : '#bbb') + ';">' + (cvpVolGrand > 0 ? (gapGrand > 0 ? '+' + gapGrand : gapGrand) : '-') + '</span>' +
                '<span style="' + cellBase + 'background:#fffde7;color:' + (cvpVolGrand > 0 ? (gapGrand < 0 ? '#c62828' : '#2e7d32') : '#bbb') + ';">' + (cvpVolGrand > 0 && volumeGrand > 0 && blockGrandTotal > 0 ? formatSigned1(gapGrand / (volumeGrand / blockGrandTotal)) : '-') + '</span>' +
                '<span style="' + cellBase + 'font-weight:bold;background:#fffde7;color:' + (cvpVolGrand > 0 ? (adjGapGrand < 0 ? '#c62828' : '#2e7d32') : '#bbb') + ';">' + (cvpVolGrand > 0 ? (adjGapGrand > 0 ? '+' + adjGapGrand : adjGapGrand) : '-') + '</span>' +
                '</div>';

            // ---- Block数 ----
            html += sectionHeader('Block数');
            html += '<div style="' + cols + 'font-weight:bold;">' +
                '<span></span>' +
                '<span style="' + cellBase + 'background:#f5f5f5;color:#333;">計</span>' +
                lengthHeader('#f5f5f5') +
                '</div>';

            keys.forEach(k => {
                const row = map[k] || {};

                html += '<div style="' + cols + '">' +
                    '<span style="' + nameCell + '">' + escapeHtml(ssdLabel(k)) + '</span>' +
                    '<span style="' + cellBase + 'font-weight:bold;color:#333;border:1px solid #eee;">' + (blockRowTotals[k] || 0) + '</span>' +
                    lengths.map(l => {
                        const v = row[l] || 0;
                        return '<span style="' + cellBase + 'background:' + (v > 0 ? '#e8f5e9' : '#fafafa') + ';color:' + (v > 0 ? '#2e7d32' : '#bbb') + ';">' + v + '</span>';
                    }).join('') +
                    '</div>';
            });

            html += totalRow('合計', String(blockGrandTotal), lengths.map(l => String(blockColTotals[l] || 0)));

            // Length別の構成比
            html += '<div style="' + cols + '">' +
                '<span style="' + cellBase + 'text-align:left;font-weight:bold;color:#666;">Ratio</span>' +
                '<span style="' + cellBase + 'color:#666;background:#f5f5f5;">' + (blockGrandTotal > 0 ? '100.0%' : '-') + '</span>' +
                lengths.map(l => {
                    const v = blockColTotals[l] || 0;
                    const ratio = blockGrandTotal > 0 ? (v / blockGrandTotal * 100) : 0;
                    return '<span style="' + cellBase + 'background:#f5f5f5;color:' + (v > 0 ? '#666' : '#bbb') + ';">' + (blockGrandTotal > 0 ? ratio.toFixed(1) + '%' : '-') + '</span>';
                }).join('') +
                '</div>';

            // ---- Vol（Block数 × SPR）----
            html += sectionHeader('Vol（Block数 × SPR）');
            html += '<div style="' + cols + 'font-weight:bold;">' +
                '<span></span>' +
                '<span style="' + cellBase + 'background:#e8eaf6;color:#333;">Vol計</span>' +
                lengthHeader('#e8eaf6') +
                '</div>';

            keys.forEach(k => {
                const volRow = volMap[k] || {};

                html += '<div style="' + cols + '">' +
                    '<span style="' + nameCell + '">' + escapeHtml(ssdLabel(k)) + '</span>' +
                    '<span style="' + cellBase + 'font-weight:bold;color:#333;border:1px solid #eee;">' + Math.round(volRowTotals[k] || 0) + '</span>' +
                    lengths.map(l => {
                        const vol = volRow[l] || 0;
                        return '<span style="' + cellBase + 'background:' + (vol > 0 ? '#fff3e0' : '#fafafa') + ';color:' + (vol > 0 ? '#E64A19' : '#bbb') + ';">' + vol.toFixed(1) + '</span>';
                    }).join('') +
                    '</div>';
            });

            html += totalRow('合計', String(Math.round(volGrandTotal)), lengths.map(l => (volColTotals[l] || 0).toFixed(1)));

            html += '</div>';

            body.innerHTML = html;

            // パネル幅を表の幅に合わせる（ヘッダー分の最小幅は確保）
            if (panelEl) {
                const w = Math.max(300, gridWidth + 18);
                panelEl.style.width = w + 'px';
                panelEl.style.minWidth = w + 'px';
            }

            // Excelから複数セル貼り付け（TSV）
            const applyPastedTsv = (text, startKey, startLen) => {
                const rows = String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
                while (rows.length && rows[rows.length - 1].trim() === '') rows.pop();
                if (!rows.length) return false;

                const startKi = keys.indexOf(startKey);
                const startLi = lengths.indexOf(startLen);
                if (startKi < 0 || startLi < 0) return false;

                const values = getSprCalcLenSpr();
                rows.forEach((rowText, ri) => {
                    const ki = startKi + ri;
                    if (ki >= keys.length) return;
                    const k = keys[ki];
                    if (!values[k]) values[k] = {};
                    rowText.split('\t').forEach((cellRaw, ci) => {
                        const li = startLi + ci;
                        if (li >= lengths.length) return;
                        const l = lengths[li];
                        const cleaned = String(cellRaw).replace(/[,\s%]/g, '');
                        if (cleaned === '' || cleaned === '-') { delete values[k][l]; return; }
                        const v = Math.max(0, Math.round((Number(cleaned) || 0) * 10) / 10);
                        if (v > 0) values[k][l] = v; else delete values[k][l];
                    });
                });
                saveSprCalcLenSpr(values);
                renderSprCalcBody(body);
                return true;
            };

            // SPR入力
            body.querySelectorAll('.sprcalc-spr-cell').forEach(function (el) {
                el.addEventListener('paste', function (e) {
                    const cb = e.clipboardData || window.clipboardData;
                    const text = cb ? cb.getData('text') : '';
                    if (!text) return;
                    e.preventDefault();
                    applyPastedTsv(text, this.getAttribute('data-k'), this.getAttribute('data-l'));
                });

                el.addEventListener('change', function () {
                    const k = this.getAttribute('data-k');
                    const l = this.getAttribute('data-l');
                    const values = getSprCalcLenSpr();
                    if (!values[k]) values[k] = {};
                    const raw = String(this.value).trim();
                    if (raw === '') {
                        delete values[k][l];
                    } else {
                        const v = Math.max(0, Math.round((Number(raw) || 0) * 10) / 10);
                        if (v > 0) values[k][l] = v; else delete values[k][l];
                    }
                    saveSprCalcLenSpr(values);
                    renderSprCalcBody(body);
                });
            });

            body.querySelector('#sprcalc-clear')?.addEventListener('click', function () {
                saveSprCalcLenSpr({});
                renderSprCalcBody(body);
            });

            body.querySelector('#sprcalc-apply-toggle')?.addEventListener('click', function () {
                if (getSprCalcApply()) {
                    // OFF：ON直前の値へ戻す
                    saveSprCalcApply(false);
                    restoreMultipliersFromBackup();
                } else {
                    // ON：現在値を退避してから反映
                    saveSprCalcMultBackup(getSSDMultipliers());
                    saveSprCalcApply(true);
                }
                renderSprCalcBody(body);
            });

            applyDerivedSprToMultipliers();
        };

        // 算出SPR（Vol合計 ÷ Block数合計）を左パネルのSPRへ反映（0の行は変更しない）
        const applyDerivedSprToMultipliers = () => {
            if (!getSprCalcApply() || isApplyingDerivedSpr) return;
            isApplyingDerivedSpr = true;
            try {
                const { keys, lengths, map } = buildBlockMatrix(getSprCalcBasis());
                const sprMap = getSprCalcLenSpr();
                const mv = getSSDMultipliers();
                let changed = false;

                keys.forEach(k => {
                    const row = map[k] || {};
                    const sprRow = sprMap[k] || {};
                    let vol = 0, blocks = 0;
                    lengths.forEach(l => {
                        const b = row[l] || 0;
                        blocks += b;
                        vol += b * (sprRow[l] || 0);
                    });
                    if (blocks <= 0 || vol <= 0) return;

                    const v = Math.round((vol / blocks) * 10) / 10;
                    if (mv[k] !== v) { mv[k] = v; changed = true; }
                    const el = document.getElementById('mult-' + k);
                    if (el) el.value = v.toFixed(1);
                });

                if (changed) {
                    saveSSDMultipliers(mv);
                    refreshCycleValues();
                }
            } finally {
                isApplyingDerivedSpr = false;
            }
        };

        const restoreMultipliersFromBackup = () => {
            const backup = getSprCalcMultBackup();
            const mv = getSSDMultipliers();
            getActivePrimaryCycleKeys().forEach(k => {
                const v = Number(backup[k]);
                mv[k] = Number.isFinite(v) ? v : (mv[k] || 1);
                const el = document.getElementById('mult-' + k);
                if (el) el.value = (mv[k] || 0).toFixed(1);
            });
            saveSSDMultipliers(mv);
            refreshCycleValues();
        };

        // ActSPRシート（1行目: Length見出し / A列: Cycle名）を SPR設定に反映
        // 戻り値: 反映できたCycle数
        const applyActSprFromSheetJson = (json) => {
            if (!json || json.length < 2) return 0;

            const header = json[0] || [];
            const lenCols = [];
            let sprCol = -1;
            for (let c = 1; c < header.length; c++) {
                const raw = header[c];
                if (raw === undefined || raw === null || String(raw).trim() === '') continue;
                const label = String(raw).trim();
                if (label.toLowerCase() === 'spr') { sprCol = c; continue; }
                const n = Number(label.replace(/[hH時間]+$/, ''));
                if (Number.isFinite(n) && n > 0) lenCols.push({ col: c, len: String(n) });
            }
            if (!lenCols.length) return 0;
            if (sprCol < 0) sprCol = 9; // J列

            const values = getSprCalcLenSpr();
            const totals = getActSprTotal();
            let applied = 0;

            for (let r = 1; r < json.length; r++) {
                const row = json[r] || [];
                const key = resolveSSDKey(row[0]);
                if (!key) continue;

                values[key] = {};
                lenCols.forEach(lc => {
                    const raw = row[lc.col];
                    if (raw === undefined || raw === null) return;
                    const s = String(raw).replace(/[,\s%]/g, '');
                    if (s === '' || s === '-') return;
                    const v = Math.round((Number(s) || 0) * 10) / 10;
                    if (v > 0) values[key][lc.len] = v;
                });

                // SPR列（J列相当）
                const totalRaw = row[sprCol];
                const totalStr = (totalRaw === undefined || totalRaw === null) ? '' : String(totalRaw).replace(/[,\s%]/g, '');
                const totalNum = (totalStr === '' || totalStr === '-') ? 0 : Math.round((Number(totalStr) || 0) * 10) / 10;
                totals[key] = totalNum > 0 ? totalNum : 0;

                applied++;
            }

            if (!applied) return 0;
            saveSprCalcLenSpr(values);
            saveActSprTotal(totals);
            return applied;
        };

        // =====================================================
        // === 全UI描画
        // =====================================================
        const renderUIInternal = () => {
            // 同じidの要素が複数残っていても全て消す（二重表示防止）
            document.querySelectorAll('#dsp-main-box').forEach(el => el.remove());
            document.querySelectorAll('#dsp-spinner-style').forEach(el => el.remove());

            if (!document.getElementById('dsp-spinner-style')) {
                const style = document.createElement('style');
                style.id = 'dsp-spinner-style';
                style.textContent = 'input[id^="mult-"]::-webkit-inner-spin-button,input[id^="mult-"]::-webkit-outer-spin-button,input[id^="bogyo-spr-"]::-webkit-inner-spin-button,input[id^="bogyo-spr-"]::-webkit-outer-spin-button,input[id^="cvp-SSD_"]::-webkit-inner-spin-button,input[id^="cvp-SSD_"]::-webkit-outer-spin-button,.sprcalc-spr-cell::-webkit-inner-spin-button,.sprcalc-spr-cell::-webkit-outer-spin-button{-webkit-appearance:none;margin:0;}input[id^="soft-adj-"]::-webkit-inner-spin-button{margin:0 0 0 -4px;width:8px;transform:scaleX(.5);transform-origin:right center;}input[id^="mult-"],input[id^="bogyo-spr-"],input[id^="cvp-SSD_"],.sprcalc-spr-cell{-moz-appearance:textfield;}.sprcalc-spr-cell{margin:0!important;box-sizing:border-box!important;min-height:0!important;border:none!important;box-shadow:none!important;}.sprcalc-spr-cell:focus{outline:1px solid #FF8A65;outline-offset:-1px;}';
                document.head.appendChild(style);
            }

            const multipliers = getSSDMultipliers();
            const adjustments = getSSDAdjustments();
            const softAdjustments = getSSDSoftAdjustments();
            const overrides = getEffectiveC1C3Overrides();
            const pct = getSoftPct();
            const hardPct = getHardPct();
            const bogyoSprApplyOn = getBogyoSprApplyEnabled();
            const subtract = true;
            const { accepted: totalAccepted, required: totalRequired } = currentTotals;
            const bogyoSprDate = formatYMD(resolveBaseDateFromSelectedTab(getSelectedDateText()));
            const bogyoSprNode = getStationCodeFromSelectorTitle();
            const currentBogyoSprValues = getBogyoSprValues(bogyoSprDate, bogyoSprNode);
            const hasStandardParcel = currentTimeDataList.some(td =>
                String(td.serviceType || '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase() === 'standard parcel'
            );
            const sprInputGridColumns = hasStandardParcel
                ? '54px repeat(5,minmax(0,1fr)) 56px'
                : '54px repeat(4,minmax(0,1fr)) 56px';
            let sprInputRows = '';
            for (let si = 0; si < getActivePrimaryCycleKeys().length; si++) {
                const sk2 = getActivePrimaryCycleKeys()[si];
                sprInputRows +=
                    '<div style="display:grid;grid-template-columns:' + sprInputGridColumns + ';gap:4px;align-items:center;margin:4px 0;">' +
                    '<label style="font-size:11px;color:#555;font-weight:bold;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(ssdLabel(sk2)) + '</label>' +
                    '<input type="number" id="mult-' + sk2 + '" value="' + (multipliers[sk2] || 1).toFixed(1) + '" step="0.1" min="0" max="100"' +
                    ' style="width:100%;padding:4px;border:1px solid #ccc;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;" />' +
                    '<input type="number" id="bogyo-spr-van-' + sk2 + '" value="' + formatBogyoSprValue(currentBogyoSprValues[sk2]?.van) + '" step="0.01" min="0" max="100" placeholder="-"' +
                    ' style="width:100%;padding:4px;border:1px solid #90CAF9;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#1565C0;font-weight:bold;" />' +
                    '<input type="number" id="bogyo-spr-car-' + sk2 + '" value="' + formatBogyoSprValue(currentBogyoSprValues[sk2]?.car) + '" step="0.01" min="0" max="100" placeholder="-"' +
                    ' style="width:100%;padding:4px;border:1px solid #FFCC80;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#EF6C00;font-weight:bold;" />' +
                    (hasStandardParcel
                        ? '<input type="number" id="bogyo-spr-dsp-' + sk2 + '" value="' + formatBogyoSprValue(currentBogyoSprValues[sk2]?.dsp) + '" step="0.01" min="0" max="100" placeholder="-"' +
                        ' style="width:100%;padding:4px;border:1px solid #A5D6A7;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#2E7D32;font-weight:bold;" />'
                        : '') +
                    '<input type="number" id="adj-' + sk2 + '" value="' + (adjustments[sk2] || 0) + '" step="1" min="-999" max="999"' +
                    ' style="width:100%;padding:4px;border:2px solid #ffcdd2;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#f44336;font-weight:bold;" />' +
                    '<input type="number" id="soft-adj-' + sk2 + '" value="' + (softAdjustments[sk2] || 0) + '" step="1" min="-999" max="999"' +
                    ' style="width:100%;padding:4px 1px;border:1px solid #90CAF9;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#2196F3;font-weight:bold;" />' +
                    '</div>';
            }

            // ---- 中パネル：Cycle別行 ----
            let ssdRowsHtml = '';
            let totalReq = 0, totalAcc = 0, totalSoft = 0, totalHard = 0;

            for (let ci = 0; ci < getActiveCycleKeys().length; ci++) {
                const sk = getActiveCycleKeys()[ci];
                const d = currentSSDData[sk];
                const m = getCycleMultiplier(sk, multipliers);
                const adj = adjustments[sk] || 0;
                const softAdj = softAdjustments[sk] || 0;
                const baseAcc = getBaseAccepted(sk, d, overrides);
                const soft = calculateCycleSoft(sk, baseAcc, adj, m, pct, overrides, subtract, softAdj, currentSSDData, multipliers);
                const hard = Math.round(soft * (1 + hardPct / 100));

                totalReq += d.required;
                totalAcc += d.accepted;
                totalSoft += soft;
                totalHard += hard;

                ssdRowsHtml +=
                    '<div style="display:grid;grid-template-columns:80px 60px 70px 70px 70px;gap:6px;margin:3px 0;padding:8px;background:' + (sk === 'SSD_C1' || sk === 'SSD_C3' ? '#f0f8ff' : '#e3f2fd') + ';border-radius:3px;align-items:center;">' +
                    '<span style="font-weight:bold;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(ssdLabel(sk)) + '</span>' +
                    '<span style="color:#FF9800;font-weight:bold;text-align:center;">' + (sk === 'SSD_C1' || sk === 'SSD_C3' ? '-' : d.required) + '</span>' +
                    '<span id="cell-acc-' + sk + '" style="color:#4CAF50;font-weight:bold;text-align:center;">' + (sk === 'SSD_C1' || sk === 'SSD_C3' ? '-' : d.accepted + formatAdjustment(adj)) + '</span>' +
                    '<span id="cell-soft-' + sk + '" style="color:#2196F3;font-weight:bold;text-align:center;">' + soft + '</span>' +
                    '<span id="cell-hard-' + sk + '" style="color:#9C27B0;font-weight:bold;text-align:center;">' + hard + '</span>' +
                    '</div>';
            }

            ssdRowsHtml +=
                '<div style="display:grid;grid-template-columns:80px 60px 70px 70px 70px;gap:6px;margin:4px 0 3px;padding:8px;background:#fffde7;border-radius:3px;align-items:center;border-top:2px solid #fff176;">' +
                '<span style="font-weight:bold;font-size:11px;color:#333;">合計</span>' +
                '<span id="total-req" style="color:#FF9800;font-weight:bold;text-align:center;">' + totalReq + '</span>' +
                '<span id="total-acc" style="color:#4CAF50;font-weight:bold;text-align:center;">' + totalAcc + '</span>' +
                '<span id="total-soft" style="color:#2196F3;font-weight:bold;text-align:center;">' + totalSoft + '</span>' +
                '<span id="total-hard" style="color:#9C27B0;font-weight:bold;text-align:center;">' + totalHard + '</span>' +
                '</div>';

            // ---- 右パネル：開始時刻別 ----
            const adjustTimeData = getAdjustTimeDataList();
            const sortedTimeData = sortTimeDataForPanel(adjustTimeData);
            const allBsSheetRows = getBsSheetRows();
            const hasBsSheetData = allBsSheetRows.length > 0;
            // 赤色判定はBS全体の service_type × start_time × blocklength だけで照合する。
            const currentBsBlockKeys = new Set(allBsSheetRows.map(bsBlockKeyOf));

            const yardCapacity = getYardCapacity();
            // Yard capacity 超過判定でも使用する必須adjust（行ごと）
            const timeAdjKeyMap = buildTimeAdjKeyMap(adjustTimeData);

            // === 開始時刻別パネル描画 ===
            const buildTimePanelHtml = (showAdjust) => {
                // 再描画のたびに最新値を読む（トグルで入力値が消えないように）
                const timeAdjValues = getTimeReqAdjust();
                const adjustedRequiredByTime = {};
                const acceptedByTime = {};
                for (let ri = 0; ri < sortedTimeData.length; ri++) {
                    const td = sortedTimeData[ri];
                    const delta = normalizeTimeAdjDelta(timeAdjValues[timeAdjKeyMap.get(td)]);
                    const adjustedRequired = Math.max(0, Number(td.required || 0) + delta);
                    const key = td.timeMinutes;
                    adjustedRequiredByTime[key] = (adjustedRequiredByTime[key] || 0) + adjustedRequired;
                    acceptedByTime[key] = (acceptedByTime[key] || 0) + Number(td.accepted || 0);
                }
                const timeGridCols = showAdjust
                    ? '60px 44px 132px 40px 38px 38px 42px'
                    : '60px 44px 132px 40px 38px 38px';
                let timeRowsHtml = sortedTimeData.length === 0 ? '<div style="color:#666;padding:10px;">データなし</div>' : '';
                for (let ti = 0; ti < sortedTimeData.length; ti++) {
                    const td = sortedTimeData[ti];
                    const lengthText = (td.blockLength === '' || td.blockLength === undefined || td.blockLength === null) ? '-' : td.blockLength;
                    const requiredTotal = adjustedRequiredByTime[td.timeMinutes] || 0;
                    const acceptedTotal = acceptedByTime[td.timeMinutes] || 0;
                    const isOver = requiredTotal > yardCapacity || acceptedTotal > yardCapacity;
                    const rowStyle = isOver
                        ? 'background:#ffebee;border-left:3px solid #f44336;'
                        : 'background:#f5f5f5;';
                    const cycleLabel = td.ssdGroup ? ssdLabel(td.ssdGroup) : '-';
                    const timeText24 = minutesToHHMM(td.timeMinutes);
                    const adjRowKey = timeAdjKeyMap.get(td) || '';
                    const adjRowVal = timeAdjValues[adjRowKey] || 0;
                    const isMissingFromBs = hasBsSheetData && !td.isBsOnly && !currentBsBlockKeys.has(bsBlockKeyOf(td));
                    const adjInputBg = isMissingFromBs ? '#ffebee' : (adjRowVal !== 0 ? '#fffde7' : '#fff');
                    const adjInputBorder = isMissingFromBs ? '#ef9a9a' : '#90CAF9';
                    timeRowsHtml +=
                        '<div style="display:grid;grid-template-columns:' + timeGridCols + ';gap:6px;margin:3px 0;padding:6px 8px;' + rowStyle + 'border-radius:3px;align-items:center;">' +
                        '<span style="font-size:10px;font-weight:bold;color:#1565C0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(cycleLabel) + '</span>' +
                        '<span style="font-weight:bold;font-size:11px;white-space:nowrap;">' + timeText24 + '</span>' +
                        '<span style="font-size:10px;color:#666;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + getShortServiceType(td.serviceType) + '</span>' +
                        '<span style="color:#795548;font-weight:bold;text-align:center;font-size:11px;">' + lengthText + '</span>' +
                        '<span style="color:#FF9800;font-weight:bold;text-align:center;">' + td.required + '</span>' +
                        '<span style="color:#4CAF50;font-weight:bold;text-align:center;">' + td.accepted + '</span>' +
                        (showAdjust
                            ? '<input type="number" class="dsp-time-adj" data-key="' + escapeHtml(adjRowKey) + '" data-missing-bs="' + (isMissingFromBs ? '1' : '0') + '"' +
                            ' value="' + (adjRowVal ? adjRowVal : '') + '" step="1" min="-999" max="999" placeholder="±0"' +
                            ' style="width:100%;padding:2px;border:1px solid ' + adjInputBorder + ';background:' + adjInputBg + ';border-radius:3px;text-align:center;font-size:10px;box-sizing:border-box;color:#2196F3;font-weight:bold;" />'
                            : '') +
                        '</div>';
                }

                const clearBtnHtml = showAdjust
                    ? '<button id="time-adj-clear" style="margin-left:8px;padding:1px 6px;background:#fff;border:1px solid #ccc;border-radius:3px;font-size:9px;font-weight:bold;color:#666;cursor:pointer;line-height:normal;vertical-align:middle;white-space:nowrap;">Adjustクリア</button>'
                    : '';
                const csvBtnHtml = showAdjust
                    ? '<button id="time-adj-csv" title="必須とAdjustの合計値をCSV出力" style="margin-left:8px;padding:1px 6px;background:#fff3e0;border:1px solid #ffb74d;border-radius:3px;font-size:9px;font-weight:bold;color:#ef6c00;cursor:pointer;line-height:normal;vertical-align:middle;white-space:nowrap;">必須+Adjust分CSV</button>'
                    : '';
                const additionalCsvBtnHtml = showAdjust
                    ? '<button id="time-adj-add-csv" title="正のAdjust分だけをCSV出力" style="margin-left:4px;padding:1px 6px;background:#e3f2fd;border:1px solid #90caf9;border-radius:3px;font-size:9px;font-weight:bold;color:#1565c0;cursor:pointer;line-height:normal;vertical-align:middle;white-space:nowrap;">Adjust分CSV</button>'
                    : '';
                const settingsBtnHtml = '<button id="dsp-settings-btn" style="margin-left:auto;margin-right:64px;padding:1px 6px;background:#f1f8e9;border:1px solid #a5d6a7;border-radius:4px;font-size:9px;font-weight:bold;cursor:pointer;color:#2e7d32;line-height:normal;vertical-align:middle;white-space:nowrap;">Cycle設定</button>';

                // 見出し行とヘッダ行は sticky で固定（データ行だけがスクロールする）
                return '<div style="position:sticky;top:0;z-index:1;background:#fff;padding-top:6px;padding-bottom:2px;">' +
                    sectionTitle('<span style="white-space:nowrap;">開始時刻別</span>' + clearBtnHtml + csvBtnHtml + additionalCsvBtnHtml + settingsBtnHtml, '#4CAF50') +
                    '<div style="display:grid;grid-template-columns:' + timeGridCols + ';gap:6px;padding:3px 8px;font-weight:bold;color:#666;font-size:10px;">' +
                    '<span>Cycle</span><span>開始時刻</span><span>サービスタイプ</span><span style="text-align:center;">Length</span><span style="text-align:center;">必須</span><span style="text-align:center;">受諾</span>' +
                    (showAdjust ? '<span style="text-align:center;">Adjust</span>' : '') +
                    '</div>' +
                    '</div>' +
                    timeRowsHtml;
            };
            // === /開始時刻別パネル描画 ===

            // ---- サマリー ----
            const diff = totalAccepted - totalRequired;
            const diffColor = diff >= 0 ? '#4CAF50' : '#f44336';

            // Fill Rate = 受諾済み / 必須合計
            const fillRate = totalRequired > 0 ? (totalAccepted / totalRequired) * 100 : null;
            const fillRateText = fillRate === null ? '-' : fillRate.toFixed(1) + '%';
            const fillRateColor = fillRate === null ? '#9e9e9e' : (fillRate >= 100 ? '#4CAF50' : (fillRate >= 90 ? '#F57C00' : '#f44336'));

            // ---- Van / Car 比率（AmFlex Kei Van : AmFlex Kei Car Sml）----
            const { vanReq, vanAcc, carReq, carAcc } = calcVanCarCounts(currentTimeDataList);
            const vcReqTotal = vanReq + carReq;
            const vcAccTotal = vanAcc + carAcc;
            const ratioText = (v, t) => (t > 0 ? (v / t * 100).toFixed(1) + '%' : '-');
            const vanCarHtml =
                '<div style="display:grid;grid-template-columns:1fr auto;align-items:center;margin:4px 0;">' +
                '<span style="font-size:11px;color:#666;">必須 Van <strong style="color:#1565C0;">' + ratioText(vanReq, vcReqTotal) + '</strong> / Car <strong style="color:#EF6C00;">' + ratioText(carReq, vcReqTotal) + '</strong></span>' +
                '<span style="font-size:11px;color:#666;">受諾 Van <strong style="color:#1565C0;">' + ratioText(vanAcc, vcAccTotal) + '</strong> / Car <strong style="color:#EF6C00;">' + ratioText(carAcc, vcAccTotal) + '</strong></span>' +
                '</div>';

            const softTotals = calcSoftTotals();
            const pctLabelText = pct === 0 ? '' : ' ' + (pct > 0 ? '+' : '') + pct + '%';
            const pctLabelColor = pct > 0 ? '#2196F3' : '#f44336';

            // ---- 左パネル：CVP入力フィールド (4項目) ----
            const cvpApplyOn = getCvpApplyEnabled();
            const cvpCycleEnabled = getCvpCycleEnabled();
            const cvpCycleCellHtml = (key) => {
                const on = cvpCycleEnabled[key] !== false;
                return '<div style="display:grid;grid-template-columns:28px 1fr;gap:8px;align-items:center;">' +
                    '<button type="button" class="cvp-cycle-toggle" data-cycle="' + key + '" style="' + cvpCycleBtnStyle(on) + '">' + (on ? 'ON' : 'OFF') + '</button>' +
                    '<label style="font-size:9px;color:#555;font-weight:bold;text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(ssdLabel(key)) + '</label>' +
                    '</div>';
            };
            const storedOv = getC1C3Overrides();
            const valC1_1 = storedOv['SSD_C1_1'] || 0;
            const valC1_1B = storedOv['SSD_C1_1B'] || 0;
            const valC3_3B = storedOv['SSD_C3_3B'] || 0;
            const valC3_4 = storedOv['SSD_C3_4'] || 0;
            const cvpBuf1 = storedOv['CVP_BUF_1'] || 0;
            const cvpBuf1B = storedOv['CVP_BUF_1B'] || 0;
            const cvpBuf3B = storedOv['CVP_BUF_3B'] || 0;
            const cvpBuf4 = storedOv['CVP_BUF_4'] || 0;
            // 合算値をoverridesに反映
            overrides['SSD_C1'] = valC1_1 + valC1_1B;
            overrides['SSD_C3'] = valC3_3B + valC3_4;
            const c1c3InputHtml =
                '<div style="display:grid;grid-template-columns:76px 1fr 1fr;gap:2px 4px;align-items:center;">' +
                '<button id="cvp-apply-toggle" style="' + cvpApplyBtnStyle(cvpApplyOn) + '">' + cvpApplyBtnText(cvpApplyOn) + '</button>' +
                '<span style="text-align:center;font-size:9px;color:#9C27B0;font-weight:bold;">CVP</span>' +
                '<span style="text-align:center;font-size:9px;color:#f44336;font-weight:bold;">Buffer</span>' +
                cvpCycleCellHtml('SSD_1') +
                '<input type="number" id="cvp-SSD_C1_1" value="' + valC1_1 + '" step="1" min="0" max="9999"' +
                ' style="width:100%;padding:4px;border:2px solid #CE93D8;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#9C27B0;font-weight:bold;" />' +
                '<input type="number" id="cvp-buf-1" value="' + cvpBuf1 + '" step="1" min="-999" max="999"' +
                ' style="width:100%;padding:4px;border:2px solid #ffcdd2;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#f44336;font-weight:bold;" />' +
                cvpCycleCellHtml('SSD_1_B') +
                '<input type="number" id="cvp-SSD_C1_1B" value="' + valC1_1B + '" step="1" min="0" max="9999"' +
                ' style="width:100%;padding:4px;border:2px solid #CE93D8;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#9C27B0;font-weight:bold;" />' +
                '<input type="number" id="cvp-buf-1b" value="' + cvpBuf1B + '" step="1" min="-999" max="999"' +
                ' style="width:100%;padding:4px;border:2px solid #ffcdd2;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#f44336;font-weight:bold;" />' +
                cvpCycleCellHtml('SSD_3_B') +
                '<input type="number" id="cvp-SSD_C3_3B" value="' + valC3_3B + '" step="1" min="0" max="9999"' +
                ' style="width:100%;padding:4px;border:2px solid #CE93D8;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#9C27B0;font-weight:bold;" />' +
                '<input type="number" id="cvp-buf-3b" value="' + cvpBuf3B + '" step="1" min="-999" max="999"' +
                ' style="width:100%;padding:4px;border:2px solid #ffcdd2;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#f44336;font-weight:bold;" />' +
                cvpCycleCellHtml('SSD_4') +
                '<input type="number" id="cvp-SSD_C3_4" value="' + valC3_4 + '" step="1" min="0" max="9999"' +
                ' style="width:100%;padding:4px;border:2px solid #CE93D8;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#9C27B0;font-weight:bold;" />' +
                '<input type="number" id="cvp-buf-4" value="' + cvpBuf4 + '" step="1" min="-999" max="999"' +
                ' style="width:100%;padding:4px;border:2px solid #ffcdd2;border-radius:4px;text-align:center;font-size:12px;box-sizing:border-box;color:#f44336;font-weight:bold;" />' +
                '</div>';

            // ---- DOM組み立て ----
            const box = document.createElement('div');
            box.id = 'dsp-main-box';
            // align-items:stretch で各パネルの高さを最も高いパネルに揃える（境界線も揃う）
            box.style.cssText = 'position:fixed;bottom:20px;right:5px;display:flex;align-items:stretch;background:#fff;border:2px solid #4CAF50;border-radius:8px;box-shadow:0 2px 10px rgba(0,0,0,0.1);z-index:9999;font-size:12px;';

            // 左パネル
            const leftPanel = document.createElement('div');
            leftPanel.style.cssText = 'width:' + (hasStandardParcel ? 398 : 343) + 'px;min-width:' + (hasStandardParcel ? 398 : 343) + 'px;padding:6px 8px;border-right:2px solid #e3f2fd;max-height:600px;overflow-y:auto;overflow-x:hidden;box-sizing:border-box;';
            leftPanel.innerHTML =
                '<div style="display:flex;align-items:baseline;justify-content:center;gap:8px;margin-bottom:8px;padding:12px 0 14px;border-bottom:2px solid #e3f2fd;">' +
                '<span style="font-size:22px;font-weight:bold;color:#333;">' + formatSelectedDateLabel() + '</span>' +
                '<span id="dsp-last-calc-time" style="font-size:11px;color:#999;">' + lastCalculatedTime + '</span>' +
                '</div>' +
                '<div style="display:grid;grid-template-columns:' + sprInputGridColumns + ';gap:4px;margin-bottom:6px;padding:0 2px;font-size:11px;color:#999;font-weight:bold;">' +
                '<span></span><span style="text-align:center;">SPR</span><span style="text-align:center;color:#1565C0;">Van</span><span style="text-align:center;color:#EF6C00;">Car</span>' +
                (hasStandardParcel ? '<span style="text-align:center;color:#2E7D32;">DSP</span>' : '') +
                '<span style="text-align:center;color:#f44336;">Buffer</span><span style="text-align:center;color:#2196F3;">Adjust</span>' +
                '</div>' +
                sprInputRows +
                '<div style="margin-top:8px;display:grid;grid-template-columns:' + sprInputGridColumns + ';gap:4px;align-items:center;">' +
                '<button id="spr-file-btn" style="grid-column:1/3;width:100%;height:24px;padding:0 2px;background:#9e9e9e;color:white;border:none;border-radius:4px;cursor:pointer;font-size:9px;font-weight:bold;box-sizing:border-box;line-height:24px;">SPR/CVP参照</button>' +
                '<button id="bogyo-spr-btn" type="button" style="grid-column:3/' + (hasStandardParcel ? 6 : 5) + ';width:100%;height:24px;padding:0 2px;transform:translateX(4px);background:#4CAF50;color:white;border:none;border-radius:4px;cursor:pointer;font-size:9px;font-weight:bold;box-sizing:border-box;line-height:24px;">BOGYO参照</button>' +
                '<button id="adj-reset-btn" style="width:100%;height:24px;padding:0 2px;transform:translateX(4px);background:#ff8a80;color:white;border:none;border-radius:4px;cursor:pointer;font-size:8px;font-weight:bold;box-sizing:border-box;line-height:11px;display:flex;align-items:center;justify-content:center;text-align:center;">Buffer<br>リセット</button>' +
                '<button id="soft-adj-reset-btn" style="width:100%;height:24px;padding:0 2px;transform:translateX(4px);background:#64b5f6;color:white;border:none;border-radius:4px;cursor:pointer;font-size:8px;font-weight:bold;box-sizing:border-box;line-height:11px;display:flex;align-items:center;justify-content:center;text-align:center;">Adjust<br>リセット</button>' +
                '</div>' +

                (isEightSectorMode() ? '' : '<div style="margin-top:8px;padding-top:4px;border-top:2px solid #e3f2fd;">' + c1c3InputHtml + '</div>') +
                '<div style="margin-top:8px;padding-top:4px;border-top:2px solid #e3f2fd;">' +
                '<div style="display:grid;grid-template-columns:1fr 64px auto auto;gap:8px;align-items:end;">' +
                '<button id="spr-calc-btn" style="height:31px;padding:0 4px;background:#00897B;color:white;border:none;border-radius:4px;cursor:pointer;font-size:11px;font-weight:bold;box-sizing:border-box;line-height:1;white-space:nowrap;">SPR算出</button>' +
                '<button id="bogyo-spr-apply-toggle" type="button" aria-pressed="' + (bogyoSprApplyOn ? 'true' : 'false') + '"' +
                ' style="width:64px;height:31px;padding:0 3px;background:' + (bogyoSprApplyOn ? '#43A047' : '#EF5350') + ';color:white;border:none;border-radius:4px;cursor:pointer;font-size:8px;font-weight:bold;box-sizing:border-box;line-height:11px;text-align:center;">BOGYO SPR<br>' + (bogyoSprApplyOn ? 'ON' : 'OFF') + '</button>' +
                '<div style="text-align:left;">' +
                '<div style="font-weight:bold;color:#2196F3;font-size:13px;margin-bottom:6px;">全Soft調整</div>' +
                '<div style="display:flex;align-items:center;gap:6px;">' +
                '<input type="number" id="soft-pct-input" value="' + pct + '" step="1" min="-100" max="200"' +
                ' style="width:60px;padding:5px;border:2px solid #2196F3;border-radius:4px;text-align:center;font-size:14px;font-weight:bold;box-sizing:border-box;" />' +
                '<span style="font-size:14px;font-weight:bold;color:#555;">%</span>' +
                '</div>' +
                '</div>' +
                '<div style="text-align:left;">' +
                '<div style="font-weight:bold;color:#9C27B0;font-size:13px;margin-bottom:6px;">Hard調整</div>' +
                '<div style="display:flex;align-items:center;gap:6px;">' +
                '<input type="number" id="hard-pct-input" value="' + getHardPct() + '" step="1" min="0" max="500"' +
                ' style="width:60px;padding:5px;border:2px solid #9C27B0;border-radius:4px;text-align:center;font-size:14px;font-weight:bold;box-sizing:border-box;" />' +
                '<span style="font-size:14px;font-weight:bold;color:#9C27B0;">%</span>' +
                '</div>' +
                '</div>' +
                '</div>' +
                '</div>';

            // 中パネル
            const midPanel = document.createElement('div');
            midPanel.style.cssText = 'width:390px;min-width:390px;padding:6px 8px;border-right:2px solid #e3f2fd;max-height:600px;overflow-y:auto;overflow-x:hidden;box-sizing:border-box;';
            midPanel.innerHTML =
                '<div style="background:#e8f5e9;padding:8px 10px;border-radius:5px;margin-bottom:10px;">' +
                '<div style="display:grid;grid-template-columns:1fr auto;align-items:center;margin:4px 0;">' +
                '<span>必須合計: <strong style="color:#F57C00;">' + totalRequired + '</strong></span>' +
                '<span style="font-size:11px;color:#666;">Soft: <strong id="summary-soft-req" style="color:#2196F3;">' + softTotals.fromRequired + '</strong></span>' +
                '</div>' +
                '<div style="display:grid;grid-template-columns:1fr auto;align-items:center;margin:4px 0;">' +
                '<span>受諾済み: <strong style="color:#2e7d32;">' + totalAccepted + '</strong>' +
                '<span style="margin-left:8px;font-size:11px;color:#666;">Fill Rate: <strong style="color:' + fillRateColor + ';">' + fillRateText + '</strong></span>' +
                '</span>' +
                '<span style="font-size:11px;color:#666;">Soft: <strong id="summary-soft-acc" style="color:#2196F3;">' + softTotals.fromAccepted + '</strong></span>' +
                '</div>' +
                vanCarHtml +
                '<div style="display:grid;grid-template-columns:1fr auto;align-items:center;margin:4px 0;padding-top:5px;border-top:1px solid #c8e6c9;">' +
                '<span>Gap: <strong style="color:' + diffColor + ';">' + (diff >= 0 ? '+' : '') + diff + '</strong></span>' +
                '<span style="font-size:11px;color:#666;">Soft Gap: <strong id="summary-soft-gap" style="color:' + (softTotals.fromAccepted - softTotals.fromRequired >= 0 ? '#4CAF50' : '#f44336') + ';">' + (softTotals.fromAccepted - softTotals.fromRequired >= 0 ? '+' : '') + (softTotals.fromAccepted - softTotals.fromRequired) + '</strong></span>' +
                '</div>' +
                '</div>' +
                '<div style="display:grid;grid-template-columns:80px 60px 70px 70px 70px;gap:6px;margin-bottom:5px;padding:3px 5px;font-weight:bold;color:#666;font-size:10px;">' +
                '<span>Cycle</span><span style="text-align:center;">必須</span>' +
                '<span style="text-align:center;">受諾</span>' +
                '<span style="text-align:center;">Soft<span id="pct-label" style="font-size:9px;color:' + pctLabelColor + ';">' + pctLabelText + '</span></span>' +
                '<span style="text-align:center;">Hard</span>' +
                '</div>' +
                ssdRowsHtml +
                '<div style="padding-top:10px;border-top:1px solid #ddd;display:flex;gap:6px;">' +
                '<button id="dl-btn" style="flex:5;padding:5px;background:#4CAF50;color:white;border:none;border-radius:5px;cursor:pointer;font-size:12px;font-weight:bold;">BOGYO CapSet</button>' +
                '<button id="dl-fill-btn" style="flex:1;padding:5px;background:#FF9800;color:white;border:none;border-radius:5px;cursor:pointer;font-size:11px;font-weight:bold;white-space:nowrap;">Fill</button>' +
                '<button id="dl-1d-btn" style="flex:1;padding:5px;background:#1E88E5;color:white;border:none;border-radius:5px;cursor:pointer;font-size:11px;font-weight:bold;white-space:nowrap;">1D</button>' +
                '<button id="dl-future-req-btn" style="flex:1;padding:5px;background:#1E88E5;color:white;border:none;border-radius:5px;cursor:pointer;font-size:11px;font-weight:bold;white-space:nowrap;">1W</button>' +
                '</div>';

            // 右パネル
            const rightPanel = document.createElement('div');
            // 上部 6px の padding は sticky ラッパー側に持たせる（固定部の上に行が透けないようにする）
            // width は renderTimePanel() が Adjust 列の有無に合わせて設定する
            // rightPanel を独立したスタッキングコンテキストにし、sticky ヘッダの z-index を右パネル内に閉じ込める
            rightPanel.style.cssText = 'position:relative;z-index:0;padding:0 8px 6px;overflow-y:auto;overflow-x:hidden;box-sizing:border-box;';

            // 開始時刻別の必須 adjust
            const bindTimePanelEvents = function () {
                rightPanel.querySelectorAll('.dsp-time-adj').forEach(function (el) {
                    el.addEventListener('input', function () {
                        if (this.getAttribute('data-missing-bs') === '1') {
                            this.style.background = '#ffebee';
                            return;
                        }
                        const raw = String(this.value).trim();
                        const value = raw === '' ? 0 : Number(raw);
                        this.style.background = Number.isFinite(value) && value !== 0 ? '#fffde7' : '#fff';
                    });
                    el.addEventListener('change', function () {
                        const key = this.getAttribute('data-key');
                        if (!key) return;
                        const scrollTop = rightPanel.scrollTop;
                        const values = getTimeReqAdjust();
                        const raw = String(this.value).trim();
                        const v = raw === '' ? 0 : normalizeTimeAdjDelta(raw);
                        if (v === 0) {
                            delete values[key];
                            this.value = '';
                        } else {
                            values[key] = v;
                            this.value = String(v);
                        }
                        saveTimeReqAdjust(values);
                        renderTimePanel(scrollTop);
                        renderSprCalcBody();
                    });
                });

                rightPanel.querySelector('#time-adj-clear')?.addEventListener('click', function () {
                    const scrollTop = rightPanel.scrollTop;
                    saveTimeReqAdjust({});
                    renderTimePanel(scrollTop);
                    renderSprCalcBody();
                });

                rightPanel.querySelector('#time-adj-csv')?.addEventListener('click', downloadCvpAdjustCsv);
                rightPanel.querySelector('#time-adj-add-csv')?.addEventListener('click', downloadCvpAdditionalCsv);

                rightPanel.querySelector('#dsp-settings-btn')?.addEventListener('click', function (e) {
                    e.stopPropagation();
                    openTimeRangeSettings();
                });
            };

            // Adjust 列（+ Adjustクリア）は SPR算出パネルが開いているときだけ出力する
            const renderTimePanel = function (scrollTop) {
                const showAdjust = getSprCalcPanelOpen();
                rightPanel.innerHTML = buildTimePanelHtml(showAdjust);
                const w = showAdjust ? 470 : 420;
                rightPanel.style.width = w + 'px';
                rightPanel.style.minWidth = w + 'px';
                bindTimePanelEvents();
                if (Number.isFinite(scrollTop)) rightPanel.scrollTop = scrollTop;
            };
            renderTimePanel();

            // SPR算出パネル（左パネルの左側 / 算出ロジックは今後実装）
            const sprCalcPanel = document.createElement('div');
            sprCalcPanel.id = 'dsp-spr-calc-panel';
            const sprBasis = getSprCalcBasis();
            // width は renderSprCalcBody() が表の幅に合わせて上書きする
            sprCalcPanel.style.cssText = 'width:600px;min-width:600px;padding:6px 8px;border-right:2px solid #e3f2fd;max-height:600px;overflow-y:auto;overflow-x:hidden;box-sizing:border-box;';
            sprCalcPanel.innerHTML =
                '<div style="position:sticky;top:-6px;z-index:3;display:flex;align-items:center;justify-content:space-between;margin:0 -8px 6px;padding:6px 8px 4px;background:#fff;border-bottom:2px solid #e0f2f1;">' +
                '<span style="font-weight:bold;color:#00897B;font-size:13px;">SPR算出</span>' +
                '<div style="display:flex;align-items:center;gap:8px;">' +
                '<label style="font-size:10px;color:#555;cursor:pointer;white-space:nowrap;"><input type="radio" name="spr-calc-basis" value="required"' + (sprBasis === 'required' ? ' checked' : '') + ' style="vertical-align:middle;margin:0 2px 0 0;" />必須</label>' +
                '<label style="font-size:10px;color:#555;cursor:pointer;white-space:nowrap;"><input type="radio" name="spr-calc-basis" value="accepted"' + (sprBasis === 'accepted' ? ' checked' : '') + ' style="vertical-align:middle;margin:0 2px 0 0;" />受諾</label>' +
                '<button id="spr-calc-close" style="background:none;border:none;font-size:16px;color:#999;cursor:pointer;line-height:1;padding:0 2px;">×</button>' +
                '</div>' +
                '</div>' +
                '<div id="spr-calc-body"></div>';

            box.appendChild(sprCalcPanel);
            box.appendChild(leftPanel);
            box.appendChild(midPanel);
            box.appendChild(rightPanel);

            const sprCalcBody = sprCalcPanel.querySelector('#spr-calc-body');

            let sprCalcOpen = getSprCalcPanelOpen();
            const applySprCalcVisibility = () => { sprCalcPanel.style.display = sprCalcOpen ? '' : 'none'; };
            applySprCalcVisibility();

            const setSprCalcOpen = (open) => {
                sprCalcOpen = !!open;
                saveSprCalcPanelOpen(sprCalcOpen);
                applySprCalcVisibility();
                renderTimePanel();
            };

            leftPanel.querySelector('#spr-calc-btn')?.addEventListener('click', function () {
                setSprCalcOpen(!sprCalcOpen);
            });
            leftPanel.querySelector('#bogyo-spr-apply-toggle')?.addEventListener('click', function () {
                const next = !getBogyoSprApplyEnabled();
                saveBogyoSprApplyEnabled(next);
                this.setAttribute('aria-pressed', next ? 'true' : 'false');
                this.innerHTML = 'BOGYO SPR<br>' + (next ? 'ON' : 'OFF');
                this.style.background = next ? '#43A047' : '#EF5350';
                refreshCycleValues();
            });
            sprCalcPanel.querySelector('#spr-calc-close')?.addEventListener('click', function () {
                setSprCalcOpen(false);
            });
            sprCalcPanel.querySelectorAll('input[name="spr-calc-basis"]').forEach(function (radio) {
                radio.addEventListener('change', function () {
                    if (!this.checked) return;
                    saveSprCalcBasis(this.value);
                    renderSprCalcBody(sprCalcBody);
                });
            });

            renderSprCalcBody(sprCalcBody);

            leftPanel.querySelector('#cvp-apply-toggle')?.addEventListener('click', function () {
                const next = !getCvpApplyEnabled();
                saveCvpApplyEnabled(next);
                this.textContent = cvpApplyBtnText(next);
                this.style.cssText = cvpApplyBtnStyle(next);
                refreshCycleValues();
            });
            leftPanel.querySelectorAll('.cvp-cycle-toggle').forEach(function (button) {
                button.addEventListener('click', function () {
                    const cycle = this.dataset.cycle;
                    if (!CVP_CYCLE_KEYS.includes(cycle)) return;
                    const enabled = getCvpCycleEnabled();
                    enabled[cycle] = !enabled[cycle];
                    saveCvpCycleEnabled(enabled);
                    this.textContent = enabled[cycle] ? 'ON' : 'OFF';
                    this.style.cssText = cvpCycleBtnStyle(enabled[cycle]);
                    refreshCycleValues();
                });
            });

            // 右上に全体表示/非表示ボタン
            const toggleBtn = document.createElement('button');
            toggleBtn.id = 'dsp-toggle-btn';
            toggleBtn.textContent = '×';
            toggleBtn.style.cssText = 'position:absolute;top:8px;right:8px;display:flex;align-items:center;justify-content:center;min-width:24px;height:20px;padding:0;background:none;border:none;font-size:14px;cursor:pointer;color:#999;font-weight:bold;line-height:20px;box-sizing:border-box;z-index:1;';
            box.style.position = 'fixed';
            box.appendChild(toggleBtn);

            // ×ボタンの左隣にバージョン表示
            const versionLabel = document.createElement('span');
            versionLabel.id = 'dsp-version-label';
            versionLabel.textContent = 'v' + SCRIPT_VERSION;
            versionLabel.style.cssText = 'position:absolute;top:8px;right:36px;display:flex;align-items:center;height:20px;font-size:12px;color:#999;font-weight:bold;line-height:20px;z-index:1;pointer-events:none;';
            box.appendChild(versionLabel);

            document.body.appendChild(box);

            var isHidden = false;
            var hideUI = function () {
                sprCalcPanel.style.display = 'none';
                leftPanel.style.display = 'none';
                midPanel.style.display = 'none';
                rightPanel.style.display = 'none';
                box.style.border = 'none';
                box.style.boxShadow = 'none';
                box.style.background = 'transparent';
                box.style.bottom = 'auto';
                box.style.top = '10px';
                toggleBtn.textContent = 'Cap計算';
                toggleBtn.style.fontSize = '12px';
                toggleBtn.style.height = 'auto';
                toggleBtn.style.lineHeight = 'normal';
                toggleBtn.style.color = '#4CAF50';
                toggleBtn.style.padding = '6px 30px';
                toggleBtn.style.background = '#e8f5e9';
                toggleBtn.style.borderRadius = '4px';
                toggleBtn.style.border = '1px solid #4CAF50';
                toggleBtn.style.whiteSpace = 'nowrap';
                versionLabel.style.display = 'none';
                isHidden = true;
            };
            var showUI = function () {
                applySprCalcVisibility();
                leftPanel.style.display = '';
                midPanel.style.display = '';
                rightPanel.style.display = '';
                box.style.border = '2px solid #4CAF50';
                box.style.boxShadow = '0 2px 10px rgba(0,0,0,0.1)';
                box.style.background = '#fff';
                box.style.top = 'auto';
                box.style.bottom = '20px';
                toggleBtn.textContent = '×';
                toggleBtn.style.fontSize = '14px';
                toggleBtn.style.height = '20px';
                toggleBtn.style.lineHeight = '20px';
                toggleBtn.style.color = '#999';
                toggleBtn.style.padding = '0';
                toggleBtn.style.background = 'none';
                toggleBtn.style.borderRadius = '0';
                toggleBtn.style.border = 'none';
                toggleBtn.style.whiteSpace = '';
                versionLabel.style.display = '';
                isHidden = false;
            };
            toggleBtn.addEventListener('click', function () {
                if (isHidden) { showUI(); } else { hideUI(); }
            });

            // 左パネル・中パネルの「本来の高さ」を基準に、右パネル / SPR算出パネルの高さを合わせる。
            // box は align-items:stretch なので、そのまま offsetHeight を測ると
            // 一番高いパネル（＝右パネル）に引き伸ばされた値になり、左・中パネルの下に余白ができる。
            // いったん align-items:flex-start にして、引き伸ばされる前の高さを測ってから適用する。
            var syncPanelHeights = function () {
                if (isHidden) return;

                // 前回適用した高さを解除してから素の高さを測る
                rightPanel.style.height = '';
                rightPanel.style.maxHeight = '';
                sprCalcPanel.style.height = '';
                sprCalcPanel.style.maxHeight = '';

                const prevAlign = box.style.alignItems;
                box.style.alignItems = 'flex-start';
                // leftPanel / midPanel は max-height:600px なので、ここでは min(内容, 600) が取れる
                const base = Math.max(leftPanel.offsetHeight, midPanel.offsetHeight);
                box.style.alignItems = prevAlign || 'stretch';

                if (base > 0) {
                    rightPanel.style.height = base + 'px';
                    rightPanel.style.maxHeight = base + 'px';
                    sprCalcPanel.style.height = base + 'px';
                    sprCalcPanel.style.maxHeight = base + 'px';
                }
            };

            setTimeout(syncPanelHeights, 0);

            // ---- イベント登録 ----
            getActivePrimaryCycleKeys().forEach(function (ssd) {
                const multEl = document.getElementById('mult-' + ssd);
                const adjEl = document.getElementById('adj-' + ssd);
                const softAdjEl = document.getElementById('soft-adj-' + ssd);

                if (multEl) {
                    multEl.addEventListener('change', function () {
                        const mv = getSSDMultipliers();
                        mv[ssd] = Math.round((+this.value || 1) * 10) / 10;
                        this.value = mv[ssd].toFixed(1);
                        saveSSDMultipliers(mv);
                        refreshCycleValues();
                        if (!getSprCalcApply()) renderSprCalcBody();
                    });
                }

                if (adjEl) {
                    adjEl.addEventListener('change', function () {
                        const av = getSSDAdjustments();
                        av[ssd] = +this.value || 0;
                        saveSSDAdjustments(av);
                        refreshCycleValues();
                    });
                }

                if (softAdjEl) {
                    softAdjEl.addEventListener('change', function () {
                        const av = getSSDSoftAdjustments();
                        av[ssd] = +this.value || 0;
                        saveSSDSoftAdjustments(av);
                        refreshCycleValues();
                    });
                }
            });

            var actSprMessage = '';
            var bsSheetMessage = '';

            var processSPRExcelData = function (data, showAlert) {
                try {
                    var arr = new Uint8Array(data);
                    var wb = XLSX.read(arr, { type: 'array' });
                    var ws = wb.Sheets[wb.SheetNames[0]];
                    var json = XLSX.utils.sheet_to_json(ws, { header: 1 });
                    if (!json || json.length < 7) {
                        if (showAlert) alert('Excelの行数が不足しています（7行以上必要）');
                        return;
                    }
                    // キャッシュに保存
                    try { localStorage.setItem('dsp-spr-excel-cache', JSON.stringify(json)); } catch (e2) { }

                    // ActSPRシート → SPR設定（Lengthごと）
                    actSprMessage = '';
                    var actName = null;
                    for (var si = 0; si < wb.SheetNames.length; si++) {
                        if (String(wb.SheetNames[si]).trim().toLowerCase() === 'actspr') { actName = wb.SheetNames[si]; break; }
                    }
                    if (actName) {
                        var actJson = XLSX.utils.sheet_to_json(wb.Sheets[actName], { header: 1 });
                        var applied = applyActSprFromSheetJson(actJson);
                        actSprMessage = applied > 0
                            ? '\nActSPR: ' + applied + ' Cycle分のSPRを反映しました。'
                            : '\nActSPRシートから値を読み取れませんでした。';
                        renderSprCalcBody();
                    } else {
                        actSprMessage = '\nActSPRシートが見つかりませんでした。';
                    }

                    // BSシート → SUIに存在しない最長BlockのAdjust用候補
                    bsSheetMessage = '';
                    var bsName = null;
                    for (var bi = 0; bi < wb.SheetNames.length; bi++) {
                        if (String(wb.SheetNames[bi]).trim().toLowerCase() === 'bs') { bsName = wb.SheetNames[bi]; break; }
                    }
                    if (bsName) {
                        var bsJson = XLSX.utils.sheet_to_json(wb.Sheets[bsName], { header: 1, defval: '' });
                        var bsRows = parseBsSheetJson(bsJson);
                        saveBsSheetRows(bsRows);
                        bsSheetMessage = bsRows.length > 0
                            ? '\nBS: ' + bsRows.length + '行をAdjust候補として読み込みました。'
                            : '\nBSシートから必要な列または値を読み取れませんでした。';
                    } else {
                        saveBsSheetRows([]);
                    }

                    applySPRFromJson(json, showAlert);
                    lastRenderSignature = '';
                    calculateAndDisplay();
                } catch (err) {
                    if (showAlert) alert('Excel読み込みエラー: ' + err.message);
                }
            };

            var applySPRFromJson = function (json, showAlert) {
                if (!json || json.length < 7) return;
                if (isEightSectorMode()) {
                    // 既存6 Sector形式のSPR/CVP値はSSDFへ推測マッピングしない。
                    saveCvpVol(getCvpVolDefaults());
                    renderSprCalcBody();
                    applyDerivedSprToMultipliers();
                    if (showAlert) alert('8 Sectorでは既存6 Sector形式のSPR/CVP値を割り当てません。\nSSDF名のActSPRシートだけを反映します。' + actSprMessage + bsSheetMessage);
                    return;
                }
                var headerRow = json[0];
                var selectedText = getSelectedDateText();
                var md = parseMonthDayFromText(selectedText);
                if (!md) {
                    if (showAlert) alert('現在の日付が取得できません');
                    return;
                }
                var colIdx = -1;
                for (var c = 0; c < headerRow.length; c++) {
                    var cell = headerRow[c];
                    if (!cell) continue;
                    var cellDate = null;
                    if (typeof cell === 'number') {
                        cellDate = new Date((cell - 25569) * 86400 * 1000);
                    } else if (typeof cell === 'string') {
                        cellDate = new Date(cell);
                    }
                    if (cellDate && !isNaN(cellDate.getTime())) {
                        if (cellDate.getMonth() + 1 === md.month && cellDate.getDate() === md.day) {
                            colIdx = c;
                            break;
                        }
                    }
                }
                if (colIdx < 0) {
                    // 該当日付なし：SPR/CVP全て0にする
                    var mv = getSSDMultipliers();
                    for (var ri = 0; ri < getActivePrimaryCycleKeys().length; ri++) {
                        mv[getActivePrimaryCycleKeys()[ri]] = 0;
                        var eli = document.getElementById('mult-' + getActivePrimaryCycleKeys()[ri]);
                        if (eli) eli.value = '0.0';
                    }
                    saveSSDMultipliers(mv);
                    var ov0 = getC1C3Overrides();
                    var cvpKeys0 = ['SSD_C1_1', 'SSD_C1_1B', 'SSD_C3_3B', 'SSD_C3_4'];
                    var cvpIds0 = ['cvp-SSD_C1_1', 'cvp-SSD_C1_1B', 'cvp-SSD_C3_3B', 'cvp-SSD_C3_4'];
                    for (var zi = 0; zi < cvpKeys0.length; zi++) {
                        ov0[cvpKeys0[zi]] = 0;
                        var ze = document.getElementById(cvpIds0[zi]);
                        if (ze) ze.value = 0;
                    }
                    ov0['SSD_C1'] = 0;
                    ov0['SSD_C3'] = 0;
                    saveC1C3Overrides(ov0);
                    saveCvpVol(getCvpVolDefaults());
                    refreshCycleValues();
                    renderSprCalcBody();
                    if (showAlert) alert('該当日付の列が見つかりません（' + md.month + '月' + md.day + '日）。SPR/CVPを0に設定しました。');
                    return;
                }
                var mv = getSSDMultipliers();
                for (var r = 1; r <= 6 && r < json.length; r++) {
                    var val = json[r][colIdx];
                    var ssd = getActivePrimaryCycleKeys()[r - 1];
                    if (ssd) {
                        mv[ssd] = (val !== undefined && val !== null && val !== '') ? Math.round(Number(val) * 10) / 10 || 0 : 0;
                        var el = document.getElementById('mult-' + ssd);
                        if (el) el.value = mv[ssd].toFixed(1);
                    }
                }
                saveSSDMultipliers(mv);
                // 反映ONのときは「ファイルの値」を復元用として保持し、その上で算出SPRを反映
                if (getSprCalcApply()) saveSprCalcMultBackup(mv);

                // 11〜16行目: CVP値をc1c3 overridesに反映
                // 行11=SSD_1→SSD_C1_1, 行12=SSD_1_B→SSD_C1_1B, 行15=SSD_3_B→SSD_C3_3B, 行16=SSD_4→SSD_C3_4
                var cvpMapping = [
                    { row: 10, key: 'SSD_C1_1', inputId: 'cvp-SSD_C1_1' },
                    { row: 11, key: 'SSD_C1_1B', inputId: 'cvp-SSD_C1_1B' },
                    { row: 14, key: 'SSD_C3_3B', inputId: 'cvp-SSD_C3_3B' },
                    { row: 15, key: 'SSD_C3_4', inputId: 'cvp-SSD_C3_4' }
                ];
                var ov = getC1C3Overrides();
                for (var ci = 0; ci < cvpMapping.length; ci++) {
                    var map = cvpMapping[ci];
                    if (map.row < json.length) {
                        var cvpVal = json[map.row][colIdx];
                        var numVal = (cvpVal !== undefined && cvpVal !== null && cvpVal !== '') ? Math.floor(Number(cvpVal)) || 0 : 0;
                        ov[map.key] = numVal;
                        var cvpEl = document.getElementById(map.inputId);
                        if (cvpEl) cvpEl.value = numVal;
                    }
                }
                ov['SSD_C1'] = (ov['SSD_C1_1'] || 0) + (ov['SSD_C1_1B'] || 0);
                ov['SSD_C3'] = (ov['SSD_C3_3B'] || 0) + (ov['SSD_C3_4'] || 0);
                saveC1C3Overrides(ov);

                // 19〜24行目: CVP Vol（SPR算出パネルのVol Gap用）
                var cv = {};
                for (var vi = 0; vi < getActivePrimaryCycleKeys().length; vi++) {
                    var vrow = json[18 + vi];
                    var vval = vrow ? vrow[colIdx] : null;
                    var vnum = (vval !== undefined && vval !== null && vval !== '') ? Math.round(Number(vval)) : 0;
                    cv[getActivePrimaryCycleKeys()[vi]] = Number.isFinite(vnum) && vnum > 0 ? vnum : 0;
                }
                saveCvpVol(cv);

                refreshCycleValues();
                renderSprCalcBody();
                applyDerivedSprToMultipliers();
                if (showAlert) alert('SPR/CVPを反映しました。' + actSprMessage + bsSheetMessage);
            };

            // 日付変更時にキャッシュからSPR自動反映
            var applySPRFromCache = function () {
                try {
                    var cached = localStorage.getItem('dsp-spr-excel-cache');
                    if (!cached) return;
                    var json = JSON.parse(cached);
                    applySPRFromJson(json, false);
                } catch (e3) { }
            };
            applySPRFromCache();
            applyDerivedSprToMultipliers();

            // 最新の処理関数を永続ファイル入力へ渡す
            sprFileProcessor = processSPRExcelData;

            document.getElementById('spr-file-btn')?.addEventListener('click', function () {
                sprFileDialogOpen = true;
                getSprFileInput().click();
            });

            document.getElementById('adj-reset-btn')?.addEventListener('click', function () {
                const reset = Object.assign({}, isEightSectorMode() ? SSDF_ADJUSTMENT_DEFAULTS : SSD_ADJUSTMENT_DEFAULTS);
                saveSSDAdjustments(reset);

                getActivePrimaryCycleKeys().forEach(function (ssd) {
                    const el = document.getElementById('adj-' + ssd);
                    if (el) el.value = 0;
                });

                // 6 SectorのCVP Buffer（下段の赤枠4項目）も保存値ごと0へ戻す
                if (!isEightSectorMode()) {
                    const ov = getC1C3Overrides();
                    CVP_BUFFER_OVERRIDE_KEYS.forEach(function (key) {
                        ov[key] = 0;
                    });
                    saveC1C3Overrides(ov);

                    ['cvp-buf-1', 'cvp-buf-1b', 'cvp-buf-3b', 'cvp-buf-4'].forEach(function (id) {
                        const el = document.getElementById(id);
                        if (el) el.value = 0;
                    });
                }

                refreshCycleValues();
            });

            document.getElementById('soft-adj-reset-btn')?.addEventListener('click', function () {
                const reset = Object.assign({}, isEightSectorMode() ? SSDF_ADJUSTMENT_DEFAULTS : SSD_SOFT_ADJUSTMENT_DEFAULTS);
                saveSSDSoftAdjustments(reset);

                getActivePrimaryCycleKeys().forEach(function (ssd) {
                    const el = document.getElementById('soft-adj-' + ssd);
                    if (el) el.value = 0;
                });

                refreshCycleValues();
            });

            ['SSD_C1_1', 'SSD_C1_1B', 'SSD_C3_3B', 'SSD_C3_4'].forEach(function (key) {
                var el = document.getElementById('cvp-' + key);
                if (el) {
                    el.addEventListener('change', function () {
                        var ov = getC1C3Overrides();
                        ov[key] = +this.value || 0;
                        ov['SSD_C1'] = (ov['SSD_C1_1'] || 0) + (ov['SSD_C1_1B'] || 0);
                        ov['SSD_C3'] = (ov['SSD_C3_3B'] || 0) + (ov['SSD_C3_4'] || 0);
                        saveC1C3Overrides(ov);
                        refreshCycleValues();
                    });
                }
            });

            // CVP Buffer イベントリスナー
            var cvpBufMap = [
                { id: 'cvp-buf-1', key: 'CVP_BUF_1' },
                { id: 'cvp-buf-1b', key: 'CVP_BUF_1B' },
                { id: 'cvp-buf-3b', key: 'CVP_BUF_3B' },
                { id: 'cvp-buf-4', key: 'CVP_BUF_4' }
            ];
            cvpBufMap.forEach(function (item) {
                var el = document.getElementById(item.id);
                if (el) {
                    el.addEventListener('change', function () {
                        var ov = getC1C3Overrides();
                        ov[item.key] = +this.value || 0;
                        saveC1C3Overrides(ov);
                        refreshCycleValues();
                    });
                }
            });

            document.getElementById('soft-pct-input')?.addEventListener('change', function () {
                saveSoftPct(Number(this.value) || 0);
                refreshCycleValues();
            });

            document.getElementById('hard-pct-input')?.addEventListener('change', function () {
                saveHardPct(Number(this.value) || 0);
                refreshCycleValues();
            });

            document.getElementById('bogyo-spr-btn')?.addEventListener('click', async function () {
                const button = this;
                const selectedDateText = getSelectedDateText();
                if (!parseMonthDayFromText(selectedDateText)) {
                    alert('SUIで選択中の日付を取得できませんでした。');
                    return;
                }

                const nodeCode = getStationCodeFromSelectorTitle();
                if (!nodeCode) {
                    alert('SUIで選択中のNodeを取得できませんでした。');
                    return;
                }

                const dateValue = formatYMD(resolveBaseDateFromSelectedTab(selectedDateText));
                const requestId = Date.now() + '-' + Math.random().toString(36).slice(2);
                button.disabled = true;
                button.textContent = '参照中…';
                button.style.opacity = '0.7';
                let bogyoTabHandle = null;

                try {
                    GM_deleteValue('schedulingui-bogyo-spr-result');
                    GM_setValue('schedulingui-bogyo-spr-request', JSON.stringify({
                        requestId,
                        date: dateValue,
                        node: nodeCode,
                        requestedAt: Date.now()
                    }));

                    const bogyoUrl = new URL(BOGYO_CAP_SET_URL);
                    bogyoUrl.searchParams.set('suiSpr', '1');
                    bogyoUrl.searchParams.set('suiDate', dateValue);
                    bogyoUrl.searchParams.set('suiNode', nodeCode);
                    bogyoUrl.searchParams.set('suiRequest', requestId);
                    if (typeof GM_openInTab === 'function') {
                        bogyoTabHandle = GM_openInTab(bogyoUrl.toString(), { active: false, insert: true, setParent: true });
                    } else {
                        bogyoTabHandle = window.open(bogyoUrl.toString(), '_blank');
                    }

                    const startedAt = Date.now();
                    let result = null;
                    while (Date.now() - startedAt < 150000) {
                        await new Promise(resolve => setTimeout(resolve, 250));
                        const raw = GM_getValue('schedulingui-bogyo-spr-result', '');
                        if (!raw) continue;
                        try {
                            const candidate = JSON.parse(raw);
                            if (candidate && candidate.requestId === requestId) {
                                result = candidate;
                                break;
                            }
                        } catch (error) { }
                    }

                    if (!result) throw new Error('BOGYOからのSPR応答がタイムアウトしました');
                    if (result.error) throw new Error(result.error);
                    if (!result.values || typeof result.values !== 'object') throw new Error('BOGYOのSPRデータを取得できませんでした');

                    saveBogyoSprValues(dateValue, nodeCode, result.values);
                    getActivePrimaryCycleKeys().forEach(cycle => {
                        const cycleValues = result.values[cycle] || {};
                        ['van', 'car', 'dsp'].forEach(type => {
                            const input = document.getElementById('bogyo-spr-' + type + '-' + cycle);
                            if (input) input.value = formatBogyoSprValue(cycleValues[type]);
                        });
                    });
                    refreshCycleValues();
                    button.textContent = '反映完了';
                    console.info('[SchedulingUI] BOGYO SPRを反映しました:', dateValue, nodeCode, result.values);
                    try {
                        if (bogyoTabHandle && typeof bogyoTabHandle.close === 'function') bogyoTabHandle.close();
                    } catch (closeError) {
                        console.warn('[SchedulingUI] BOGYOタブを閉じられませんでした', closeError);
                    }
                } catch (error) {
                    console.error('[SchedulingUI] BOGYO SPR参照に失敗しました', error);
                    alert('BOGYOのSPR参照に失敗しました。\n' + error.message);
                    button.textContent = '参照失敗';
                } finally {
                    try { GM_deleteValue('schedulingui-bogyo-spr-result'); } catch (error) { }
                    button.disabled = false;
                    button.style.opacity = '1';
                    window.setTimeout(() => {
                        if (button.isConnected) button.textContent = 'BOGYO参照';
                    }, 1500);
                }
            });

            document.getElementById('dl-btn')?.addEventListener('click', function () {
                const selectedDateText = getSelectedDateText();
                if (!parseMonthDayFromText(selectedDateText)) {
                    alert('SUIで選択中の日付を取得できませんでした。');
                    return;
                }

                const nodeCode = getStationCodeFromSelectorTitle();
                if (!nodeCode) {
                    alert('SUIで選択中のNodeを取得できませんでした。');
                    return;
                }

                const selectedDate = resolveBaseDateFromSelectedTab(selectedDateText);
                const dateValue = selectedDate.getFullYear() + '-'
                    + String(selectedDate.getMonth() + 1).padStart(2, '0') + '-'
                    + String(selectedDate.getDate()).padStart(2, '0');
                const bogyoCaps = buildBogyoCycleCaps();
                if (Object.keys(bogyoCaps).length === 0) {
                    alert('BOGYOへ連携するCycle別Soft/Hard値を取得できませんでした。');
                    return;
                }
                try {
                    GM_setValue('schedulingui-bogyo-capset-request', JSON.stringify({
                        date: dateValue,
                        node: nodeCode,
                        caps: bogyoCaps,
                        requestedAt: Date.now()
                    }));
                } catch (error) {
                    console.warn('[SchedulingUI] BOGYO連携データを保存できませんでした', error);
                }

                const bogyoUrl = new URL(BOGYO_CAP_SET_URL);
                bogyoUrl.searchParams.set('suiAuto', '1');
                bogyoUrl.searchParams.set('suiDate', dateValue);
                bogyoUrl.searchParams.set('suiNode', nodeCode);
                window.open(bogyoUrl.toString(), '_blank', 'noopener,noreferrer');
            });
            document.getElementById('dl-fill-btn')?.addEventListener('click', startFillSummaryDownload);
            document.getElementById('dl-1d-btn')?.addEventListener('click', downloadOneDayExcel);
            document.getElementById('dl-future-req-btn')?.addEventListener('click', downloadFutureRequiredExcel);

            setFutureDownloadButtonState(isFutureRequiredDownloading);

            // 日付変更時にキャッシュからSPR自動反映
            try {
                var cached = localStorage.getItem('dsp-spr-excel-cache');
                if (cached && !isEightSectorMode()) {
                    var json = JSON.parse(cached);
                    if (json && json.length >= 7) {
                        var headerRow = json[0];
                        var selectedText = getSelectedDateText();
                        var md = parseMonthDayFromText(selectedText);
                        if (md) {
                            var colIdx = -1;
                            for (var c = 0; c < headerRow.length; c++) {
                                var cell = headerRow[c];
                                if (!cell) continue;
                                var cellDate = null;
                                if (typeof cell === 'number') {
                                    cellDate = new Date((cell - 25569) * 86400 * 1000);
                                } else if (typeof cell === 'string') {
                                    cellDate = new Date(cell);
                                }
                                if (cellDate && !isNaN(cellDate.getTime())) {
                                    if (cellDate.getMonth() + 1 === md.month && cellDate.getDate() === md.day) {
                                        colIdx = c;
                                        break;
                                    }
                                }
                            }
                            if (colIdx >= 0) {
                                var mv = getSSDMultipliers();
                                for (var r = 1; r <= 6 && r < json.length; r++) {
                                    var val = json[r][colIdx];
                                    var ssd = getActivePrimaryCycleKeys()[r - 1];
                                    if (ssd) {
                                        mv[ssd] = (val !== undefined && val !== null && val !== '') ? Math.round(Number(val) * 10) / 10 || 0 : 0;
                                        var el = document.getElementById('mult-' + ssd);
                                        if (el) el.value = mv[ssd].toFixed(1);
                                    }
                                }
                                saveSSDMultipliers(mv);
                                // 反映ONのときはファイルの値を復元用に保持
                                if (getSprCalcApply()) saveSprCalcMultBackup(mv);

                                // CVP値も反映 (行11,12,15,16 → 0-indexed: 10,11,14,15)
                                var cvpMap = [
                                    { row: 10, key: 'SSD_C1_1', inputId: 'cvp-SSD_C1_1' },
                                    { row: 11, key: 'SSD_C1_1B', inputId: 'cvp-SSD_C1_1B' },
                                    { row: 14, key: 'SSD_C3_3B', inputId: 'cvp-SSD_C3_3B' },
                                    { row: 15, key: 'SSD_C3_4', inputId: 'cvp-SSD_C3_4' }
                                ];
                                var ov2 = getC1C3Overrides();
                                for (var ci2 = 0; ci2 < cvpMap.length; ci2++) {
                                    var m2 = cvpMap[ci2];
                                    if (m2.row < json.length) {
                                        var cv = json[m2.row][colIdx];
                                        var nv = (cv !== undefined && cv !== null && cv !== '') ? Math.floor(Number(cv)) || 0 : 0;
                                        ov2[m2.key] = nv;
                                        var ce = document.getElementById(m2.inputId);
                                        if (ce) ce.value = nv;
                                    }
                                }
                                ov2['SSD_C1'] = (ov2['SSD_C1_1'] || 0) + (ov2['SSD_C1_1B'] || 0);
                                ov2['SSD_C3'] = (ov2['SSD_C3_3B'] || 0) + (ov2['SSD_C3_4'] || 0);
                                saveC1C3Overrides(ov2);

                                refreshCycleValues();
                            }
                        }
                    }
                }
            } catch (e_cache) { }

            // キャッシュ反映で上書きされた後に、算出SPRの反映（ON時）を最後に適用する
            applyDerivedSprToMultipliers();
        };

        // 描画中の再入を防ぐ（描画途中の refreshCycleValues → renderUI で二重表示になるのを防止）
        const renderUI = () => {
            if (isRenderingUI) return;
            isRenderingUI = true;
            try {
                renderUIInternal();
            } finally {
                isRenderingUI = false;
            }
        };

        // === 初期化 ===
        const init = () => {
            // ファイルダイアログのフラグが残らないようにする保険
            window.addEventListener('focus', function () {
                setTimeout(function () { sprFileDialogOpen = false; }, 300);
            });

            setTimeout(() => {
                calculateAndDisplay();
                startObserver();
                console.log('[SchedulingUI v' + SCRIPT_VERSION + '] 起動完了');
            }, 1000);
        };

        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', init);
        } else {
            init();
        }
    })();
}
